# reiSQL — Security Engineering Directive

**Document Type:** Security requirements and contributor/AI-agent development directive  
**Project:** `reiSQL` (`C:\antigravity\projects\apps\reiSQL`)  
**Adaptation Basis:** Adapted from `RETTDB_Security_Engineering_Master_Directive.md` to match `reiSQL`'s actual architecture (local TypeScript/Node.js embedded engine and CLI).

---

## 1. Mission and Core Principles

All contributors and AI engineering agents working on `reiSQL` must treat the system as if its complete source code, DSL grammar, and storage format are public.

Core security objectives:
1. **Integrity** — Prevent silent corruption, prototype pollution, type confusion, and undetected snapshot tampering.
2. **Availability** — Resist resource exhaustion via bounded input sizes, AST complexity, row capacities, and execution budgets.
3. **Confidentiality (Scope-Aware)** — Prevent accidental disclosure via error messages, audit logs, or symlink/path escapes.
4. **Accountability** — Maintain structured, secret-free audit records of schema, data, and security-relevant events.

Non-negotiable engineering principles:
- **Custom syntax is not a security boundary.** Commands like `SUMMON_BOX` or `:3` provide zero security by obscurity.
- **Defense in depth.** Both the parser and the execution engine validate identifiers, limits, and types independently.
- **Fail securely.** Validation, limit, and storage integrity failures abort execution cleanly without partial corruption or path/stack leakage.
- **Zero unnecessary runtime dependencies.** Keep the attack surface minimal using Node.js built-in modules (`node:crypto`, `node:fs`, `node:path`).

---

## 2. Architecture-Mapped Requirements

### 2.1 Query Language, Lexer, and Parser (`src/lexer.ts`, `src/parser.ts`)
- Parse all queries into a strictly typed AST (`Statement`, `WhereExpr`); never execute raw query text or evaluate strings dynamically.
- Reject null bytes (`\0`), oversized inputs (`maxQueryLength`), excessive token counts (`maxTokens`), and oversized statement batches (`maxStatements`).
- Enforce nesting depth (`maxNestingDepth`) and AST node caps (`maxWhereNodes`) on `WHEN` expressions.
- Validate all box and column names against `[A-Za-z_][A-Za-z0-9_]{0,63}` and block JavaScript prototype keys (`__proto__`, `constructor`, `prototype`, etc.).
- Reject non-finite numeric literals (`Infinity`, `NaN`) and overlong numeric strings.

### 2.2 Execution Engine (`src/engine.ts`, `src/security.ts`)
- Re-validate AST identifiers and limits inside `executeStatement` (protects programmatic callers that bypass `parseStatements`).
- Enforce strict column type checks (`INT`, `NUM`, `TEXT`, `BOOL`) with no implicit coercion.
- Evaluate `LIKE` patterns exclusively via the bounded two-pointer `matchLikePattern` matcher (no `RegExp` compilation).
- Enforce `maxInsertBatchRows`, `maxRowsPerBox`, `maxResultRows`, and `maxExecutionTimeMs` wall-clock budget checks.
- Store internal box maps and row records in null-prototype objects (`Object.create(null)`) and verify ownership with `Object.prototype.hasOwnProperty.call`.

### 2.3 Storage & Integrity (`src/storage.ts`)
- Persist snapshots atomically (`wx` `0o600` temp file -> `fsyncSync` -> `renameSync`).
- Wrap persisted `boxes` in the `reisql-snapshot` v2 envelope with a canonical JSON SHA-256 checksum verified via `crypto.timingSafeEqual`.
- Never allow a file claiming v2/envelope fields to silently fall back to v1 unverified loading.
- Validate all loaded box keys, column definitions, and cell values before returning the snapshot to the engine.
- Reject symbolic links and path escapes on `dataDir`, `reisql.json`, CLI scripts, and audit logs.

### 2.4 Error Handling & Audit Logging (`src/errors.ts`, `src/audit.ts`)
- Sanitize filesystem paths and control characters in user-facing errors; mask unexpected non-`ReiSqlError` exceptions behind `[INTERNAL_ERROR]`.
- Record structured audit events (`ENGINE_INIT`, `STORAGE_LOAD`, `STORAGE_MIGRATE`, `STORAGE_INTEGRITY_FAILURE`, `SCHEMA_CREATE`, `SCHEMA_DROP`, `DATA_INSERT`, `DATA_UPDATE`, `DATA_DELETE`, `QUERY_READ`, `INPUT_REJECTED`, `LIMIT_EXCEEDED`).
- Never log cell contents, user strings, credentials, or secrets into audit records.

### 2.5 Controls Intentionally Out of Scope for v1.x (Local Engine)
Because `reiSQL` v1.x is a local single-process engine with no network listener:
- **Authentication & RBAC (Directive §4):** Not implemented; relies on host OS user/filesystem permissions. Must be designed and implemented before any multi-user or daemon mode.
- **Network & TLS (Directive §5):** Not applicable while no socket/HTTP interface exists.
- **Encryption-at-Rest & KMS (Directive §6 partial):** Not implemented; `reisql.json` is integrity-checked (SHA-256), not encrypted.

---

## 3. Rules for AI Coding Agents & Contributors

1. Never weaken or disable security limits, checksum checks, or validation to make tests pass.
2. Never hardcode credentials, tokens, or keys in source, tests, or `.git/config`.
3. Never introduce `eval`, `new Function`, `child_process` in engine/parser paths, or dynamic `RegExp` on user input.
4. Never claim a control is implemented unless verified by automated tests in `npm test`.
5. Keep [docs/THREAT_MODEL.md](./THREAT_MODEL.md) and [docs/SECURITY_REVIEW.md](./SECURITY_REVIEW.md) synchronized with any architectural change.

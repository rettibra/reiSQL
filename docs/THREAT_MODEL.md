# reiSQL Threat Model (STRIDE)

**Version:** 1.0  
**Scope:** Local embedded engine, CLI/REPL, and JSON snapshot storage (`src/`)  
**Assumption:** Attackers have full access to the source code, query grammar, and snapshot envelope specification. Custom syntax (`SUMMON_BOX`, `PEEK`, `:3`, etc.) provides zero security boundary.

---

## 1. Assets & Trust Boundaries

### Valuable Assets
1. **Database Snapshot (`reisql.json`)**: Table schemas (`columns`), stored records (`rows`), and timestamps.
2. **Host Process Availability**: Node.js event loop, CPU, and heap memory during parsing and query execution.
3. **Host Filesystem**: Data directory, script paths, and optional audit log file.
4. **Audit Trail**: In-memory and JSONL records of schema/data mutations and rejected inputs.

### Trust Boundaries

```text
[Boundary A: Untrusted Query / CLI Input]
  User REPL / .reisql script / --exec / caller string
          │
          ▼  (Validated by Lexer, Parser, Limits, Path Guards)
[Boundary B: Engine Execution Sandbox]
  ReiSqlEngine + AST Validator + Bounded Execution Loops
          │
          ▼  (Atomic write + SHA-256 envelope + Symlink check)
[Boundary C: Local Filesystem Persistence]
  dataDir/reisql.json (v2 envelope) & optional audit.jsonl
```

**Important Boundary Caveat:** A local OS user who already has write permission on `dataDir` can delete or replace `reisql.json` outside of `reiSQL` (including recomputing a valid SHA-256 checksum). The SHA-256 envelope protects against **corruption** and **naive/unauthenticated tampering**, not against a privileged host attacker who can forge envelopes or alter OS permissions.

---

## 2. STRIDE Threat Matrix

| Category | Threat Scenario | Likelihood / Impact | Mitigations in `reiSQL` | Residual Risk |
| :--- | :--- | :--- | :--- | :--- |
| **Spoofing** | Caller crafts a fake AST object or impersonates another user | Low / Medium (local-only) | Engine `executeStatement()` re-runs `validateIdentifier` and limits independently of parser. | No built-in multi-user AuthN; relies on host OS user isolation. |
| **Tampering** | Prototype pollution via `__proto__` / `constructor` box or column names in queries or `reisql.json` | Medium / High | `validateIdentifier` blocks reserved prototype keys in parser, engine, and `FileStorage.loadDetailed()`; maps use `Object.create(null)` and `Object.hasOwn`. | None known within validated JSON schemas. |
| **Tampering** | Silent modification of `reisql.json` rows, or stripping `checksum` to downgrade to v1 | Medium / High | Canonical SHA-256 checksum verified with `crypto.timingSafeEqual`; files containing v2 fields or `format` cannot bypass checksum checks. | Local attacker with write access to `reisql.json` can recompute SHA-256 (integrity check is non-keyed hash, not HMAC/AEAD). |
| **Tampering** | Symlink swap in `dataDir`, `reisql.json`, script file, or audit log | Low / High | `validateDirectoryPath` and `validateRegularFilePath` check `lstatSync().isSymbolicLink()` and verify relative containment within `dataDir`. | Brief TOCTOU window between `lstatSync` and `openSync` on platforms without `O_NOFOLLOW`. |
| **Repudiation** | Unrecorded schema drops (`POOF_BOX`), bulk deletes (`BYE_BYE`), or repeated malicious queries | Medium / Medium | `AuditLogger` logs schema, CRUD, integrity, limit, and rejection events with UTC timestamps and unique event IDs (`evt_*`). | In-memory log is volatile; local JSONL file can be deleted by host owner; no remote WORM log shipping. |
| **Information Disclosure** | Error messages leak full host paths, OS errors, or stack traces | Medium / Low | `sanitizeErrorMessage` strips Windows/POSIX paths; `FileStorage` throws generic messages; unexpected errors return `[INTERNAL_ERROR]`. | Query syntax errors reflect position/token info from caller's own input. |
| **Information Disclosure** | Sensitive cell values written into audit logs or plaintext storage | Medium / Medium | `AuditLogger` never logs literal values or row payloads; files created with `0o600`. | Data at rest in `reisql.json` is unencrypted plaintext JSON. |
| **Denial of Service** | ReDoS via pathological `LIKE` patterns (`%a%a%a%...`), deep parentheses, giant queries, or unbounded `PEEK` | High / High | Linear/bounded two-pointer `matchLikePattern` (no `RegExp`), `maxQueryLength`, `maxTokens`, `maxStatements`, `maxNestingDepth`, `maxWhereNodes`, `maxRowsPerBox`, `maxResultRows`, `maxExecutionTimeMs`. | Synchronous single-threaded execution can still block the caller's event loop up to `maxExecutionTimeMs` (default 2s). |
| **Elevation of Privilege** | Arbitrary JS code execution, shell injection, or writing files outside `dataDir` | Low / Critical | Zero `eval`/`Function`/`child_process` in query engine; `FileStorage` strictly pins `reisql.json` inside `dataDir`. | None identified in current codebase. |

---

## 3. Re-evaluation Triggers

This threat model must be reviewed and updated whenever:
1. A network listener, HTTP/TCP server, or IPC daemon is added.
2. Multi-user authentication, RBAC, or multi-tenant isolation is introduced.
3. Encryption-at-rest or external key management is implemented.
4. New statement types, file I/O commands, or external dependencies are added.

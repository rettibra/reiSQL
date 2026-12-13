# reiSQL — Security Review Gate (Section 12)

**Review Date:** 2026-12-13  
**Component Reviewed:** `reiSQL` v1.0.0 Hardened Local Engine (`src/` and `tests/`)  
**Reviewer:** Kael (IT Internal Lead, Re:on Office)

> **Explicit Accuracy Statement:** `reiSQL` is **not** "completely secure." It is a local, single-process TypeScript database engine hardened for bounded input handling, prototype-pollution resistance, error sanitization, and snapshot integrity verification within a single-user OS trust boundary.

---

## 1. Component Purpose & Trust Boundaries

- **Purpose:** Embedded/CLI relational database engine supporting a custom DSL (`SUMMON_BOX`, `POOF_BOX`, `LIST_BOXES`, `PEEK_SCHEMA`, `PUT_IN`, `PEEK`, `PAT_UPDATE`, `BYE_BYE`) persisted to local JSON storage.
- **Trust Boundaries:**
  1. **Untrusted Input Boundary:** Query strings, `.reisql` script files, CLI arguments, and programmatic `Statement` objects enter `tokenize` -> `parseStatements` -> `ReiSqlEngine`.
  2. **Storage Boundary:** `FileStorage` reads/writes `reisql.json` inside the validated `dataDir` and treats on-disk JSON as untrusted until schema, prototype-key, and SHA-256 checksum verification succeed.

---

## 2. Threat Model & Attack Surface Summary

Documented in [docs/THREAT_MODEL.md](./THREAT_MODEL.md):
- **Exposed surfaces:** Query lexer/parser, `LIKE` wildcard matching, AST execution engine, CLI argument/script loader, and `reisql.json` deserialization.
- **Key risks addressed in Phase 1:** Resource exhaustion (query size, token flood, deep AST nesting, oversized results/batches), ReDoS via `LIKE`, prototype pollution (`__proto__`/`constructor`), path/symlink abuse, silent snapshot corruption/tampering, and path leakage in errors.

---

## 3. Security Controls Status Matrix

| Control Area | Control Description | Status | Evidence |
| :--- | :--- | :--- | :--- |
| **Input & Lexical Bounds** | Null-byte rejection, `maxQueryLength`, `maxTokens`, `maxStringLength`, `maxIdentifierLength`, numeric digit cap | **Implemented and tested** | `src/lexer.ts`, `src/limits.ts`, `tests/security.test.ts` |
| **Parser & AST Bounds** | `maxStatements`, `maxNestingDepth`, `maxWhereNodes`, `maxColumnsPerBox`, `maxInsertBatchRows`, `ONLY` cap, `Number.isFinite` check | **Implemented and tested** | `src/parser.ts`, `tests/security.test.ts` |
| **Identifier & Prototype-Pollution Defense** | ASCII allowlist, explicit blocking of `__proto__`/`constructor`/`prototype`/`toString`/etc. in parser, engine AST, and snapshot loader; `Object.create(null)` maps | **Implemented and tested** | `src/security.ts`, `src/engine.ts`, `src/storage.ts`, `tests/security.test.ts` |
| **ReDoS-Safe `LIKE` Matcher** | Bounded two-pointer `matchLikePattern` with wildcard collapse and `maxLikeWildcards` / `maxLikePatternLength` caps (no `RegExp`) | **Implemented and tested** | `src/security.ts`, `tests/security.test.ts` |
| **Execution Row/Result & Time Guards** | `maxRowsPerBox`, `maxResultRows` enforcement on `PEEK`, and `maxExecutionTimeMs` deadline checks inside row loops | **Implemented, testing incomplete** | `src/engine.ts` (`maxRowsPerBox` & `maxResultRows` tested; wall-clock `maxExecutionTimeMs` timeout trigger not synthetically timed out in CI test) |
| **Path & Symlink Validation** | Null-byte/control-char checks, `dataDir` containment for `reisql.json`, `lstatSync().isSymbolicLink()` checks | **Implemented, testing incomplete** | `src/security.ts`, `src/storage.ts`, `src/cli.ts` (CLI path validation tested; OS symlink creation test skipped for cross-platform Windows non-admin compatibility) |
| **Snapshot Integrity & Safe Migration** | Atomic `0o600` temp+fsync+rename, v2 SHA-256 canonical checksum (`timingSafeEqual`), downgrade-bypass block, safe v1 migration | **Implemented and tested** | `src/storage.ts`, `tests/security.test.ts` |
| **Error Message Sanitization** | Host path stripping (`<path>`), generic `[INTERNAL_ERROR]` for unexpected exceptions, no `dbPath` in `STORAGE_ERROR` | **Implemented and tested** | `src/errors.ts`, `src/storage.ts`, `tests/security.test.ts` |
| **Structured Audit Logging** | Bounded in-memory event log (`getAuditLog()`) + optional `0o600` JSONL sink (`--audit-log`), excluding cell values | **Implemented and tested** | `src/audit.ts`, `src/engine.ts`, `tests/security.test.ts` |
| **Authentication & RBAC** | User authentication, password hashing, session/token handling, role-based access control | **Not implemented** | Local single-user embedded/CLI engine by design |
| **Network & TLS Security** | Client-server framing, TLS/mTLS, rate limiting | **Not implemented** | No network listener exists |
| **Encryption-at-Rest & KMS** | Authenticated encryption (AES-256-GCM) of `reisql.json` and key separation | **Not implemented** | Snapshot is plaintext JSON with SHA-256 integrity envelope |
| **Crash Recovery WAL / Transactions** | Multi-statement rollback and Write-Ahead Log | **Not implemented** | Auto-commit per statement |
| **Automated Continuous Fuzzing** | Long-running property/fuzz harness in CI | **Not implemented** | Deterministic boundary/negative tests in `tests/security.test.ts` |
| **Daemon / Multi-Tenant Architecture** | Whether `reiSQL` remains local-only or evolves into a networked server | **Blocked / needs design decision** | Requires product decision before designing AuthN, RBAC, and TLS |

---

## 4. Test Results & Dependencies

- **Build & Test Command:** `npm test` (`tsc` + `node --test dist/tests/*.test.js`)
- **Latest Observed Result:** `19` tests across `5` suites passed (`0` failed, `0` skipped).
- **Runtime Dependencies:** `0` external runtime packages (`package.json` `"dependencies"` absent).
- **Dev Dependencies:** `typescript` (`^5.8.3`), `@types/node` (`^24.0.0`). Advisory check (`npm audit`) should be run periodically in CI/development environments with registry access.

---

## 5. Known Findings, Residual Risks & Recommended Mitigations

1. **Non-Keyed Integrity Hash (SHA-256 vs. HMAC/AEAD):**
   - *Risk:* A local attacker with direct filesystem write access to `reisql.json` can modify rows and recompute a valid SHA-256 checksum.
   - *Mitigation:* Rely on OS filesystem ACLs (`0o700` dir / `0o600` file) for local isolation; adopt keyed HMAC or authenticated encryption-at-rest if threat model expands to untrusted storage hosts.
2. **Per-Statement Auto-Commit:**
   - *Risk:* A multi-statement batch failing on statement `N` leaves statements `1..N-1` persisted.
   - *Mitigation:* Documented behavior; implement WAL/transaction staging before supporting multi-statement ACID batches.
3. **Audit Log Durability:**
   - *Risk:* Optional local JSONL file lacks rotation and OS-level append-only immutability.
   - *Mitigation:* Integrate log rotation / external log forwarding if deployed in regulated environments.
4. **Synchronous Execution Budget:**
   - *Risk:* Single-threaded synchronous scans can block the Node.js event loop up to `maxExecutionTimeMs` (`2,000 ms` default).
   - *Mitigation:* Keep `maxRowsPerBox` and `maxExecutionTimeMs` tuned to workload SLA; run untrusted workloads in isolated worker processes if embedding inside a shared server.

# Security Policy

## Scope & Architecture Boundaries

`reiSQL` is a **local, single-process embedded relational database engine and CLI tool**. It is intended for trusted local environments, scripts, and embedded applications where filesystem access is governed by the host operating system.

Security properties that **are** enforced in the current implementation:
- Strict AST-based parsing and execution (no `eval`, shell execution, or dynamic `RegExp` compilation on user patterns).
- Bounded input, AST depth, batch size, row capacity, result set size, and execution time limits.
- Identifier validation and `Object.create(null)` / `Object.hasOwn` guards against prototype pollution.
- Path validation and symbolic-link rejection for data directories, snapshot files, script files, and audit logs.
- SHA-256 integrity verification (`reisql-snapshot` v2 envelope) to detect accidental corruption or unauthenticated file tampering of `reisql.json`.
- Sanitized user-facing error output and structured security audit logging (omitting raw cell values).

Security properties that are **not** provided by `reiSQL` v1.x:
- **No authentication or RBAC:** Any caller with process or filesystem access to the data directory can execute all statements or read/replace files on disk.
- **No encryption-at-rest:** Snapshot data (`reisql.json`) and audit logs are stored as plaintext JSON/JSONL with `0o600` POSIX permissions where supported by the host OS.
- **No network server or TLS:** `reiSQL` does not listen on network sockets. Do not expose `reiSQL` directly over an unauthenticated network wrapper without adding authentication, authorization, TLS, and strict rate limiting.

## Supported Versions

| Version | Status | Notes |
| :--- | :--- | :--- |
| `1.x` (hardened `main`) | Supported | Receives security fixes and parser/storage hardening |

## Reporting a Vulnerability

If you discover a security bug (for example: parser crash, resource exhaustion bypass, prototype pollution, path traversal, or storage integrity bypass):

1. **Do not** disclose exploit details in public issues before a fix is available.
2. Include a minimal reproduction script or `.reisql` / JSON payload, affected commit or version, and observed vs. expected behavior.
3. Report privately to the repository maintainer (`rettibra`) via GitHub private vulnerability reporting or direct maintainer contact.

We aim to acknowledge reports promptly, reproduce issues with a regression test, fix the underlying root cause, and document any residual risk in [docs/SECURITY_REVIEW.md](./docs/SECURITY_REVIEW.md).

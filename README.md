# reiSQL

A deterministic, zero-runtime-dependency embedded relational database engine and expressive query language written in **TypeScript** (`ES2023` / `NodeNext` ESM) for **Node.js**.

`reiSQL` pairs an approachable, playful DSL (`SUMMON_BOX`, `PUT_IN`, `PEEK`, `PAT_UPDATE`, `BYE_BYE`, optional `PLEASE` prefix, and `;` / `~` / `:3` terminators) with a hardened AST execution pipeline, bounded resource controls, atomic SHA-256 checksummed snapshot persistence, and structured security audit logging.

> **Scope & Security Notice:** `reiSQL` is designed as a **local single-process / CLI database engine**. It does not implement user authentication, role-based access control (RBAC), network transport, or encryption-at-rest. Custom command names are a developer ergonomics choice—never a security boundary. See [SECURITY.md](./SECURITY.md) and [docs/SECURITY_REVIEW.md](./docs/SECURITY_REVIEW.md) for verified controls and explicit limitations.

---

## Table of Contents

- [Architecture](#architecture)
- [Formal Query Language & DSL Reference](#formal-query-language--dsl-reference)
- [Security Posture & Hardening Controls](#security-posture--hardening-controls)
- [Installation](#installation)
- [CLI & Programmatic API Usage](#cli--programmatic-api-usage)
- [Testing & Verification](#testing--verification)
- [Documentation Index](#documentation-index)
- [Roadmap](#roadmap)
- [License](#license)

---

## Architecture

`reiSQL` strictly separates lexical analysis, recursive-descent AST parsing, semantic/resource validation, query execution, and atomic storage persistence. Raw query text is never evaluated dynamically (`eval`, `Function`, shell execution, or `RegExp` compilation on untrusted patterns are avoided).

```text
  Untrusted Input (CLI / Script / Programmatic API)
         │
         ▼
  ┌──────────────────────────────────────────────────────┐
  │ 1. Lexer (src/lexer.ts)                              │
  │    - Null-byte rejection & maxQueryLength (64 KiB)   │
  │    - Token, identifier, string & numeric bounds      │
  └──────────────────────────┬───────────────────────────┘
                             │ Token[]
                             ▼
  ┌──────────────────────────────────────────────────────┐
  │ 2. Parser (src/parser.ts)                            │
  │    - Recursive-descent AST construction              │
  │    - Identifier allowlist & prototype-key blocking   │
  │    - Statement count, nesting depth & AST node caps  │
  └──────────────────────────┬───────────────────────────┘
                             │ Statement[]
                             ▼
  ┌──────────────────────────────────────────────────────┐
  │ 3. Execution Engine (src/engine.ts)                  │
  │    - Defense-in-depth AST & schema validation        │
  │    - Strict type checks (INT, NUM, TEXT, BOOL)       │
  │    - Bounded two-pointer LIKE matcher (ReDoS-safe)   │
  │    - Row/result limits & execution time budget       │
  └──────────┬─────────────────────────────┬─────────────┘
             │                             │
             ▼                             ▼
  ┌────────────────────────┐   ┌─────────────────────────┐
  │ 4. FileStorage         │   │ 5. AuditLogger          │
  │    (src/storage.ts)    │   │    (src/audit.ts)       │
  │  - Atomic temp+fsync   │   │  - Bounded ring buffer  │
  │  - SHA-256 v2 envelope │   │  - Optional JSONL sink  │
  │  - Symlink/path checks │   │  - Zero secret logging  │
  └────────────────────────┘   └─────────────────────────┘
```

### Module Inventory

| Module | Responsibility |
| :--- | :--- |
| [src/lexer.ts](./src/lexer.ts) | Deterministic tokenizer with source positions, comment stripping (`--`, `#`), and lexical bounds |
| [src/parser.ts](./src/parser.ts) | Recursive-descent parser generating typed `Statement` and `WhereExpr` AST nodes |
| [src/engine.ts](./src/engine.ts) | Schema registry, type enforcement, query planner/executor, and audit integration |
| [src/storage.ts](./src/storage.ts) | Atomic persistence (`reisql.json`), canonical SHA-256 v2 envelope verification, and v1 migration |
| [src/security.ts](./src/security.ts) | Identifier validation, prototype-pollution guards, path/symlink checks, and linear-time `LIKE` matcher |
| [src/limits.ts](./src/limits.ts) | Central `SecurityLimits` configuration and validation |
| [src/audit.ts](./src/audit.ts) | Structured `AuditLogger` with bounded memory ring buffer and optional `0o600` JSONL file sink |
| [src/errors.ts](./src/errors.ts) | Typed `ReiSqlError` codes and host-path/stack sanitization |
| [src/formatter.ts](./src/formatter.ts) | Box-drawing ASCII table renderer for `QueryExecutionResult` |
| [src/cli.ts](./src/cli.ts) | Interactive REPL, `.reisql` script runner, and `--exec` / `--audit-log` CLI interface |

---

## Formal Query Language & DSL Reference

### Lexical Elements

- **Terminators:** `;`, `~`, or `:3` (required between statements; optional trailing terminator at EOF).
- **Comments:** `-- ...` or `# ...` until end of line.
- **Polite Modifier:** Optional `PLEASE` prefix before any statement (recorded in `QueryExecutionResult.polite`).
- **Identifiers:** ASCII `[A-Za-z_][A-Za-z0-9_]{0,63}`; JavaScript prototype keys (`__proto__`, `constructor`, `prototype`, `toString`, etc.) are rejected.
- **Data Types:**
  - `INT`: Finite integer (`Number.isInteger`).
  - `NUM`: Finite IEEE-754 floating-point number (`Number.isFinite`).
  - `TEXT`: UTF-16 string literal (`"..."` or `'...'` with `\n`, `\r`, `\t`, `\\`, `\"`, `\'` escapes).
  - `BOOL`: `YES` / `TRUE` (`true`) or `NO` / `FALSE` (`false`).

### Grammar (EBNF Summary)

```ebnf
program        := { statement terminator } [ statement ] EOF ;
terminator     := ";" | "~" | ":3" ;
statement      := [ "PLEASE" ] ( summon_box | poof_box | list_boxes | peek_schema
                               | put_in | peek | pat_update | bye_bye ) ;

summon_box     := "SUMMON_BOX" ident "(" col_def { "," col_def } ")" ;
col_def        := ident ( "INT" | "NUM" | "TEXT" | "BOOL" ) ;
poof_box       := "POOF_BOX" ident ;
list_boxes     := "LIST_BOXES" ;
peek_schema    := "PEEK_SCHEMA" ident ;

put_in         := "PUT_IN" ident [ "(" ident_list ")" ] "VALUES" tuple { "," tuple } ;
tuple          := "(" literal { "," literal } ")" ;

peek           := "PEEK" ( "*" | ident_list ) "FROM" ident
                  [ "WHEN" where_expr ]
                  [ "SORT" ident [ "ASC" | "DESC" ] ]
                  [ "ONLY" non_neg_int ] ;

pat_update     := "PAT_UPDATE" ident "SET" assignment { "," assignment } [ "WHEN" where_expr ] ;
assignment     := ident "=" literal ;
bye_bye        := "BYE_BYE" "FROM" ident [ "WHEN" where_expr ] ;

where_expr     := or_expr ;
or_expr        := and_expr { "OR" and_expr } ;
and_expr       := not_expr { "AND" not_expr } ;
not_expr       := "NOT" not_expr | primary_expr ;
primary_expr   := "(" where_expr ")" | ident ( comp_op literal | "LIKE" string_literal ) ;
comp_op        := "=" | "!=" | "<>" | ">" | "<" | ">=" | "<=" ;
```

### Example Session

```sql
PLEASE SUMMON_BOX kucing (id INT, nama TEXT, berat NUM, lucu BOOL)~

PUT_IN kucing (id, nama, berat, lucu) VALUES
  (1, "Mochi", 3.4, YES),
  (2, "Matcha", 4.1, YES),
  (3, "Chonk", 7.8, true):3

PEEK id, nama, berat FROM kucing
  WHEN lucu = YES AND nama LIKE "M%"
  SORT berat DESC
  ONLY 5~

PAT_UPDATE kucing SET nama = "Mochi Gemoy" WHEN id = 1;
BYE_BYE FROM kucing WHEN id = 3~
```

---

## Security Posture & Hardening Controls

`reiSQL` applies Phase 1 defensive hardening aligned with [docs/SECURITY_DIRECTIVE.md](./docs/SECURITY_DIRECTIVE.md):

1. **Bounded Resource Consumption (`DEFAULT_SECURITY_LIMITS`):**
   - Query length (`65,536` chars), token count (`4,096`), statement batch count (`128`), `WHEN` nesting depth (`32`), `WHEN` AST nodes (`256`), identifier length (`64`), string length (`8,192`), `LIKE` pattern length (`128`) & `%` wildcards (`8`), columns per box (`64`), `PUT_IN` batch rows (`1,000`), rows per box (`50,000`), `PEEK` result rows (`1,000`), snapshot size (`64 MiB`), CLI script size (`1 MiB`), and execution budget (`2,000 ms`).
2. **Prototype Pollution & Injection Prevention:**
   - Strict ASCII identifier allowlist with explicit blocking of `__proto__`, `constructor`, `prototype`, and `Object.prototype` property names in both the parser and direct engine AST calls.
   - Internal box maps and row records use `Object.create(null)` and `Object.hasOwn` / `Object.prototype.hasOwnProperty.call`.
3. **ReDoS-Immune `LIKE` Evaluation:**
   - `LIKE` predicates (`%` and `_`) are evaluated via a bounded two-pointer scan (`matchLikePattern`) after collapsing consecutive `%` wildcards—never compiled into a `RegExp`.
4. **Snapshot Integrity & Atomic Persistence:**
   - Persisted to `reisql.json` using an exclusive temp file (`0o600`), `fsyncSync`, and atomic `renameSync`.
   - Version 2 snapshots wrap `boxes` in a `reisql-snapshot` envelope with a canonical JSON **SHA-256** checksum verified via `crypto.timingSafeEqual`.
   - Tampering, missing v2 checksums (downgrade attempts), prototype-polluting keys, and symlinks are rejected with `STORAGE_ERROR` / `VALIDATION_ERROR`.
   - Legacy `version: 1` snapshots passing full schema validation are migrated safely in memory and upgraded to v2 on the next write.
5. **Sanitized Errors & Structured Audit Logging:**
   - `formatReiSqlError` strips host filesystem paths (`<path>`) and hides raw internal `Error` messages behind generic `[INTERNAL_ERROR]` responses.
   - `AuditLogger` records schema changes, CRUD operations, integrity failures, limit violations, and rejected inputs into a bounded ring buffer and optional JSONL file (`--audit-log` / `REISQL_AUDIT_LOG`), omitting cell values and secrets.

---

## Installation

### Prerequisites

- **Node.js** `>= 20.x` (uses built-in `node:test`, `node:crypto`, `node:fs`)
- **npm**

### Build from Source

```bash
git clone https://github.com/rettibra/reiSQL.git
cd reiSQL
npm install
npm run build
```

---

## CLI & Programmatic API Usage

### CLI Modes

```bash
# Interactive REPL (stores data in ./data by default)
npm start

# Specify custom data directory and JSONL audit log
node dist/src/cli.js --data ./my-data --audit-log ./audit.jsonl

# Execute a .reisql script file
node dist/src/cli.js examples/demo.reisql --data ./my-data

# Execute an inline query batch
node dist/src/cli.js --data ./my-data --exec "LIST_BOXES~"
```

Environment variables `REISQL_DATA_DIR` and `REISQL_AUDIT_LOG` are also supported (CLI flags take precedence).

### Programmatic TypeScript / ESM API

```ts
import { ReiSqlEngine, formatExecutionResult } from './dist/src/index.js';

const engine = new ReiSqlEngine('./my-data', {
  auditLogPath: './logs/audit.jsonl',
  limits: {
    maxResultRows: 500
  }
});

const results = engine.executeSource(`
  PLEASE SUMMON_BOX notes (id INT, title TEXT, pinned BOOL)~
  PUT_IN notes VALUES (1, "Security checklist", YES)~
  PEEK * FROM notes WHEN pinned = YES~
`);

for (const res of results) {
  console.log(formatExecutionResult(res));
}

console.log('Audit events recorded:', engine.getAuditLog().length);
```

---

## Testing & Verification

Run the TypeScript compiler and full automated test suite (`node:test`):

```bash
npm test
```

The test suite covers five modules:
- `tests/lexer.test.ts` — Tokenization, cute terminators, comments, escapes, and lexical errors
- `tests/parser.test.ts` — AST generation, operator precedence, and syntax errors
- `tests/engine.test.ts` — Full CRUD lifecycle, atomic persistence, and runtime/schema validation
- `tests/cli.test.ts` — Script execution and piped REPL commands
- `tests/security.test.ts` — Resource limits, prototype pollution defense, ReDoS-safe `LIKE`, SHA-256 snapshot tampering & v1 migration, error sanitization, and audit log behavior

---

## Documentation Index

- [SECURITY.md](./SECURITY.md) — Supported scope, security boundaries, and vulnerability reporting
- [docs/THREAT_MODEL.md](./docs/THREAT_MODEL.md) — Trust boundaries, asset inventory, and STRIDE analysis
- [docs/SECURITY_DIRECTIVE.md](./docs/SECURITY_DIRECTIVE.md) — Engineering security directive adapted for reiSQL
- [docs/SECURITY_REVIEW.md](./docs/SECURITY_REVIEW.md) — Formal Section 12 Security Review Gate & honest status matrix

---

## Roadmap

- **Current (v1.x):** Hardened local embedded engine & CLI with bounded parsing/execution, SHA-256 integrity envelope, and structured audit logging.
- **Future Design Considerations (Not Yet Implemented):**
  - Write-Ahead Log (WAL) and multi-statement atomic transactions
  - Optional envelope encryption-at-rest (AES-256-GCM with external key management)
  - Multi-user daemon mode (would require full authentication, RBAC, TLS, and protocol framing prior to exposure)

---

## License

Released under the [MIT License](./LICENSE).

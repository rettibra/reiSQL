# reiSQL 🌸

A cute, standalone mini relational database engine and query language written in **TypeScript + Node.js**.

## Stack & Structure
- **Language:** TypeScript (`ES2023`, `NodeNext` ESM) + Node.js (zero external runtime dependencies)
- **Source (`src/`):**
  - `lexer.ts` — Tokenizer supporting cute terminators (`;`, `~`, `:3`), optional `PLEASE` prefix, comments (`--`, `#`), strings, numbers, and booleans (`YES`/`NO`/`true`/`false`)
  - `parser.ts` — Recursive-descent AST parser with `WHEN` boolean precedence (`(...)`, `NOT`, `AND`, `OR`, `LIKE`, comparisons)
  - `storage.ts` — Persistent local JSON storage in `data/reisql.json` using atomic temp-file + `fsync` + rename writes
  - `engine.ts` — Execution engine with strict column/type validation (`INT`, `NUM`, `TEXT`, `BOOL`), sorting, and limiting
  - `formatter.ts` — Pretty box-drawing ASCII table renderer & cute responses
  - `cli.ts` — Interactive REPL + `.reisql` script runner
- **Tests (`tests/`):** Automated test suite via Node's built-in `node:test`

## Cute Syntax Cheat Sheet
```sql
PLEASE SUMMON_BOX kucing (id INT, nama TEXT, lucu BOOL)~
LIST_BOXES~
PEEK_SCHEMA kucing~
PUT_IN kucing (id, nama, lucu) VALUES (1, "Mochi", YES), (2, "Matcha", NO):3
PEEK * FROM kucing WHEN lucu = YES AND nama LIKE "Mo%" SORT id ASC ONLY 5~
PAT_UPDATE kucing SET nama = "Mochi Gemoy" WHEN id = 1;
BYE_BYE FROM kucing WHEN id = 2~
POOF_BOX kucing~
```

## Build, Run & Test
```bash
npm install
npm run build
npm test
```

### Interactive REPL
```bash
npm start
# or with custom data directory:
node dist/src/cli.js --data ./my-data
```
REPL commands: `.help`, `.boxes`, `.exit`, `nighty_night`.

### Run a `.reisql` Script
```bash
node dist/src/cli.js examples/demo.reisql
```

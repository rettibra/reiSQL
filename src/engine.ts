import { ReiSqlError } from './errors.js';
import { parseStatements } from './parser.js';
import { FileStorage } from './storage.js';
import type {
  BoxSchema,
  CellValue,
  ColumnDef,
  ComparisonOp,
  DatabaseSnapshot,
  QueryExecutionResult,
  RowRecord,
  Statement,
  WhereExpr
} from './types.js';

function validateCellValue(col: ColumnDef, value: CellValue): void {
  switch (col.type) {
    case 'INT':
      if (typeof value !== 'number' || !Number.isInteger(value)) {
        throw new ReiSqlError(
          'RUNTIME_ERROR',
          `Column '${col.name}' expects INT, got ${typeof value === 'number' ? value : typeof value}`
        );
      }
      return;
    case 'NUM':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ReiSqlError(
          'RUNTIME_ERROR',
          `Column '${col.name}' expects NUM, got ${typeof value}`
        );
      }
      return;
    case 'TEXT':
      if (typeof value !== 'string') {
        throw new ReiSqlError(
          'RUNTIME_ERROR',
          `Column '${col.name}' expects TEXT, got ${typeof value}`
        );
      }
      return;
    case 'BOOL':
      if (typeof value !== 'boolean') {
        throw new ReiSqlError(
          'RUNTIME_ERROR',
          `Column '${col.name}' expects BOOL (YES/NO or true/false), got ${typeof value}`
        );
      }
      return;
  }
}

function compileLikeRegex(pattern: string): RegExp {
  let regexStr = '^';
  for (const ch of pattern) {
    if (ch === '%') {
      regexStr += '.*';
    } else if (ch === '_') {
      regexStr += '.';
    } else {
      regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  regexStr += '$';
  return new RegExp(regexStr, 'is');
}

function compareCells(col: ColumnDef, left: CellValue, op: ComparisonOp, right: CellValue): boolean {
  if (op === 'LIKE') {
    if (col.type !== 'TEXT' || typeof left !== 'string' || typeof right !== 'string') {
      throw new ReiSqlError(
        'RUNTIME_ERROR',
        `LIKE operator can only compare TEXT column '${col.name}' with a string pattern`
      );
    }
    return compileLikeRegex(right).test(left);
  }

  validateCellValue(col, right);

  if (op === '=') return left === right;
  if (op === '!=') return left !== right;

  if (col.type === 'BOOL' || typeof left === 'boolean' || typeof right === 'boolean') {
    throw new ReiSqlError(
      'RUNTIME_ERROR',
      `Operator '${op}' cannot be used on BOOL column '${col.name}' (use '=' or '!=')`
    );
  }

  if (typeof left === 'number' && typeof right === 'number') {
    switch (op) {
      case '>':
        return left > right;
      case '<':
        return left < right;
      case '>=':
        return left >= right;
      case '<=':
        return left <= right;
    }
  }

  if (typeof left === 'string' && typeof right === 'string') {
    switch (op) {
      case '>':
        return left > right;
      case '<':
        return left < right;
      case '>=':
        return left >= right;
      case '<=':
        return left <= right;
    }
  }

  throw new ReiSqlError('RUNTIME_ERROR', `Incompatible types for operator '${op}' on column '${col.name}'`);
}

export class ReiSqlEngine {
  private readonly storage: FileStorage;
  private snapshot: DatabaseSnapshot;

  constructor(dataDir: string) {
    this.storage = new FileStorage(dataDir);
    this.snapshot = this.storage.load();
  }

  reload(): void {
    this.snapshot = this.storage.load();
  }

  getDataDir(): string {
    return this.storage.dataDir;
  }

  listBoxNames(): string[] {
    return Object.values(this.snapshot.boxes).map((b) => b.name);
  }

  private getBoxOrThrow(name: string): BoxSchema {
    const key = name.toLowerCase();
    const box = this.snapshot.boxes[key];
    if (!box) {
      throw new ReiSqlError('RUNTIME_ERROR', `Box '${name}' doesn't exist yet~`);
    }
    return box;
  }

  private resolveColumn(box: BoxSchema, colName: string): ColumnDef {
    const lower = colName.toLowerCase();
    const found = box.columns.find((c) => c.name.toLowerCase() === lower);
    if (!found) {
      throw new ReiSqlError(
        'RUNTIME_ERROR',
        `Column '${colName}' does not exist in box '${box.name}'`
      );
    }
    return found;
  }

  private validateWhere(box: BoxSchema, expr: WhereExpr): void {
    switch (expr.type) {
      case 'binary_logic':
        this.validateWhere(box, expr.left);
        this.validateWhere(box, expr.right);
        return;
      case 'not':
        this.validateWhere(box, expr.expr);
        return;
      case 'comparison': {
        const col = this.resolveColumn(box, expr.column);
        if (expr.op === 'LIKE') {
          if (col.type !== 'TEXT' || typeof expr.value !== 'string') {
            throw new ReiSqlError(
              'RUNTIME_ERROR',
              `LIKE operator requires TEXT column '${col.name}' and a string pattern`
            );
          }
        } else {
          validateCellValue(col, expr.value);
          if (col.type === 'BOOL' && expr.op !== '=' && expr.op !== '!=') {
            throw new ReiSqlError(
              'RUNTIME_ERROR',
              `Operator '${expr.op}' cannot be used on BOOL column '${col.name}'`
            );
          }
        }
        return;
      }
    }
  }

  private evaluateWhere(box: BoxSchema, row: RowRecord, expr: WhereExpr): boolean {
    switch (expr.type) {
      case 'binary_logic':
        if (expr.op === 'AND') {
          return this.evaluateWhere(box, row, expr.left) && this.evaluateWhere(box, row, expr.right);
        }
        return this.evaluateWhere(box, row, expr.left) || this.evaluateWhere(box, row, expr.right);
      case 'not':
        return !this.evaluateWhere(box, row, expr.expr);
      case 'comparison': {
        const col = this.resolveColumn(box, expr.column);
        return compareCells(col, row[col.name], expr.op, expr.value);
      }
    }
  }

  executeSource(source: string): QueryExecutionResult[] {
    const statements = parseStatements(source);
    return statements.map((stmt) => this.executeStatement(stmt));
  }

  executeStatement(stmt: Statement): QueryExecutionResult {
    const politeTag = stmt.polite ? ' (so polite! 🌸)' : '';

    switch (stmt.kind) {
      case 'SUMMON_BOX': {
        const key = stmt.boxName.toLowerCase();
        if (this.snapshot.boxes[key]) {
          throw new ReiSqlError('RUNTIME_ERROR', `Box '${stmt.boxName}' already exists~`);
        }
        const seenCols = new Set<string>();
        for (const col of stmt.columns) {
          const lower = col.name.toLowerCase();
          if (seenCols.has(lower)) {
            throw new ReiSqlError('RUNTIME_ERROR', `Duplicate column name '${col.name}' in box '${stmt.boxName}'`);
          }
          seenCols.add(lower);
        }
        const now = new Date().toISOString();
        this.snapshot.boxes[key] = {
          name: stmt.boxName,
          columns: stmt.columns.map((c) => ({ ...c })),
          rows: [],
          createdAt: now,
          updatedAt: now
        };
        this.storage.save(this.snapshot);
        return {
          statementKind: 'SUMMON_BOX',
          polite: stmt.polite,
          message: `✨ Box '${stmt.boxName}' summoned with ${stmt.columns.length} column(s)!${politeTag}`
        };
      }

      case 'POOF_BOX': {
        const box = this.getBoxOrThrow(stmt.boxName);
        delete this.snapshot.boxes[box.name.toLowerCase()];
        this.storage.save(this.snapshot);
        return {
          statementKind: 'POOF_BOX',
          polite: stmt.polite,
          message: `💨 Poof! Box '${box.name}' vanished into sparkles~${politeTag}`
        };
      }

      case 'LIST_BOXES': {
        const boxes = Object.values(this.snapshot.boxes);
        return {
          statementKind: 'LIST_BOXES',
          polite: stmt.polite,
          message:
            boxes.length === 0
              ? `📭 No boxes summoned yet! Use SUMMON_BOX to create one~${politeTag}`
              : `📦 Found ${boxes.length} box(es) in storage~${politeTag}`,
          table: {
            columns: ['box_name', 'columns', 'rows'],
            rows: boxes.map((b) => [b.name, b.columns.length, b.rows.length])
          }
        };
      }

      case 'PEEK_SCHEMA': {
        const box = this.getBoxOrThrow(stmt.boxName);
        return {
          statementKind: 'PEEK_SCHEMA',
          polite: stmt.polite,
          message: `🔍 Schema for '${box.name}' (${box.rows.length} row(s))~${politeTag}`,
          table: {
            columns: ['column', 'type'],
            rows: box.columns.map((c) => [c.name, c.type])
          }
        };
      }

      case 'PUT_IN': {
        const box = this.getBoxOrThrow(stmt.boxName);
        let targetColumns: ColumnDef[];

        if (stmt.columns === null) {
          targetColumns = box.columns;
        } else {
          const seen = new Set<string>();
          targetColumns = stmt.columns.map((colName) => {
            const col = this.resolveColumn(box, colName);
            const lower = col.name.toLowerCase();
            if (seen.has(lower)) {
              throw new ReiSqlError('RUNTIME_ERROR', `Duplicate column '${col.name}' in PUT_IN column list`);
            }
            seen.add(lower);
            return col;
          });
          if (targetColumns.length !== box.columns.length) {
            const missing = box.columns
              .filter((c) => !seen.has(c.name.toLowerCase()))
              .map((c) => c.name);
            throw new ReiSqlError(
              'RUNTIME_ERROR',
              `PUT_IN for box '${box.name}' is missing column(s): ${missing.join(', ')}`
            );
          }
        }

        const newRows: RowRecord[] = [];
        for (const tuple of stmt.rows) {
          if (tuple.length !== targetColumns.length) {
            throw new ReiSqlError(
              'RUNTIME_ERROR',
              `Expected ${targetColumns.length} value(s) for box '${box.name}', got ${tuple.length}`
            );
          }
          const record: RowRecord = {};
          for (let i = 0; i < targetColumns.length; i++) {
            const col = targetColumns[i];
            const val = tuple[i];
            validateCellValue(col, val);
            record[col.name] = val;
          }
          newRows.push(record);
        }

        box.rows.push(...newRows);
        box.updatedAt = new Date().toISOString();
        this.storage.save(this.snapshot);
        return {
          statementKind: 'PUT_IN',
          polite: stmt.polite,
          affectedCount: newRows.length,
          message: `🐾 Put ${newRows.length} row(s) safely into '${box.name}'!${politeTag}`
        };
      }

      case 'PEEK': {
        const box = this.getBoxOrThrow(stmt.boxName);
        const projectedCols =
          stmt.columns === '*'
            ? box.columns
            : stmt.columns.map((colName) => this.resolveColumn(box, colName));

        if (stmt.when) {
          this.validateWhere(box, stmt.when);
        }
        const sortCol = stmt.sort ? this.resolveColumn(box, stmt.sort.column) : null;

        let matched = stmt.when
          ? box.rows.filter((r) => this.evaluateWhere(box, r, stmt.when!))
          : [...box.rows];

        if (sortCol && stmt.sort) {
          const dir = stmt.sort.direction === 'DESC' ? -1 : 1;
          matched = [...matched].sort((a, b) => {
            const va = a[sortCol.name];
            const vb = b[sortCol.name];
            if (va === vb) return 0;
            if (typeof va === 'number' && typeof vb === 'number') {
              return (va - vb) * dir;
            }
            if (typeof va === 'boolean' && typeof vb === 'boolean') {
              return (Number(va) - Number(vb)) * dir;
            }
            return String(va).localeCompare(String(vb)) * dir;
          });
        }

        if (stmt.only !== undefined) {
          matched = matched.slice(0, stmt.only);
        }

        return {
          statementKind: 'PEEK',
          polite: stmt.polite,
          affectedCount: matched.length,
          message: `👀 Peeked ${matched.length} row(s) from '${box.name}'!${politeTag}`,
          table: {
            columns: projectedCols.map((c) => c.name),
            rows: matched.map((r) => projectedCols.map((c) => r[c.name]))
          }
        };
      }

      case 'PAT_UPDATE': {
        const box = this.getBoxOrThrow(stmt.boxName);
        if (stmt.when) {
          this.validateWhere(box, stmt.when);
        }

        const seenAssign = new Set<string>();
        const validatedAssignments = stmt.assignments.map((a) => {
          const col = this.resolveColumn(box, a.column);
          const lower = col.name.toLowerCase();
          if (seenAssign.has(lower)) {
            throw new ReiSqlError('RUNTIME_ERROR', `Duplicate column '${col.name}' in SET clause`);
          }
          seenAssign.add(lower);
          validateCellValue(col, a.value);
          return { col, value: a.value };
        });

        let updatedCount = 0;
        for (const row of box.rows) {
          if (!stmt.when || this.evaluateWhere(box, row, stmt.when)) {
            for (const { col, value } of validatedAssignments) {
              row[col.name] = value;
            }
            updatedCount++;
          }
        }

        if (updatedCount > 0) {
          box.updatedAt = new Date().toISOString();
          this.storage.save(this.snapshot);
        }

        return {
          statementKind: 'PAT_UPDATE',
          polite: stmt.polite,
          affectedCount: updatedCount,
          message: `🎀 Headpat! Updated ${updatedCount} row(s) in '${box.name}'~${politeTag}`
        };
      }

      case 'BYE_BYE': {
        const box = this.getBoxOrThrow(stmt.boxName);
        if (stmt.when) {
          this.validateWhere(box, stmt.when);
        }

        const before = box.rows.length;
        box.rows = stmt.when
          ? box.rows.filter((r) => !this.evaluateWhere(box, r, stmt.when!))
          : [];
        const deletedCount = before - box.rows.length;

        if (deletedCount > 0) {
          box.updatedAt = new Date().toISOString();
          this.storage.save(this.snapshot);
        }

        return {
          statementKind: 'BYE_BYE',
          polite: stmt.polite,
          affectedCount: deletedCount,
          message: `👋 Bye-bye! Removed ${deletedCount} row(s) from '${box.name}'~${politeTag}`
        };
      }
    }
  }
}

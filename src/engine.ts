import { AuditLogger, type AuditEvent, type AuditEventType } from './audit.js';
import { ReiSqlError } from './errors.js';
import { resolveSecurityLimits, type SecurityLimits } from './limits.js';
import { parseStatements } from './parser.js';
import { matchLikePattern, validateIdentifier } from './security.js';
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

export interface ReiSqlEngineOptions {
  limits?: Partial<SecurityLimits>;
  auditLogPath?: string;
  maxAuditEvents?: number;
}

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

export class ReiSqlEngine {
  private readonly storage: FileStorage;
  private readonly limits: SecurityLimits;
  private readonly audit: AuditLogger;
  private snapshot: DatabaseSnapshot;

  constructor(dataDir: string, options?: ReiSqlEngineOptions) {
    this.limits = resolveSecurityLimits(options?.limits);
    this.audit = new AuditLogger({
      logFilePath: options?.auditLogPath,
      maxInMemoryEvents: options?.maxAuditEvents
    });
    this.storage = new FileStorage(dataDir, {
      maxSnapshotBytes: this.limits.maxSnapshotBytes,
      maxIdentifierLength: this.limits.maxIdentifierLength,
      maxColumnsPerBox: this.limits.maxColumnsPerBox,
      maxRowsPerBox: this.limits.maxRowsPerBox
    });

    this.snapshot = this.loadSnapshotWithAudit();
    this.audit.record({
      eventType: 'ENGINE_INIT',
      outcome: 'SUCCESS',
      detail: `Loaded ${Object.keys(this.snapshot.boxes).length} box(es)`
    });
  }

  private loadSnapshotWithAudit(): DatabaseSnapshot {
    try {
      const { snapshot, migratedFromLegacy } = this.storage.loadDetailed();
      if (migratedFromLegacy) {
        this.audit.record({
          eventType: 'STORAGE_MIGRATE',
          outcome: 'SUCCESS',
          detail: 'Migrated legacy v1 snapshot in memory to v2 checksummed model'
        });
      } else {
        this.audit.record({
          eventType: 'STORAGE_LOAD',
          outcome: 'SUCCESS',
          detail: `Verified snapshot (${Object.keys(snapshot.boxes).length} box(es))`
        });
      }
      return snapshot;
    } catch (err) {
      this.audit.record({
        eventType: 'STORAGE_INTEGRITY_FAILURE',
        outcome: 'ERROR',
        detail: err instanceof ReiSqlError ? err.code : 'STORAGE_ERROR'
      });
      throw err;
    }
  }

  reload(): void {
    this.snapshot = this.loadSnapshotWithAudit();
  }

  getDataDir(): string {
    return this.storage.dataDir;
  }

  getLimits(): Readonly<SecurityLimits> {
    return { ...this.limits };
  }

  getAuditLog(): readonly AuditEvent[] {
    return this.audit.getEvents();
  }

  listBoxNames(): string[] {
    return Object.values(this.snapshot.boxes).map((b) => b.name);
  }

  private assertTimeBudget(startedAtMs: number): void {
    if (Date.now() - startedAtMs > this.limits.maxExecutionTimeMs) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `Query execution exceeded time budget of ${this.limits.maxExecutionTimeMs}ms`
      );
    }
  }

  private getBoxOrThrow(name: string): BoxSchema {
    validateIdentifier(name, 'box name', this.limits.maxIdentifierLength);
    const key = name.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(this.snapshot.boxes, key)) {
      throw new ReiSqlError('RUNTIME_ERROR', `Box '${name}' doesn't exist yet~`);
    }
    return this.snapshot.boxes[key];
  }

  private resolveColumn(box: BoxSchema, colName: string): ColumnDef {
    validateIdentifier(colName, 'column name', this.limits.maxIdentifierLength);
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

  private compareCells(col: ColumnDef, left: CellValue, op: ComparisonOp, right: CellValue): boolean {
    if (op === 'LIKE') {
      if (col.type !== 'TEXT' || typeof left !== 'string' || typeof right !== 'string') {
        throw new ReiSqlError(
          'RUNTIME_ERROR',
          `LIKE operator can only compare TEXT column '${col.name}' with a string pattern`
        );
      }
      return matchLikePattern(
        left,
        right,
        this.limits.maxLikePatternLength,
        this.limits.maxLikeWildcards
      );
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

  private validateWhere(box: BoxSchema, expr: WhereExpr, depth = 1): void {
    if (depth > this.limits.maxNestingDepth) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `WHEN expression exceeds maximum nesting depth of ${this.limits.maxNestingDepth}`
      );
    }
    switch (expr.type) {
      case 'binary_logic':
        this.validateWhere(box, expr.left, depth + 1);
        this.validateWhere(box, expr.right, depth + 1);
        return;
      case 'not':
        this.validateWhere(box, expr.expr, depth + 1);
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
        return this.compareCells(col, row[col.name], expr.op, expr.value);
      }
    }
  }

  executeSource(source: string): QueryExecutionResult[] {
    const startedAtMs = Date.now();
    let statements: Statement[];
    try {
      statements = parseStatements(source, this.limits);
    } catch (err) {
      this.recordFailureAudit('INPUT_REJECTED', err);
      throw err;
    }

    const results: QueryExecutionResult[] = [];
    for (const stmt of statements) {
      this.assertTimeBudget(startedAtMs);
      results.push(this.executeStatement(stmt, startedAtMs));
    }
    return results;
  }

  executeStatement(stmt: Statement, startedAtMs = Date.now()): QueryExecutionResult {
    try {
      return this.executeStatementInternal(stmt, startedAtMs);
    } catch (err) {
      this.recordFailureAudit(stmt.kind, err, 'boxName' in stmt ? stmt.boxName : undefined);
      throw err;
    }
  }

  private recordFailureAudit(context: string, err: unknown, target?: string): void {
    let eventType: AuditEventType = 'INPUT_REJECTED';
    let detail = context;
    if (err instanceof ReiSqlError) {
      if (err.code === 'LIMIT_ERROR') {
        eventType = 'LIMIT_EXCEEDED';
      } else if (err.code === 'STORAGE_ERROR') {
        eventType = 'STORAGE_INTEGRITY_FAILURE';
      }
      detail = `${context}:${err.code}`;
    }
    this.audit.record({
      eventType,
      outcome: err instanceof ReiSqlError && err.code === 'STORAGE_ERROR' ? 'ERROR' : 'DENIED',
      ...(target ? { target } : {}),
      detail
    });
  }

  private executeStatementInternal(stmt: Statement, startedAtMs: number): QueryExecutionResult {
    const politeTag = stmt.polite ? ' (so polite! 🌸)' : '';

    switch (stmt.kind) {
      case 'SUMMON_BOX': {
        validateIdentifier(stmt.boxName, 'box name', this.limits.maxIdentifierLength);
        if (stmt.columns.length === 0 || stmt.columns.length > this.limits.maxColumnsPerBox) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `Box '${stmt.boxName}' must have between 1 and ${this.limits.maxColumnsPerBox} columns`
          );
        }
        const key = stmt.boxName.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(this.snapshot.boxes, key)) {
          throw new ReiSqlError('RUNTIME_ERROR', `Box '${stmt.boxName}' already exists~`);
        }
        const seenCols = new Set<string>();
        for (const col of stmt.columns) {
          validateIdentifier(col.name, 'column name', this.limits.maxIdentifierLength);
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
        this.audit.record({
          eventType: 'SCHEMA_CREATE',
          outcome: 'SUCCESS',
          target: stmt.boxName,
          detail: `Created box with ${stmt.columns.length} column(s)`
        });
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
        this.audit.record({
          eventType: 'SCHEMA_DROP',
          outcome: 'SUCCESS',
          target: box.name,
          detail: 'Dropped box'
        });
        return {
          statementKind: 'POOF_BOX',
          polite: stmt.polite,
          message: `💨 Poof! Box '${box.name}' vanished into sparkles~${politeTag}`
        };
      }

      case 'LIST_BOXES': {
        const boxes = Object.values(this.snapshot.boxes);
        this.audit.record({
          eventType: 'QUERY_READ',
          outcome: 'SUCCESS',
          detail: `LIST_BOXES (${boxes.length} box(es))`
        });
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
        this.audit.record({
          eventType: 'QUERY_READ',
          outcome: 'SUCCESS',
          target: box.name,
          detail: 'PEEK_SCHEMA'
        });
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
        if (stmt.rows.length > this.limits.maxInsertBatchRows) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `PUT_IN batch size (${stmt.rows.length}) exceeds limit of ${this.limits.maxInsertBatchRows} rows`
          );
        }
        if (box.rows.length + stmt.rows.length > this.limits.maxRowsPerBox) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `Box '${box.name}' would exceed maximum row capacity of ${this.limits.maxRowsPerBox}`
          );
        }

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
          this.assertTimeBudget(startedAtMs);
          if (tuple.length !== targetColumns.length) {
            throw new ReiSqlError(
              'RUNTIME_ERROR',
              `Expected ${targetColumns.length} value(s) for box '${box.name}', got ${tuple.length}`
            );
          }
          const record: RowRecord = Object.create(null) as RowRecord;
          for (let i = 0; i < targetColumns.length; i++) {
            const col = targetColumns[i];
            const val = tuple[i];
            validateCellValue(col, val);
            if (typeof val === 'string' && val.length > this.limits.maxStringLength) {
              throw new ReiSqlError(
                'LIMIT_ERROR',
                `String value exceeds maximum length of ${this.limits.maxStringLength} characters`
              );
            }
            record[col.name] = val;
          }
          newRows.push(record);
        }

        box.rows.push(...newRows);
        box.updatedAt = new Date().toISOString();
        this.storage.save(this.snapshot);
        this.audit.record({
          eventType: 'DATA_INSERT',
          outcome: 'SUCCESS',
          target: box.name,
          affectedCount: newRows.length
        });
        return {
          statementKind: 'PUT_IN',
          polite: stmt.polite,
          affectedCount: newRows.length,
          message: `🐾 Put ${newRows.length} row(s) safely into '${box.name}'!${politeTag}`
        };
      }

      case 'PEEK': {
        const box = this.getBoxOrThrow(stmt.boxName);
        if (stmt.only !== undefined && stmt.only > this.limits.maxResultRows) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `ONLY limit ${stmt.only} exceeds maximum result size of ${this.limits.maxResultRows} rows`
          );
        }

        const projectedCols =
          stmt.columns === '*'
            ? box.columns
            : stmt.columns.map((colName) => this.resolveColumn(box, colName));

        if (stmt.when) {
          this.validateWhere(box, stmt.when);
        }
        const sortCol = stmt.sort ? this.resolveColumn(box, stmt.sort.column) : null;

        let matched: RowRecord[];
        if (stmt.when) {
          matched = [];
          for (let i = 0; i < box.rows.length; i++) {
            if ((i & 255) === 0) this.assertTimeBudget(startedAtMs);
            if (this.evaluateWhere(box, box.rows[i], stmt.when)) {
              matched.push(box.rows[i]);
            }
          }
        } else {
          matched = [...box.rows];
        }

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

        if (matched.length > this.limits.maxResultRows) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `PEEK matched ${matched.length} row(s), exceeding limit of ${this.limits.maxResultRows}. Narrow with WHEN or ONLY`
          );
        }

        this.audit.record({
          eventType: 'QUERY_READ',
          outcome: 'SUCCESS',
          target: box.name,
          affectedCount: matched.length
        });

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
          if (typeof a.value === 'string' && a.value.length > this.limits.maxStringLength) {
            throw new ReiSqlError(
              'LIMIT_ERROR',
              `String value exceeds maximum length of ${this.limits.maxStringLength} characters`
            );
          }
          return { col, value: a.value };
        });

        let updatedCount = 0;
        for (let i = 0; i < box.rows.length; i++) {
          if ((i & 255) === 0) this.assertTimeBudget(startedAtMs);
          const row = box.rows[i];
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
        this.audit.record({
          eventType: 'DATA_UPDATE',
          outcome: 'SUCCESS',
          target: box.name,
          affectedCount: updatedCount
        });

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
        const kept: RowRecord[] = [];
        for (let i = 0; i < box.rows.length; i++) {
          if ((i & 255) === 0) this.assertTimeBudget(startedAtMs);
          const row = box.rows[i];
          if (stmt.when && !this.evaluateWhere(box, row, stmt.when)) {
            kept.push(row);
          }
        }
        box.rows = kept;
        const deletedCount = before - box.rows.length;

        if (deletedCount > 0) {
          box.updatedAt = new Date().toISOString();
          this.storage.save(this.snapshot);
        }
        this.audit.record({
          eventType: 'DATA_DELETE',
          outcome: 'SUCCESS',
          target: box.name,
          affectedCount: deletedCount
        });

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

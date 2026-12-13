import { ReiSqlError } from './errors.js';
import { tokenize } from './lexer.js';
import { resolveSecurityLimits, type SecurityLimits } from './limits.js';
import { normalizeLikePattern, validateIdentifier } from './security.js';
import type {
  CellValue,
  ColumnDef,
  ColumnType,
  ComparisonOp,
  SortClause,
  Statement,
  Token,
  WhereExpr
} from './types.js';

const COLUMN_TYPES = new Set<ColumnType>(['INT', 'NUM', 'TEXT', 'BOOL']);

class Parser {
  private readonly tokens: Token[];
  private readonly limits: SecurityLimits;
  private cursor = 0;
  private whereNodeCount = 0;

  constructor(tokens: Token[], limits: SecurityLimits) {
    this.tokens = tokens;
    this.limits = limits;
  }

  private current(offset = 0): Token {
    return this.tokens[Math.min(this.cursor + offset, this.tokens.length - 1)];
  }

  private advance(): Token {
    const tok = this.current();
    if (tok.kind !== 'EOF') {
      this.cursor++;
    }
    return tok;
  }

  private matchKeyword(kw: string): boolean {
    const tok = this.current();
    if (tok.kind === 'KEYWORD' && tok.upper === kw) {
      this.advance();
      return true;
    }
    return false;
  }

  private expectKeyword(kw: string): Token {
    const tok = this.current();
    if (tok.kind === 'KEYWORD' && tok.upper === kw) {
      return this.advance();
    }
    throw new ReiSqlError(
      'PARSER_ERROR',
      `Expected keyword '${kw}', got '${tok.value || tok.kind}'`,
      tok.pos
    );
  }

  private expectIdentifier(label = 'identifier'): string {
    const tok = this.current();
    if (tok.kind === 'IDENT') {
      this.advance();
      try {
        return validateIdentifier(tok.value, label, this.limits.maxIdentifierLength);
      } catch (err) {
        if (err instanceof ReiSqlError) {
          throw new ReiSqlError(err.code, err.message, tok.pos);
        }
        throw err;
      }
    }
    throw new ReiSqlError(
      'PARSER_ERROR',
      `Expected ${label}, got '${tok.value || tok.kind}'`,
      tok.pos
    );
  }

  private expectKind(kind: Token['kind'], label: string): Token {
    const tok = this.current();
    if (tok.kind === kind) {
      return this.advance();
    }
    throw new ReiSqlError(
      'PARSER_ERROR',
      `Expected ${label}, got '${tok.value || tok.kind}'`,
      tok.pos
    );
  }

  private parseLiteral(): CellValue {
    const tok = this.current();
    if (tok.kind === 'NUMBER') {
      this.advance();
      const num = Number(tok.value);
      if (!Number.isFinite(num)) {
        throw new ReiSqlError('PARSER_ERROR', 'Numeric literal is out of finite range', tok.pos);
      }
      return num;
    }
    if (tok.kind === 'STRING') {
      this.advance();
      return tok.value;
    }
    if (tok.kind === 'BOOL') {
      this.advance();
      return tok.value === 'YES';
    }
    throw new ReiSqlError(
      'PARSER_ERROR',
      `Expected literal value (number, string, or YES/NO/true/false), got '${tok.value || tok.kind}'`,
      tok.pos
    );
  }

  private parseIdentifierList(): string[] {
    const items: string[] = [this.expectIdentifier('column name')];
    while (this.current().kind === 'COMMA') {
      this.advance();
      if (items.length >= this.limits.maxColumnsPerBox) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `Column list exceeds maximum of ${this.limits.maxColumnsPerBox} columns`,
          this.current().pos
        );
      }
      items.push(this.expectIdentifier('column name'));
    }
    return items;
  }

  private parseLiteralTuple(): CellValue[] {
    this.expectKind('LPAREN', "'('");
    const values: CellValue[] = [this.parseLiteral()];
    while (this.current().kind === 'COMMA') {
      this.advance();
      if (values.length >= this.limits.maxColumnsPerBox) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `Tuple exceeds maximum of ${this.limits.maxColumnsPerBox} values`,
          this.current().pos
        );
      }
      values.push(this.parseLiteral());
    }
    this.expectKind('RPAREN', "')'");
    return values;
  }

  private bumpWhereNodes(pos: Token['pos']): void {
    this.whereNodeCount++;
    if (this.whereNodeCount > this.limits.maxWhereNodes) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `WHEN clause exceeds maximum complexity of ${this.limits.maxWhereNodes} nodes`,
        pos
      );
    }
  }

  private parseWhereExpr(depth = 1): WhereExpr {
    if (depth > this.limits.maxNestingDepth) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `WHEN expression exceeds maximum nesting depth of ${this.limits.maxNestingDepth}`,
        this.current().pos
      );
    }
    return this.parseOrExpr(depth);
  }

  private parseOrExpr(depth: number): WhereExpr {
    let left = this.parseAndExpr(depth);
    while (this.matchKeyword('OR')) {
      this.bumpWhereNodes(this.current().pos);
      const right = this.parseAndExpr(depth);
      left = { type: 'binary_logic', op: 'OR', left, right };
    }
    return left;
  }

  private parseAndExpr(depth: number): WhereExpr {
    let left = this.parseNotExpr(depth);
    while (this.matchKeyword('AND')) {
      this.bumpWhereNodes(this.current().pos);
      const right = this.parseNotExpr(depth);
      left = { type: 'binary_logic', op: 'AND', left, right };
    }
    return left;
  }

  private parseNotExpr(depth: number): WhereExpr {
    if (this.matchKeyword('NOT')) {
      if (depth + 1 > this.limits.maxNestingDepth) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `WHEN expression exceeds maximum nesting depth of ${this.limits.maxNestingDepth}`,
          this.current().pos
        );
      }
      this.bumpWhereNodes(this.current().pos);
      return { type: 'not', expr: this.parseNotExpr(depth + 1) };
    }
    return this.parsePrimaryExpr(depth);
  }

  private parsePrimaryExpr(depth: number): WhereExpr {
    if (this.current().kind === 'LPAREN') {
      this.advance();
      const inner = this.parseWhereExpr(depth + 1);
      this.expectKind('RPAREN', "')'");
      return inner;
    }

    this.bumpWhereNodes(this.current().pos);
    const column = this.expectIdentifier('column name');
    const opTok = this.current();
    let op: ComparisonOp;
    if (opTok.kind === 'OPERATOR') {
      this.advance();
      op = opTok.value as ComparisonOp;
    } else if (opTok.kind === 'KEYWORD' && opTok.upper === 'LIKE') {
      this.advance();
      op = 'LIKE';
    } else {
      throw new ReiSqlError(
        'PARSER_ERROR',
        `Expected comparison operator (=, !=, >, <, >=, <=, LIKE), got '${opTok.value || opTok.kind}'`,
        opTok.pos
      );
    }

    const value = this.parseLiteral();
    if (op === 'LIKE') {
      if (typeof value !== 'string') {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `LIKE operator requires a string pattern`,
          opTok.pos
        );
      }
      normalizeLikePattern(
        value,
        this.limits.maxLikePatternLength,
        this.limits.maxLikeWildcards
      );
    }

    return { type: 'comparison', column, op, value };
  }

  private parseSummonBox(polite: boolean): Statement {
    const boxName = this.expectIdentifier('box name');
    this.expectKind('LPAREN', "'('");
    const columns: ColumnDef[] = [];

    do {
      if (columns.length >= this.limits.maxColumnsPerBox) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `Box schema exceeds maximum of ${this.limits.maxColumnsPerBox} columns`,
          this.current().pos
        );
      }
      const colName = this.expectIdentifier('column name');
      const typeTok = this.current();
      if (typeTok.kind !== 'KEYWORD' || !COLUMN_TYPES.has(typeTok.upper as ColumnType)) {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `Expected column type (INT, NUM, TEXT, BOOL), got '${typeTok.value || typeTok.kind}'`,
          typeTok.pos
        );
      }
      this.advance();
      columns.push({ name: colName, type: typeTok.upper as ColumnType });
    } while (this.current().kind === 'COMMA' && this.advance());

    this.expectKind('RPAREN', "')'");
    return { kind: 'SUMMON_BOX', polite, boxName, columns };
  }

  private parsePutIn(polite: boolean): Statement {
    const boxName = this.expectIdentifier('box name');
    let columns: string[] | null = null;
    if (this.current().kind === 'LPAREN') {
      this.advance();
      columns = this.parseIdentifierList();
      this.expectKind('RPAREN', "')'");
    }
    this.expectKeyword('VALUES');

    const rows: CellValue[][] = [this.parseLiteralTuple()];
    while (this.current().kind === 'COMMA') {
      this.advance();
      if (rows.length >= this.limits.maxInsertBatchRows) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `PUT_IN batch exceeds maximum of ${this.limits.maxInsertBatchRows} rows`,
          this.current().pos
        );
      }
      rows.push(this.parseLiteralTuple());
    }

    return { kind: 'PUT_IN', polite, boxName, columns, rows };
  }

  private parsePeek(polite: boolean): Statement {
    let columns: '*' | string[];
    if (this.current().kind === 'STAR') {
      this.advance();
      columns = '*';
    } else {
      columns = this.parseIdentifierList();
    }

    this.expectKeyword('FROM');
    const boxName = this.expectIdentifier('box name');

    let when: WhereExpr | undefined;
    if (this.matchKeyword('WHEN')) {
      this.whereNodeCount = 0;
      when = this.parseWhereExpr();
    }

    let sort: SortClause | undefined;
    if (this.matchKeyword('SORT')) {
      const column = this.expectIdentifier('sort column');
      let direction: 'ASC' | 'DESC' = 'ASC';
      if (this.matchKeyword('ASC')) {
        direction = 'ASC';
      } else if (this.matchKeyword('DESC')) {
        direction = 'DESC';
      }
      sort = { column, direction };
    }

    let only: number | undefined;
    if (this.matchKeyword('ONLY')) {
      const limitTok = this.current();
      if (limitTok.kind !== 'NUMBER') {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `ONLY requires a non-negative integer, got '${limitTok.value || limitTok.kind}'`,
          limitTok.pos
        );
      }
      this.advance();
      const parsed = Number(limitTok.value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `ONLY requires a non-negative integer, got '${limitTok.value}'`,
          limitTok.pos
        );
      }
      if (parsed > this.limits.maxResultRows) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `ONLY limit ${parsed} exceeds maximum result size of ${this.limits.maxResultRows} rows`,
          limitTok.pos
        );
      }
      only = parsed;
    }

    return { kind: 'PEEK', polite, columns, boxName, when, sort, only };
  }

  private parsePatUpdate(polite: boolean): Statement {
    const boxName = this.expectIdentifier('box name');
    this.expectKeyword('SET');

    const assignments: { column: string; value: CellValue }[] = [];
    do {
      if (assignments.length >= this.limits.maxColumnsPerBox) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `SET clause exceeds maximum of ${this.limits.maxColumnsPerBox} assignments`,
          this.current().pos
        );
      }
      const column = this.expectIdentifier('column name');
      const eqTok = this.current();
      if (eqTok.kind !== 'OPERATOR' || eqTok.value !== '=') {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `Expected '=' in SET assignment, got '${eqTok.value || eqTok.kind}'`,
          eqTok.pos
        );
      }
      this.advance();
      const value = this.parseLiteral();
      assignments.push({ column, value });
    } while (this.current().kind === 'COMMA' && this.advance());

    let when: WhereExpr | undefined;
    if (this.matchKeyword('WHEN')) {
      this.whereNodeCount = 0;
      when = this.parseWhereExpr();
    }

    return { kind: 'PAT_UPDATE', polite, boxName, assignments, when };
  }

  private parseByeBye(polite: boolean): Statement {
    this.expectKeyword('FROM');
    const boxName = this.expectIdentifier('box name');
    let when: WhereExpr | undefined;
    if (this.matchKeyword('WHEN')) {
      this.whereNodeCount = 0;
      when = this.parseWhereExpr();
    }
    return { kind: 'BYE_BYE', polite, boxName, when };
  }

  private parseSingleStatement(): Statement {
    const polite = this.matchKeyword('PLEASE');
    const cmdTok = this.current();

    if (cmdTok.kind !== 'KEYWORD') {
      throw new ReiSqlError(
        'PARSER_ERROR',
        polite
          ? `Expected a cute command after PLEASE (e.g. PEEK, SUMMON_BOX, PUT_IN), got '${cmdTok.value || cmdTok.kind}'`
          : `Expected a reiSQL command (e.g. SUMMON_BOX, PEEK, PUT_IN), got '${cmdTok.value || cmdTok.kind}'`,
        cmdTok.pos
      );
    }

    this.advance();
    switch (cmdTok.upper) {
      case 'SUMMON_BOX':
        return this.parseSummonBox(polite);
      case 'POOF_BOX':
        return { kind: 'POOF_BOX', polite, boxName: this.expectIdentifier('box name') };
      case 'LIST_BOXES':
        return { kind: 'LIST_BOXES', polite };
      case 'PEEK_SCHEMA':
        return { kind: 'PEEK_SCHEMA', polite, boxName: this.expectIdentifier('box name') };
      case 'PUT_IN':
        return this.parsePutIn(polite);
      case 'PEEK':
        return this.parsePeek(polite);
      case 'PAT_UPDATE':
        return this.parsePatUpdate(polite);
      case 'BYE_BYE':
        return this.parseByeBye(polite);
      default:
        throw new ReiSqlError(
          'PARSER_ERROR',
          `Unknown or unexpected keyword '${cmdTok.value}' at start of statement`,
          cmdTok.pos
        );
    }
  }

  parseAll(): Statement[] {
    const statements: Statement[] = [];

    while (this.current().kind !== 'EOF') {
      while (this.current().kind === 'TERMINATOR') {
        this.advance();
      }
      if (this.current().kind === 'EOF') break;

      if (statements.length >= this.limits.maxStatements) {
        throw new ReiSqlError(
          'LIMIT_ERROR',
          `Batch exceeds maximum of ${this.limits.maxStatements} statements`,
          this.current().pos
        );
      }

      const stmt = this.parseSingleStatement();
      statements.push(stmt);

      const next = this.current();
      if (next.kind === 'TERMINATOR') {
        this.advance();
      } else if (next.kind !== 'EOF') {
        throw new ReiSqlError(
          'PARSER_ERROR',
          `Expected statement terminator (';', '~', or ':3') before '${next.value || next.kind}'`,
          next.pos
        );
      }
    }

    return statements;
  }
}

export function parseStatements(source: string, limitOverrides?: Partial<SecurityLimits>): Statement[] {
  const limits = resolveSecurityLimits(limitOverrides);
  const tokens = tokenize(source, limits);
  return new Parser(tokens, limits).parseAll();
}

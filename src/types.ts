export type ColumnType = 'INT' | 'NUM' | 'TEXT' | 'BOOL';

export type CellValue = number | string | boolean;

export type RowRecord = Record<string, CellValue>;

export interface ColumnDef {
  name: string;
  type: ColumnType;
}

export interface BoxSchema {
  name: string;
  columns: ColumnDef[];
  rows: RowRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface DatabaseSnapshot {
  version: number;
  boxes: Record<string, BoxSchema>;
}

export interface SourcePosition {
  line: number;
  column: number;
}

export type TokenKind =
  | 'KEYWORD'
  | 'IDENT'
  | 'NUMBER'
  | 'STRING'
  | 'BOOL'
  | 'OPERATOR'
  | 'LPAREN'
  | 'RPAREN'
  | 'COMMA'
  | 'STAR'
  | 'TERMINATOR'
  | 'EOF';

export interface Token {
  kind: TokenKind;
  value: string;
  upper?: string;
  pos: SourcePosition;
}

export type ComparisonOp = '=' | '!=' | '>' | '<' | '>=' | '<=' | 'LIKE';

export type WhereExpr =
  | {
      type: 'binary_logic';
      op: 'AND' | 'OR';
      left: WhereExpr;
      right: WhereExpr;
    }
  | {
      type: 'not';
      expr: WhereExpr;
    }
  | {
      type: 'comparison';
      column: string;
      op: ComparisonOp;
      value: CellValue;
    };

export interface SortClause {
  column: string;
  direction: 'ASC' | 'DESC';
}

export type Statement =
  | {
      kind: 'SUMMON_BOX';
      polite: boolean;
      boxName: string;
      columns: ColumnDef[];
    }
  | {
      kind: 'POOF_BOX';
      polite: boolean;
      boxName: string;
    }
  | {
      kind: 'LIST_BOXES';
      polite: boolean;
    }
  | {
      kind: 'PEEK_SCHEMA';
      polite: boolean;
      boxName: string;
    }
  | {
      kind: 'PUT_IN';
      polite: boolean;
      boxName: string;
      columns: string[] | null;
      rows: CellValue[][];
    }
  | {
      kind: 'PEEK';
      polite: boolean;
      columns: '*' | string[];
      boxName: string;
      when?: WhereExpr;
      sort?: SortClause;
      only?: number;
    }
  | {
      kind: 'PAT_UPDATE';
      polite: boolean;
      boxName: string;
      assignments: { column: string; value: CellValue }[];
      when?: WhereExpr;
    }
  | {
      kind: 'BYE_BYE';
      polite: boolean;
      boxName: string;
      when?: WhereExpr;
    };

export interface TableResult {
  columns: string[];
  rows: CellValue[][];
}

export interface QueryExecutionResult {
  statementKind: Statement['kind'];
  polite: boolean;
  message: string;
  table?: TableResult;
  affectedCount?: number;
}

import type { SourcePosition } from './types.js';

export type ReiSqlErrorCode =
  | 'LEXER_ERROR'
  | 'PARSER_ERROR'
  | 'RUNTIME_ERROR'
  | 'STORAGE_ERROR';

export class ReiSqlError extends Error {
  readonly code: ReiSqlErrorCode;
  readonly pos?: SourcePosition;

  constructor(code: ReiSqlErrorCode, message: string, pos?: SourcePosition) {
    super(message);
    this.name = 'ReiSqlError';
    this.code = code;
    this.pos = pos;
  }
}

export function formatReiSqlError(err: unknown): string {
  if (err instanceof ReiSqlError) {
    const loc = err.pos ? ` (line ${err.pos.line}, col ${err.pos.column})` : '';
    return `💫 Oopsie! [${err.code}]${loc}: ${err.message}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `💫 Oopsie! Something went wrong~: ${msg}`;
}

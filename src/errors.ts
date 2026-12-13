import type { SourcePosition } from './types.js';

export type ReiSqlErrorCode =
  | 'LEXER_ERROR'
  | 'PARSER_ERROR'
  | 'RUNTIME_ERROR'
  | 'STORAGE_ERROR'
  | 'VALIDATION_ERROR'
  | 'LIMIT_ERROR';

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

/**
 * Strips Windows/POSIX filesystem paths and control characters from error text
 * so internal host details are not disclosed to callers.
 */
export function sanitizeErrorMessage(message: string): string {
  return message
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '<path>')
    .replace(/\/(?:[\w.-]+\/)+[\w.-]*/g, '<path>')
    .replace(/[\r\n\t\0]/g, ' ')
    .trim();
}

export function formatReiSqlError(err: unknown): string {
  if (err instanceof ReiSqlError) {
    const loc = err.pos ? ` (line ${err.pos.line}, col ${err.pos.column})` : '';
    return `💫 Oopsie! [${err.code}]${loc}: ${sanitizeErrorMessage(err.message)}`;
  }
  return '💫 Oopsie! [INTERNAL_ERROR]: An unexpected internal error occurred';
}

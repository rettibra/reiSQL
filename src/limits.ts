import { ReiSqlError } from './errors.js';

export interface SecurityLimits {
  /** Maximum raw query source length in characters. */
  maxQueryLength: number;
  /** Maximum number of lexer tokens per source input. */
  maxTokens: number;
  /** Maximum number of statements per source batch. */
  maxStatements: number;
  /** Maximum nesting depth for WHEN boolean expressions and parentheses. */
  maxNestingDepth: number;
  /** Maximum AST nodes allowed inside a single WHEN expression. */
  maxWhereNodes: number;
  /** Maximum length of a box or column identifier in characters. */
  maxIdentifierLength: number;
  /** Maximum length of a string literal in characters. */
  maxStringLength: number;
  /** Maximum length of a LIKE pattern string in characters. */
  maxLikePatternLength: number;
  /** Maximum number of '%' wildcards in a LIKE pattern after collapsing repeats. */
  maxLikeWildcards: number;
  /** Maximum number of columns per box schema. */
  maxColumnsPerBox: number;
  /** Maximum number of rows allowed in a single PUT_IN statement. */
  maxInsertBatchRows: number;
  /** Maximum total rows stored in a single box. */
  maxRowsPerBox: number;
  /** Maximum rows returned by a single PEEK query. */
  maxResultRows: number;
  /** Maximum snapshot file size in bytes when loading from disk. */
  maxSnapshotBytes: number;
  /** Maximum .reisql script file size in bytes in CLI mode. */
  maxScriptBytes: number;
  /** Maximum per-batch execution wall-clock budget in milliseconds. */
  maxExecutionTimeMs: number;
}

export const DEFAULT_SECURITY_LIMITS: Readonly<SecurityLimits> = Object.freeze({
  maxQueryLength: 65_536,
  maxTokens: 4_096,
  maxStatements: 128,
  maxNestingDepth: 32,
  maxWhereNodes: 256,
  maxIdentifierLength: 64,
  maxStringLength: 8_192,
  maxLikePatternLength: 128,
  maxLikeWildcards: 8,
  maxColumnsPerBox: 64,
  maxInsertBatchRows: 1_000,
  maxRowsPerBox: 50_000,
  maxResultRows: 1_000,
  maxSnapshotBytes: 64 * 1024 * 1024,
  maxScriptBytes: 1 * 1024 * 1024,
  maxExecutionTimeMs: 2_000
});

export function resolveSecurityLimits(overrides?: Partial<SecurityLimits>): SecurityLimits {
  if (!overrides) {
    return { ...DEFAULT_SECURITY_LIMITS };
  }
  const merged: SecurityLimits = { ...DEFAULT_SECURITY_LIMITS };
  for (const key of Object.keys(DEFAULT_SECURITY_LIMITS) as (keyof SecurityLimits)[]) {
    const val = overrides[key];
    if (val !== undefined) {
      if (typeof val !== 'number' || !Number.isInteger(val) || val < 1) {
        throw new ReiSqlError('VALIDATION_ERROR', `Security limit '${key}' must be a positive integer`);
      }
      merged[key] = val;
    }
  }
  return merged;
}

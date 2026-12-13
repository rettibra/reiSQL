import { ReiSqlError } from './errors.js';
import { resolveSecurityLimits, type SecurityLimits } from './limits.js';
import { assertNoNullBytes } from './security.js';
import type { SourcePosition, Token } from './types.js';

const KEYWORDS = new Set<string>([
  'PLEASE',
  'SUMMON_BOX',
  'POOF_BOX',
  'LIST_BOXES',
  'PEEK_SCHEMA',
  'PUT_IN',
  'VALUES',
  'PEEK',
  'FROM',
  'WHEN',
  'SORT',
  'ASC',
  'DESC',
  'ONLY',
  'PAT_UPDATE',
  'SET',
  'BYE_BYE',
  'AND',
  'OR',
  'NOT',
  'LIKE',
  'INT',
  'NUM',
  'TEXT',
  'BOOL'
]);

const BOOL_LITERALS: Record<string, 'YES' | 'NO'> = {
  YES: 'YES',
  TRUE: 'YES',
  NO: 'NO',
  FALSE: 'NO'
};

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

function isIdentStart(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_';
}

function isIdentPart(ch: string): boolean {
  return isIdentStart(ch) || isDigit(ch);
}

export function tokenize(input: string, limitOverrides?: Partial<SecurityLimits>): Token[] {
  if (typeof input !== 'string') {
    throw new ReiSqlError('VALIDATION_ERROR', 'Query source must be a string');
  }
  const limits = resolveSecurityLimits(limitOverrides);
  assertNoNullBytes(input, 'query source');

  if (input.length > limits.maxQueryLength) {
    throw new ReiSqlError(
      'LIMIT_ERROR',
      `Query exceeds maximum allowed length of ${limits.maxQueryLength} characters`
    );
  }

  const tokens: Token[] = [];
  let idx = 0;
  let line = 1;
  let column = 1;

  const peek = (offset = 0): string => input[idx + offset] ?? '';
  const pos = (): SourcePosition => ({ line, column });

  const pushToken = (token: Token): void => {
    if (tokens.length >= limits.maxTokens) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `Query exceeds maximum token limit of ${limits.maxTokens}`,
        token.pos
      );
    }
    tokens.push(token);
  };

  const advance = (count = 1): void => {
    for (let i = 0; i < count; i++) {
      const ch = input[idx++];
      if (ch === '\n') {
        line++;
        column = 1;
      } else {
        column++;
      }
    }
  };

  while (idx < input.length) {
    const ch = peek();

    if (isWhitespace(ch)) {
      advance();
      continue;
    }

    // Line comments: -- ... or # ...
    if ((ch === '-' && peek(1) === '-') || ch === '#') {
      while (idx < input.length && peek() !== '\n') {
        advance();
      }
      continue;
    }

    const startPos = pos();

    // Statement terminators: ;, ~, :3
    if (ch === ';' || ch === '~') {
      advance();
      pushToken({ kind: 'TERMINATOR', value: ch, pos: startPos });
      continue;
    }

    if (ch === ':') {
      if (peek(1) === '3') {
        advance(2);
        pushToken({ kind: 'TERMINATOR', value: ':3', pos: startPos });
        continue;
      }
      throw new ReiSqlError(
        'LEXER_ERROR',
        `Unexpected ':' — did you mean ':3' as a cute statement terminator?`,
        startPos
      );
    }

    // Punctuation
    if (ch === '(') {
      advance();
      pushToken({ kind: 'LPAREN', value: '(', pos: startPos });
      continue;
    }
    if (ch === ')') {
      advance();
      pushToken({ kind: 'RPAREN', value: ')', pos: startPos });
      continue;
    }
    if (ch === ',') {
      advance();
      pushToken({ kind: 'COMMA', value: ',', pos: startPos });
      continue;
    }
    if (ch === '*') {
      advance();
      pushToken({ kind: 'STAR', value: '*', pos: startPos });
      continue;
    }

    // Operators
    if (ch === '!' && peek(1) === '=') {
      advance(2);
      pushToken({ kind: 'OPERATOR', value: '!=', pos: startPos });
      continue;
    }
    if (ch === '<' && peek(1) === '>') {
      advance(2);
      pushToken({ kind: 'OPERATOR', value: '!=', pos: startPos });
      continue;
    }
    if (ch === '>' && peek(1) === '=') {
      advance(2);
      pushToken({ kind: 'OPERATOR', value: '>=', pos: startPos });
      continue;
    }
    if (ch === '<' && peek(1) === '=') {
      advance(2);
      pushToken({ kind: 'OPERATOR', value: '<=', pos: startPos });
      continue;
    }
    if (ch === '=' || ch === '>' || ch === '<') {
      advance();
      pushToken({ kind: 'OPERATOR', value: ch, pos: startPos });
      continue;
    }

    // String literals ("..." or '...')
    if (ch === '"' || ch === "'") {
      const quote = ch;
      advance();
      let str = '';
      let closed = false;

      while (idx < input.length) {
        const cur = peek();
        if (cur === quote) {
          advance();
          closed = true;
          break;
        }
        if (cur === '\\') {
          advance();
          if (idx >= input.length) {
            break;
          }
          const esc = peek();
          advance();
          let decoded: string;
          switch (esc) {
            case 'n':
              decoded = '\n';
              break;
            case 'r':
              decoded = '\r';
              break;
            case 't':
              decoded = '\t';
              break;
            case '\\':
              decoded = '\\';
              break;
            case '"':
              decoded = '"';
              break;
            case "'":
              decoded = "'";
              break;
            default:
              decoded = esc;
              break;
          }
          if (str.length + 1 > limits.maxStringLength) {
            throw new ReiSqlError(
              'LIMIT_ERROR',
              `String literal exceeds maximum length of ${limits.maxStringLength} characters`,
              startPos
            );
          }
          str += decoded;
          continue;
        }
        if (str.length + 1 > limits.maxStringLength) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `String literal exceeds maximum length of ${limits.maxStringLength} characters`,
            startPos
          );
        }
        str += cur;
        advance();
      }

      if (!closed) {
        throw new ReiSqlError(
          'LEXER_ERROR',
          `Unterminated string literal starting with ${quote}`,
          startPos
        );
      }

      pushToken({ kind: 'STRING', value: str, pos: startPos });
      continue;
    }

    // Numeric literals (positive or negative)
    if (isDigit(ch) || (ch === '-' && isDigit(peek(1)))) {
      let numStr = '';
      if (ch === '-') {
        numStr += '-';
        advance();
      }
      while (idx < input.length && isDigit(peek())) {
        numStr += peek();
        advance();
      }
      if (peek() === '.') {
        if (!isDigit(peek(1))) {
          throw new ReiSqlError(
            'LEXER_ERROR',
            `Invalid number literal '${numStr}.' — digits expected after decimal point`,
            startPos
          );
        }
        numStr += '.';
        advance();
        while (idx < input.length && isDigit(peek())) {
          numStr += peek();
          advance();
        }
      }
      if (numStr.length > 64) {
        throw new ReiSqlError('LIMIT_ERROR', 'Numeric literal exceeds maximum digit length', startPos);
      }
      pushToken({ kind: 'NUMBER', value: numStr, pos: startPos });
      continue;
    }

    // Identifiers, keywords, and boolean literals
    if (isIdentStart(ch)) {
      let ident = '';
      while (idx < input.length && isIdentPart(peek())) {
        ident += peek();
        advance();
        if (ident.length > limits.maxIdentifierLength) {
          throw new ReiSqlError(
            'LIMIT_ERROR',
            `Identifier exceeds maximum length of ${limits.maxIdentifierLength} characters`,
            startPos
          );
        }
      }
      const upper = ident.toUpperCase();
      if (BOOL_LITERALS[upper]) {
        pushToken({
          kind: 'BOOL',
          value: BOOL_LITERALS[upper],
          upper,
          pos: startPos
        });
      } else if (KEYWORDS.has(upper)) {
        pushToken({
          kind: 'KEYWORD',
          value: ident,
          upper,
          pos: startPos
        });
      } else {
        pushToken({
          kind: 'IDENT',
          value: ident,
          pos: startPos
        });
      }
      continue;
    }

    throw new ReiSqlError(
      'LEXER_ERROR',
      `Unexpected character (code 0x${ch.charCodeAt(0).toString(16)})`,
      startPos
    );
  }

  tokens.push({ kind: 'EOF', value: '', pos: pos() });
  return tokens;
}

import { ReiSqlError } from './errors.js';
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

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let idx = 0;
  let line = 1;
  let column = 1;

  const peek = (offset = 0): string => input[idx + offset] ?? '';
  const pos = (): SourcePosition => ({ line, column });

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
      tokens.push({ kind: 'TERMINATOR', value: ch, pos: startPos });
      continue;
    }

    if (ch === ':') {
      if (peek(1) === '3') {
        advance(2);
        tokens.push({ kind: 'TERMINATOR', value: ':3', pos: startPos });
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
      tokens.push({ kind: 'LPAREN', value: '(', pos: startPos });
      continue;
    }
    if (ch === ')') {
      advance();
      tokens.push({ kind: 'RPAREN', value: ')', pos: startPos });
      continue;
    }
    if (ch === ',') {
      advance();
      tokens.push({ kind: 'COMMA', value: ',', pos: startPos });
      continue;
    }
    if (ch === '*') {
      advance();
      tokens.push({ kind: 'STAR', value: '*', pos: startPos });
      continue;
    }

    // Operators
    if (ch === '!' && peek(1) === '=') {
      advance(2);
      tokens.push({ kind: 'OPERATOR', value: '!=', pos: startPos });
      continue;
    }
    if (ch === '<' && peek(1) === '>') {
      advance(2);
      tokens.push({ kind: 'OPERATOR', value: '!=', pos: startPos });
      continue;
    }
    if (ch === '>' && peek(1) === '=') {
      advance(2);
      tokens.push({ kind: 'OPERATOR', value: '>=', pos: startPos });
      continue;
    }
    if (ch === '<' && peek(1) === '=') {
      advance(2);
      tokens.push({ kind: 'OPERATOR', value: '<=', pos: startPos });
      continue;
    }
    if (ch === '=' || ch === '>' || ch === '<') {
      advance();
      tokens.push({ kind: 'OPERATOR', value: ch, pos: startPos });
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
          switch (esc) {
            case 'n':
              str += '\n';
              break;
            case 'r':
              str += '\r';
              break;
            case 't':
              str += '\t';
              break;
            case '\\':
              str += '\\';
              break;
            case '"':
              str += '"';
              break;
            case "'":
              str += "'";
              break;
            default:
              str += esc;
              break;
          }
          continue;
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

      tokens.push({ kind: 'STRING', value: str, pos: startPos });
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
      tokens.push({ kind: 'NUMBER', value: numStr, pos: startPos });
      continue;
    }

    // Identifiers, keywords, and boolean literals
    if (isIdentStart(ch)) {
      let ident = '';
      while (idx < input.length && isIdentPart(peek())) {
        ident += peek();
        advance();
      }
      const upper = ident.toUpperCase();
      if (BOOL_LITERALS[upper]) {
        tokens.push({
          kind: 'BOOL',
          value: BOOL_LITERALS[upper],
          upper,
          pos: startPos
        });
      } else if (KEYWORDS.has(upper)) {
        tokens.push({
          kind: 'KEYWORD',
          value: ident,
          upper,
          pos: startPos
        });
      } else {
        tokens.push({
          kind: 'IDENT',
          value: ident,
          pos: startPos
        });
      }
      continue;
    }

    throw new ReiSqlError(
      'LEXER_ERROR',
      `Unexpected character '${ch}'`,
      startPos
    );
  }

  tokens.push({ kind: 'EOF', value: '', pos: pos() });
  return tokens;
}

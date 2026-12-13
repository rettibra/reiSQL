import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tokenize } from '../src/lexer.js';
import { ReiSqlError } from '../src/errors.js';

describe('reiSQL Lexer', () => {
  it('tokenizes cute terminators ;, ~, :3 and PLEASE prefix', () => {
    const tokens = tokenize('PLEASE LIST_BOXES~ PEEK_SCHEMA kucing; POOF_BOX kucing:3');
    const kinds = tokens.map((t) => `${t.kind}:${t.upper ?? t.value}`);
    assert.deepEqual(kinds, [
      'KEYWORD:PLEASE',
      'KEYWORD:LIST_BOXES',
      'TERMINATOR:~',
      'KEYWORD:PEEK_SCHEMA',
      'IDENT:kucing',
      'TERMINATOR:;',
      'KEYWORD:POOF_BOX',
      'IDENT:kucing',
      'TERMINATOR::3',
      'EOF:'
    ]);
  });

  it('tokenizes strings with escapes, negative/decimal numbers, and YES/NO/true/false booleans', () => {
    const tokens = tokenize('PUT_IN t VALUES (-42, 3.14, "hi\\n\\"rei\\"", YES, false, true, NO)~');
    const literals = tokens.filter((t) => ['NUMBER', 'STRING', 'BOOL'].includes(t.kind));
    assert.deepEqual(
      literals.map((t) => ({ kind: t.kind, value: t.value })),
      [
        { kind: 'NUMBER', value: '-42' },
        { kind: 'NUMBER', value: '3.14' },
        { kind: 'STRING', value: 'hi\n"rei"' },
        { kind: 'BOOL', value: 'YES' },
        { kind: 'BOOL', value: 'NO' },
        { kind: 'BOOL', value: 'YES' },
        { kind: 'BOOL', value: 'NO' }
      ]
    );
  });

  it('ignores -- and # line comments and tokenizes comparison operators', () => {
    const src = `
      -- comment line
      # another comment
      PEEK * FROM a WHEN x >= 1 AND y != 2 AND z <= 3 AND w <> 4~
    `;
    const ops = tokenize(src).filter((t) => t.kind === 'OPERATOR').map((t) => t.value);
    assert.deepEqual(ops, ['>=', '!=', '<=', '!=']);
  });

  it('throws LEXER_ERROR with position for invalid colon, unterminated string, and bad decimal', () => {
    assert.throws(
      () => tokenize('LIST_BOXES:2'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LEXER_ERROR' && err.pos?.line === 1
    );
    assert.throws(
      () => tokenize('PUT_IN a VALUES ("unclosed)'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LEXER_ERROR'
    );
    assert.throws(
      () => tokenize('PEEK * FROM a WHEN x = 12.'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LEXER_ERROR'
    );
  });
});

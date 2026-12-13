import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatements } from '../src/parser.js';
import { ReiSqlError } from '../src/errors.js';

describe('reiSQL Parser', () => {
  it('parses all 8 cute statement types with polite flag and terminators', () => {
    const src = `
      PLEASE SUMMON_BOX kucing (id INT, nama TEXT, berat NUM, lucu BOOL)~
      LIST_BOXES;
      PEEK_SCHEMA kucing:3
      PUT_IN kucing (id, nama, berat, lucu) VALUES (1, "Mochi", 3.5, YES), (2, "Yuki", 4.0, false)~
      PEEK id, nama FROM kucing WHEN lucu = YES SORT id DESC ONLY 5;
      PAT_UPDATE kucing SET nama = "Mochi Gemoy", lucu = true WHEN id = 1~
      BYE_BYE FROM kucing WHEN id != 1:3
      POOF_BOX kucing~
    `;
    const stmts = parseStatements(src);
    assert.equal(stmts.length, 8);
    assert.equal(stmts[0].kind, 'SUMMON_BOX');
    assert.equal(stmts[0].polite, true);
    assert.equal(stmts[1].kind, 'LIST_BOXES');
    assert.equal(stmts[2].kind, 'PEEK_SCHEMA');
    assert.equal(stmts[3].kind, 'PUT_IN');
    if (stmts[3].kind === 'PUT_IN') {
      assert.equal(stmts[3].rows.length, 2);
      assert.deepEqual(stmts[3].columns, ['id', 'nama', 'berat', 'lucu']);
    }
    assert.equal(stmts[4].kind, 'PEEK');
    if (stmts[4].kind === 'PEEK') {
      assert.deepEqual(stmts[4].sort, { column: 'id', direction: 'DESC' });
      assert.equal(stmts[4].only, 5);
    }
    assert.equal(stmts[5].kind, 'PAT_UPDATE');
    assert.equal(stmts[6].kind, 'BYE_BYE');
    assert.equal(stmts[7].kind, 'POOF_BOX');
  });

  it('respects AND higher precedence than OR and parentheses in WHEN', () => {
    const [stmt] = parseStatements('PEEK * FROM cat WHEN (a = 1 OR b = 2) AND c LIKE "Mo%" OR NOT d = YES~');
    assert.equal(stmt.kind, 'PEEK');
    if (stmt.kind === 'PEEK') {
      assert.equal(stmt.when?.type, 'binary_logic');
      if (stmt.when?.type === 'binary_logic') {
        assert.equal(stmt.when.op, 'OR');
        assert.equal(stmt.when.left.type, 'binary_logic');
        assert.equal(stmt.when.right.type, 'not');
      }
    }
  });

  it('rejects missing terminator between statements and invalid ONLY limit', () => {
    assert.throws(
      () => parseStatements('LIST_BOXES PEEK_SCHEMA kucing~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'PARSER_ERROR'
    );
    assert.throws(
      () => parseStatements('PEEK * FROM kucing ONLY -1~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'PARSER_ERROR'
    );
    assert.throws(
      () => parseStatements('PEEK * FROM kucing WHEN nama LIKE 123~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'PARSER_ERROR'
    );
  });
});

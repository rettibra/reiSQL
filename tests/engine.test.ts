import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReiSqlEngine } from '../src/engine.js';
import { ReiSqlError } from '../src/errors.js';

function withTempDataDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reisql-test-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('reiSQL Engine & Storage Persistence', () => {
  it('supports full CRUD lifecycle, WHEN operators, LIKE, SORT, and ONLY', () => {
    withTempDataDir((dir) => {
      const engine = new ReiSqlEngine(dir);

      const createRes = engine.executeSource(
        'PLEASE SUMMON_BOX kucing (id INT, nama TEXT, berat NUM, lucu BOOL)~'
      )[0];
      assert.match(createRes.message, /summoned/i);
      assert.match(createRes.message, /so polite/i);

      engine.executeSource(`
        PUT_IN kucing (id, nama, berat, lucu) VALUES
          (1, "Mochi", 3.2, YES),
          (2, "Matcha", 4.5, YES),
          (3, "Chonk", 8.1, NO),
          (4, "Milo", 2.9, true):3
      `);

      const listRes = engine.executeSource('LIST_BOXES~')[0];
      assert.deepEqual(listRes.table?.rows, [['kucing', 4, 4]]);

      const schemaRes = engine.executeSource('PEEK_SCHEMA kucing;')[0];
      assert.deepEqual(schemaRes.table?.rows, [
        ['id', 'INT'],
        ['nama', 'TEXT'],
        ['berat', 'NUM'],
        ['lucu', 'BOOL']
      ]);

      // WHEN with LIKE, comparison, AND/OR, SORT DESC, ONLY 2
      const peekRes = engine.executeSource(
        'PEEK id, nama, berat FROM kucing WHEN (lucu = YES AND nama LIKE "M%") AND berat >= 3.0 SORT berat DESC ONLY 2~'
      )[0];
      assert.deepEqual(peekRes.table?.columns, ['id', 'nama', 'berat']);
      assert.deepEqual(peekRes.table?.rows, [
        [2, 'Matcha', 4.5],
        [1, 'Mochi', 3.2]
      ]);

      // PAT_UPDATE
      const updRes = engine.executeSource(
        'PAT_UPDATE kucing SET nama = "Mochi Gemoy", berat = 3.8 WHEN id = 1~'
      )[0];
      assert.equal(updRes.affectedCount, 1);

      const checkUpd = engine.executeSource('PEEK nama, berat FROM kucing WHEN id = 1~')[0];
      assert.deepEqual(checkUpd.table?.rows, [['Mochi Gemoy', 3.8]]);

      // BYE_BYE conditional delete
      const delRes = engine.executeSource('BYE_BYE FROM kucing WHEN lucu = NO OR id > 3~')[0];
      assert.equal(delRes.affectedCount, 2);

      const remaining = engine.executeSource('PEEK id FROM kucing SORT id ASC~')[0];
      assert.deepEqual(remaining.table?.rows, [[1], [2]]);

      // POOF_BOX
      engine.executeSource('POOF_BOX kucing~');
      assert.deepEqual(engine.listBoxNames(), []);
    });
  });

  it('persists data atomically across sessions with zero leftover temp files', () => {
    withTempDataDir((dir) => {
      const engine1 = new ReiSqlEngine(dir);
      engine1.executeSource(`
        SUMMON_BOX snack (id INT, title TEXT, yummy BOOL)~
        PUT_IN snack VALUES (10, "Taiyaki", YES), (20, "Dango", true)~
      `);

      const files = fs.readdirSync(dir);
      assert.deepEqual(files, ['reisql.json']);

      const engine2 = new ReiSqlEngine(dir);
      const peek = engine2.executeSource('PEEK * FROM snack SORT id ASC~')[0];
      assert.deepEqual(peek.table?.rows, [
        [10, 'Taiyaki', true],
        [20, 'Dango', true]
      ]);
    });
  });

  it('enforces schema & runtime error handling cleanly', () => {
    withTempDataDir((dir) => {
      const engine = new ReiSqlEngine(dir);
      engine.executeSource('SUMMON_BOX items (id INT, label TEXT, active BOOL)~');

      // Duplicate box
      assert.throws(
        () => engine.executeSource('SUMMON_BOX items (id INT)~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Missing box
      assert.throws(
        () => engine.executeSource('PEEK * FROM ghost~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Type mismatch: float in INT column
      assert.throws(
        () => engine.executeSource('PUT_IN items VALUES (1.5, "x", YES)~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Wrong value count
      assert.throws(
        () => engine.executeSource('PUT_IN items VALUES (1, "x")~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Missing column in PUT_IN column list
      assert.throws(
        () => engine.executeSource('PUT_IN items (id, label) VALUES (1, "x")~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Unknown column in WHEN / SORT
      assert.throws(
        () => engine.executeSource('PEEK * FROM items WHEN nope = 1~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );
      assert.throws(
        () => engine.executeSource('PEEK * FROM items SORT nope DESC~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );

      // Ordering comparison on BOOL
      assert.throws(
        () => engine.executeSource('PEEK * FROM items WHEN active > YES~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'RUNTIME_ERROR'
      );
    });
  });
});

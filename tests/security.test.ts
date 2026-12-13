import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  ReiSqlEngine,
  ReiSqlError,
  formatReiSqlError,
  matchLikePattern,
  parseStatements,
  tokenize,
  validateIdentifier
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = path.resolve(__dirname, '..', 'src', 'cli.js');

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reisql-sec-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('reiSQL Security Controls & Boundary Tests', () => {
  it('enforces query length, token count, statement count, and nesting depth limits', () => {
    assert.throws(
      () => tokenize('LIST_BOXES\0~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'VALIDATION_ERROR'
    );

    assert.throws(
      () => tokenize('LIST_BOXES~', { maxQueryLength: 5 }),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    assert.throws(
      () => tokenize('PEEK a, b, c, d, e FROM t~', { maxTokens: 4 }),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    assert.throws(
      () => parseStatements('LIST_BOXES~ LIST_BOXES~ LIST_BOXES~', { maxStatements: 2 }),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    const deepParens = `${'('.repeat(40)}id = 1${')'.repeat(40)}`;
    assert.throws(
      () => parseStatements(`PEEK * FROM cats WHEN ${deepParens}~`),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    const deepNot = `${'NOT '.repeat(40)}id = 1`;
    assert.throws(
      () => parseStatements(`PEEK * FROM cats WHEN ${deepNot}~`),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    const wideWhere = Array.from({ length: 15 }, (_, i) => `id = ${i}`).join(' OR ');
    assert.throws(
      () => parseStatements(`PEEK * FROM cats WHEN ${wideWhere}~`, { maxWhereNodes: 10 }),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );
  });

  it('rejects oversized literals, non-finite numbers, and excessive row/result sizes', () => {
    assert.throws(
      () => tokenize(`PUT_IN t VALUES ("${'a'.repeat(30)}")~`, { maxStringLength: 16 }),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    assert.throws(
      () => tokenize(`PEEK * FROM ${'a'.repeat(70)}~`),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    // Overlong numeric literal (>64 chars) is rejected before float overflow
    assert.throws(
      () => parseStatements(`PEEK * FROM cats WHEN id = ${'9'.repeat(65)}~`),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );

    withTempDir((dir) => {
      const engine = new ReiSqlEngine(dir, {
        limits: {
          maxInsertBatchRows: 3,
          maxRowsPerBox: 4,
          maxResultRows: 2
        }
      });

      engine.executeSource('SUMMON_BOX items (id INT, name TEXT)~');

      assert.throws(
        () => engine.executeSource('PUT_IN items VALUES (1,"a"),(2,"b"),(3,"c"),(4,"d")~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
      );

      engine.executeSource('PUT_IN items VALUES (1,"a"),(2,"b"),(3,"c")~');
      assert.throws(
        () => engine.executeSource('PUT_IN items VALUES (4,"d"),(5,"e")~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
      );

      assert.throws(
        () => engine.executeSource('PEEK * FROM items~'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
      );

      const bounded = engine.executeSource('PEEK * FROM items ONLY 2~')[0];
      assert.equal(bounded.table?.rows.length, 2);
    });
  });

  it('blocks prototype pollution and invalid identifiers in both parser and engine AST', () => {
    for (const bad of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', '../evil', 'a/b', '']) {
      assert.throws(
        () => validateIdentifier(bad, 'box name'),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'VALIDATION_ERROR'
      );
    }

    assert.throws(
      () => parseStatements('SUMMON_BOX __proto__ (id INT)~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'VALIDATION_ERROR'
    );

    assert.throws(
      () => parseStatements('SUMMON_BOX safe_box (constructor TEXT)~'),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'VALIDATION_ERROR'
    );

    withTempDir((dir) => {
      const engine = new ReiSqlEngine(dir);
      // Direct AST call bypassing parser must still be blocked
      assert.throws(
        () =>
          engine.executeStatement({
            kind: 'SUMMON_BOX',
            polite: false,
            boxName: 'prototype',
            columns: [{ name: 'id', type: 'INT' }]
          }),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'VALIDATION_ERROR'
      );
    });
  });

  it('performs linear-time ReDoS-safe LIKE matching and rejects excessive wildcards', () => {
    // Pathological backtracking pattern in naive RegExp engines
    const text = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaab';
    const pattern = 'a%a%a%a%a%a%a%a%c';
    const start = Date.now();
    const matched = matchLikePattern(text, pattern, 128, 10);
    const elapsed = Date.now() - start;

    assert.equal(matched, false);
    assert.ok(elapsed < 100, `Expected fast LIKE evaluation, took ${elapsed}ms`);
    assert.equal(matchLikePattern('Mochi Gemoy', '%gem_y'), true);

    assert.throws(
      () => matchLikePattern('hello', '%a%b%c%d%e%f%g%h%i%', 128, 8),
      (err: unknown) => err instanceof ReiSqlError && err.code === 'LIMIT_ERROR'
    );
  });

  it('writes v2 SHA-256 checksummed snapshots, detects tampering, and safely migrates v1', () => {
    withTempDir((dir) => {
      const engine = new ReiSqlEngine(dir);
      engine.executeSource('SUMMON_BOX secrets (id INT, label TEXT)~');
      engine.executeSource('PUT_IN secrets VALUES (1, "alpha")~');

      const dbPath = path.join(dir, 'reisql.json');
      const envelope = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      assert.equal(envelope.format, 'reisql-snapshot');
      assert.equal(envelope.version, 2);
      assert.equal(envelope.algorithm, 'sha256');
      assert.match(envelope.checksum, /^[0-9a-f]{64}$/);

      // Tamper with stored row data without updating checksum
      const tampered = structuredClone(envelope);
      tampered.boxes.secrets.rows[0].label = 'tampered_value';
      fs.writeFileSync(dbPath, JSON.stringify(tampered, null, 2), 'utf8');

      assert.throws(
        () => new ReiSqlEngine(dir),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'STORAGE_ERROR'
      );

      // Tamper by stripping checksum from v2 envelope (downgrade attack check)
      const stripped = structuredClone(envelope);
      delete stripped.checksum;
      fs.writeFileSync(dbPath, JSON.stringify(stripped, null, 2), 'utf8');

      assert.throws(
        () => new ReiSqlEngine(dir),
        (err: unknown) => err instanceof ReiSqlError && err.code === 'STORAGE_ERROR'
      );

      // Malicious prototype key inside JSON file
      const protoPayload = '{"version":1,"boxes":{"__proto__":{"name":"__proto__","columns":[{"name":"id","type":"INT"}],"rows":[]}}}';
      fs.writeFileSync(dbPath, protoPayload, 'utf8');
      assert.throws(
        () => new ReiSqlEngine(dir),
        (err: unknown) => err instanceof ReiSqlError && (err.code === 'VALIDATION_ERROR' || err.code === 'STORAGE_ERROR')
      );

      // Valid legacy v1 snapshot migration
      const legacyV1 = {
        version: 1,
        boxes: {
          cats: {
            name: 'cats',
            columns: [{ name: 'id', type: 'INT' }, { name: 'name', type: 'TEXT' }],
            rows: [{ id: 1, name: 'Yuki' }],
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z'
          }
        }
      };
      fs.writeFileSync(dbPath, JSON.stringify(legacyV1, null, 2), 'utf8');

      const migratedEngine = new ReiSqlEngine(dir);
      const peek = migratedEngine.executeSource('PEEK * FROM cats~')[0];
      assert.deepEqual(peek.table?.rows, [[1, 'Yuki']]);
      assert.ok(migratedEngine.getAuditLog().some((e) => e.eventType === 'STORAGE_MIGRATE'));

      // Writing after migration upgrades file on disk to v2 envelope
      migratedEngine.executeSource('PUT_IN cats VALUES (2, "Mochi")~');
      const upgraded = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
      assert.equal(upgraded.version, 2);
      assert.equal(upgraded.format, 'reisql-snapshot');
      assert.match(upgraded.checksum, /^[0-9a-f]{64}$/);
    });
  });

  it('sanitizes error messages and records structured audit logs without leaking cell secrets', () => {
    const leakedPathErr = new Error('EACCES: permission denied, open C:\\Users\\rett\\secret\\reisql.json');
    const formatted = formatReiSqlError(leakedPathErr);
    assert.ok(!formatted.includes('C:\\Users'), 'Unexpected internal error must not leak host paths');
    assert.ok(!formatted.includes('permission denied'), 'Unexpected internal error must not leak OS details');

    withTempDir((dir) => {
      const dbFile = path.join(dir, 'reisql.json');
      fs.writeFileSync(dbFile, '{not valid json', 'utf8');
      let caughtMsg = '';
      try {
        new ReiSqlEngine(dir);
      } catch (err) {
        caughtMsg = formatReiSqlError(err);
      }
      assert.ok(caughtMsg.includes('STORAGE_ERROR'));
      assert.ok(!caughtMsg.includes(dir), 'Storage error must not leak full directory path');
    });

    withTempDir((dir) => {
      const dataDir = path.join(dir, 'db');
      const auditPath = path.join(dir, 'audit.jsonl');
      const engine = new ReiSqlEngine(dataDir, { auditLogPath: auditPath });

      engine.executeSource('SUMMON_BOX vault (id INT, token TEXT)~');
      engine.executeSource('PUT_IN vault VALUES (1, "SUPER_SECRET_VALUE_DO_NOT_LOG")~');
      assert.throws(() => engine.executeSource('PEEK * FROM nonexistent~'));

      const events = engine.getAuditLog();
      assert.ok(events.some((e) => e.eventType === 'SCHEMA_CREATE' && e.target === 'vault'));
      assert.ok(events.some((e) => e.eventType === 'DATA_INSERT' && e.affectedCount === 1));
      assert.ok(events.some((e) => e.eventType === 'INPUT_REJECTED' && e.outcome === 'DENIED'));

      const rawAudit = fs.readFileSync(auditPath, 'utf8');
      assert.ok(!rawAudit.includes('SUPER_SECRET_VALUE_DO_NOT_LOG'), 'Audit log must not persist cell data');
      const lines = rawAudit.trim().split('\n').map((l) => JSON.parse(l));
      assert.ok(lines.length >= 4);
    });
  });

  it('validates CLI path inputs and supports --audit-log flag', () => {
    withTempDir((dir) => {
      const dataDir = path.join(dir, 'db');
      const auditPath = path.join(dir, 'cli-audit.jsonl');

      const out = execFileSync(
        process.execPath,
        [CLI_ENTRY, '--data', dataDir, '--audit-log', auditPath, '--exec', 'SUMMON_BOX t (id INT)~'],
        { encoding: 'utf8' }
      );
      assert.match(out, /Box 't' summoned/i);
      assert.ok(fs.existsSync(auditPath));
      const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\n');
      assert.ok(lines.length >= 2);
    });
  });
});

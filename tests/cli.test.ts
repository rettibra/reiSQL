import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = path.resolve(__dirname, '..', 'src', 'cli.js');

describe('reiSQL CLI & REPL', () => {
  it('executes a .reisql script file and persists to --data directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reisql-cli-'));
    const scriptFile = path.join(dir, 'test.reisql');
    const dataDir = path.join(dir, 'db');

    try {
      fs.writeFileSync(
        scriptFile,
        `
        PLEASE SUMMON_BOX bento (id INT, item TEXT, tasty BOOL)~
        PUT_IN bento VALUES (1, "Onigiri", YES)~
        PEEK * FROM bento~
        `,
        'utf8'
      );

      const stdout = execFileSync(process.execPath, [CLI_ENTRY, scriptFile, '--data', dataDir], {
        encoding: 'utf8'
      });

      assert.match(stdout, /Box 'bento' summoned/i);
      assert.match(stdout, /Onigiri/);
      assert.match(stdout, /YES/);
      assert.ok(fs.existsSync(path.join(dataDir, 'reisql.json')));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports piped REPL commands (.help, .boxes, queries, nighty_night)', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reisql-repl-'));
    try {
      const input = [
        '.help',
        'SUMMON_BOX plushie (id INT, name TEXT)~',
        'PUT_IN plushie VALUES (1, "Cinnamoroll")~',
        '.boxes',
        'PEEK * FROM plushie~',
        'nighty_night'
      ].join('\n');

      const res = spawnSync(process.execPath, [CLI_ENTRY, '--data', dataDir], {
        input,
        encoding: 'utf8'
      });

      assert.equal(res.status, 0);
      assert.match(res.stdout, /reiSQL Cute Command Reference/);
      assert.match(res.stdout, /plushie/);
      assert.match(res.stdout, /Cinnamoroll/);
      assert.match(res.stdout, /Nighty-night!/);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

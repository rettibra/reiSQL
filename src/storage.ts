import fs from 'node:fs';
import path from 'node:path';
import { ReiSqlError } from './errors.js';
import type { DatabaseSnapshot } from './types.js';

const CURRENT_VERSION = 1;

export class FileStorage {
  readonly dataDir: string;
  readonly dbPath: string;

  constructor(dataDir: string) {
    this.dataDir = path.resolve(dataDir);
    this.dbPath = path.join(this.dataDir, 'reisql.json');
  }

  load(): DatabaseSnapshot {
    if (!fs.existsSync(this.dbPath)) {
      return { version: CURRENT_VERSION, boxes: {} };
    }
    try {
      const raw = fs.readFileSync(this.dbPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DatabaseSnapshot>;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.boxes !== 'object' || parsed.boxes === null) {
        throw new Error('Invalid snapshot structure');
      }
      return {
        version: typeof parsed.version === 'number' ? parsed.version : CURRENT_VERSION,
        boxes: parsed.boxes
      };
    } catch (err: any) {
      throw new ReiSqlError(
        'STORAGE_ERROR',
        `Failed to load database file '${this.dbPath}': ${err?.message || String(err)}`
      );
    }
  }

  save(snapshot: DatabaseSnapshot): void {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const payload = JSON.stringify(snapshot, null, 2) + '\n';
    const tmpName = `.reisql.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    const tmpPath = path.join(this.dataDir, tmpName);

    let fd: number | null = null;
    try {
      fd = fs.openSync(tmpPath, 'w', 0o600);
      fs.writeSync(fd, payload, 0, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, this.dbPath);
    } catch (err: any) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close error on failure path
        }
      }
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore temp cleanup error
        }
      }
      throw new ReiSqlError(
        'STORAGE_ERROR',
        `Failed to save database file '${this.dbPath}': ${err?.message || String(err)}`
      );
    }
  }
}

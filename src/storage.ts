import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ReiSqlError } from './errors.js';
import { DEFAULT_SECURITY_LIMITS } from './limits.js';
import { validateDirectoryPath, validateIdentifier, validateRegularFilePath } from './security.js';
import type { BoxSchema, CellValue, ColumnDef, ColumnType, DatabaseSnapshot, RowRecord } from './types.js';

const LEGACY_VERSION = 1;
const CURRENT_VERSION = 2;
const SNAPSHOT_FORMAT = 'reisql-snapshot';
const CHECKSUM_ALGORITHM = 'sha256';
const VALID_COLUMN_TYPES = new Set<ColumnType>(['INT', 'NUM', 'TEXT', 'BOOL']);

export interface StorageLoadResult {
  snapshot: DatabaseSnapshot;
  migratedFromLegacy: boolean;
}

export interface FileStorageOptions {
  maxSnapshotBytes?: number;
  maxIdentifierLength?: number;
  maxColumnsPerBox?: number;
  maxRowsPerBox?: number;
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalizeValue(obj[key]);
    }
    return sorted;
  }
  return value;
}

export function computeSnapshotChecksum(boxes: Record<string, BoxSchema>): string {
  const canonical = JSON.stringify(canonicalizeValue(boxes));
  return crypto.createHash(CHECKSUM_ALGORITHM).update(canonical, 'utf8').digest('hex');
}

function validateLoadedBoxes(
  rawBoxes: unknown,
  maxIdentifierLength: number,
  maxColumnsPerBox: number,
  maxRowsPerBox: number
): Record<string, BoxSchema> {
  if (!rawBoxes || typeof rawBoxes !== 'object' || Array.isArray(rawBoxes)) {
    throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: boxes must be an object');
  }

  const safeBoxes: Record<string, BoxSchema> = Object.create(null) as Record<string, BoxSchema>;

  for (const [key, rawBox] of Object.entries(rawBoxes as Record<string, unknown>)) {
    validateIdentifier(key, 'stored box key', maxIdentifierLength);
    if (!rawBox || typeof rawBox !== 'object' || Array.isArray(rawBox)) {
      throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: corrupted box entry');
    }

    const candidate = rawBox as Partial<BoxSchema>;
    const boxName = validateIdentifier(
      typeof candidate.name === 'string' ? candidate.name : '',
      'stored box name',
      maxIdentifierLength
    );
    if (boxName.toLowerCase() !== key.toLowerCase()) {
      throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: box key mismatch');
    }

    if (!Array.isArray(candidate.columns) || candidate.columns.length === 0 || candidate.columns.length > maxColumnsPerBox) {
      throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: invalid column definitions');
    }

    const columns: ColumnDef[] = [];
    const seenCols = new Set<string>();
    for (const rawCol of candidate.columns) {
      if (!rawCol || typeof rawCol !== 'object' || Array.isArray(rawCol)) {
        throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: corrupted column entry');
      }
      const colObj = rawCol as Partial<ColumnDef>;
      const colName = validateIdentifier(
        typeof colObj.name === 'string' ? colObj.name : '',
        'stored column name',
        maxIdentifierLength
      );
      if (typeof colObj.type !== 'string' || !VALID_COLUMN_TYPES.has(colObj.type as ColumnType)) {
        throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: unsupported column type');
      }
      const lowerCol = colName.toLowerCase();
      if (seenCols.has(lowerCol)) {
        throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: duplicate column name');
      }
      seenCols.add(lowerCol);
      columns.push({ name: colName, type: colObj.type as ColumnType });
    }

    if (!Array.isArray(candidate.rows) || candidate.rows.length > maxRowsPerBox) {
      throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: invalid rows collection');
    }

    const rows: RowRecord[] = [];
    for (const rawRow of candidate.rows) {
      if (!rawRow || typeof rawRow !== 'object' || Array.isArray(rawRow)) {
        throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: corrupted row entry');
      }
      const rowObj = rawRow as Record<string, unknown>;
      for (const rowKey of Object.keys(rowObj)) {
        validateIdentifier(rowKey, 'stored row key', maxIdentifierLength);
      }

      const cleanRow: RowRecord = Object.create(null) as RowRecord;
      for (const col of columns) {
        if (!Object.prototype.hasOwnProperty.call(rowObj, col.name)) {
          throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: missing row cell');
        }
        const val = rowObj[col.name] as CellValue;
        if (!isValidCellForType(col.type, val)) {
          throw new ReiSqlError('STORAGE_ERROR', 'Invalid snapshot structure: cell type mismatch');
        }
        cleanRow[col.name] = val;
      }
      rows.push(cleanRow);
    }

    safeBoxes[key.toLowerCase()] = {
      name: boxName,
      columns,
      rows,
      createdAt: typeof candidate.createdAt === 'string' ? candidate.createdAt : new Date(0).toISOString(),
      updatedAt: typeof candidate.updatedAt === 'string' ? candidate.updatedAt : new Date(0).toISOString()
    };
  }

  return safeBoxes;
}

function isValidCellForType(type: ColumnType, value: unknown): value is CellValue {
  switch (type) {
    case 'INT':
      return typeof value === 'number' && Number.isInteger(value);
    case 'NUM':
      return typeof value === 'number' && Number.isFinite(value);
    case 'TEXT':
      return typeof value === 'string';
    case 'BOOL':
      return typeof value === 'boolean';
  }
}

export class FileStorage {
  readonly dataDir: string;
  readonly dbPath: string;
  private readonly maxSnapshotBytes: number;
  private readonly maxIdentifierLength: number;
  private readonly maxColumnsPerBox: number;
  private readonly maxRowsPerBox: number;

  constructor(dataDir: string, options?: FileStorageOptions) {
    this.dataDir = validateDirectoryPath(dataDir, 'data directory');
    this.dbPath = validateRegularFilePath(
      path.join(this.dataDir, 'reisql.json'),
      this.dataDir,
      'database file'
    );
    this.maxSnapshotBytes = options?.maxSnapshotBytes ?? DEFAULT_SECURITY_LIMITS.maxSnapshotBytes;
    this.maxIdentifierLength = options?.maxIdentifierLength ?? DEFAULT_SECURITY_LIMITS.maxIdentifierLength;
    this.maxColumnsPerBox = options?.maxColumnsPerBox ?? DEFAULT_SECURITY_LIMITS.maxColumnsPerBox;
    this.maxRowsPerBox = options?.maxRowsPerBox ?? DEFAULT_SECURITY_LIMITS.maxRowsPerBox;
  }

  load(): DatabaseSnapshot {
    return this.loadDetailed().snapshot;
  }

  loadDetailed(): StorageLoadResult {
    validateDirectoryPath(this.dataDir, 'data directory');
    validateRegularFilePath(this.dbPath, this.dataDir, 'database file');

    if (!fs.existsSync(this.dbPath)) {
      return {
        snapshot: {
          version: CURRENT_VERSION,
          boxes: Object.create(null) as Record<string, BoxSchema>
        },
        migratedFromLegacy: false
      };
    }

    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(this.dbPath);
    } catch {
      throw new ReiSqlError('STORAGE_ERROR', 'Failed to inspect database storage file');
    }
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new ReiSqlError('STORAGE_ERROR', 'Database storage path is not a regular file');
    }
    if (stat.size > this.maxSnapshotBytes) {
      throw new ReiSqlError(
        'LIMIT_ERROR',
        `Database storage file exceeds maximum allowed size of ${this.maxSnapshotBytes} bytes`
      );
    }

    let parsed: Record<string, unknown>;
    try {
      const raw = fs.readFileSync(this.dbPath, 'utf8');
      const decoded = JSON.parse(raw) as unknown;
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        throw new Error('Root must be an object');
      }
      parsed = decoded as Record<string, unknown>;
    } catch (err) {
      if (err instanceof ReiSqlError) throw err;
      throw new ReiSqlError('STORAGE_ERROR', 'Failed to parse database snapshot file');
    }

    const isEnvelopeCandidate =
      parsed.format !== undefined ||
      parsed.version === CURRENT_VERSION ||
      parsed.checksum !== undefined ||
      parsed.algorithm !== undefined;

    let migratedFromLegacy = false;

    if (isEnvelopeCandidate) {
      if (
        parsed.format !== SNAPSHOT_FORMAT ||
        parsed.version !== CURRENT_VERSION ||
        parsed.algorithm !== CHECKSUM_ALGORITHM ||
        typeof parsed.checksum !== 'string' ||
        !/^[0-9a-f]{64}$/.test(parsed.checksum)
      ) {
        throw new ReiSqlError('STORAGE_ERROR', 'Database snapshot integrity envelope is invalid');
      }

      const boxes = validateLoadedBoxes(
        parsed.boxes,
        this.maxIdentifierLength,
        this.maxColumnsPerBox,
        this.maxRowsPerBox
      );
      const expectedChecksum = computeSnapshotChecksum(boxes);
      const actualBuf = Buffer.from(parsed.checksum, 'hex');
      const expectedBuf = Buffer.from(expectedChecksum, 'hex');
      if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        throw new ReiSqlError(
          'STORAGE_ERROR',
          'Database snapshot integrity check failed (checksum mismatch or tampering detected)'
        );
      }

      return {
        snapshot: { version: CURRENT_VERSION, boxes },
        migratedFromLegacy: false
      };
    }

    if (parsed.version === LEGACY_VERSION) {
      const boxes = validateLoadedBoxes(
        parsed.boxes,
        this.maxIdentifierLength,
        this.maxColumnsPerBox,
        this.maxRowsPerBox
      );
      migratedFromLegacy = true;
      return {
        snapshot: { version: CURRENT_VERSION, boxes },
        migratedFromLegacy
      };
    }

    throw new ReiSqlError('STORAGE_ERROR', 'Unsupported or corrupted database snapshot version');
  }

  save(snapshot: DatabaseSnapshot): void {
    validateDirectoryPath(this.dataDir, 'data directory');
    validateRegularFilePath(this.dbPath, this.dataDir, 'database file');
    fs.mkdirSync(this.dataDir, { recursive: true, mode: 0o700 });

    const checksum = computeSnapshotChecksum(snapshot.boxes);
    const envelope = {
      format: SNAPSHOT_FORMAT,
      version: CURRENT_VERSION,
      algorithm: CHECKSUM_ALGORITHM,
      checksum,
      updatedAt: new Date().toISOString(),
      boxes: snapshot.boxes
    };
    const payload = JSON.stringify(envelope, null, 2) + '\n';
    const tmpName = `.reisql.${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    const tmpPath = path.join(this.dataDir, tmpName);

    let fd: number | null = null;
    try {
      fd = fs.openSync(tmpPath, 'wx', 0o600);
      fs.writeSync(fd, payload, 0, 'utf8');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, this.dbPath);
    } catch {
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
      throw new ReiSqlError('STORAGE_ERROR', 'Failed to persist database snapshot atomically');
    }
  }
}

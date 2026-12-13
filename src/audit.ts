import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateDirectoryPath, validateRegularFilePath } from './security.js';

export type AuditEventType =
  | 'ENGINE_INIT'
  | 'STORAGE_LOAD'
  | 'STORAGE_MIGRATE'
  | 'STORAGE_INTEGRITY_FAILURE'
  | 'SCHEMA_CREATE'
  | 'SCHEMA_DROP'
  | 'DATA_INSERT'
  | 'DATA_UPDATE'
  | 'DATA_DELETE'
  | 'QUERY_READ'
  | 'INPUT_REJECTED'
  | 'LIMIT_EXCEEDED';

export type AuditOutcome = 'SUCCESS' | 'DENIED' | 'ERROR';

export interface AuditEvent {
  id: string;
  timestamp: string;
  eventType: AuditEventType;
  outcome: AuditOutcome;
  target?: string;
  affectedCount?: number;
  detail?: string;
}

export interface AuditLoggerOptions {
  /** Optional path to append structured JSONL audit records. */
  logFilePath?: string;
  /** Maximum number of events retained in the in-memory ring buffer. */
  maxInMemoryEvents?: number;
}

const DEFAULT_MAX_MEMORY_EVENTS = 500;

export class AuditLogger {
  private readonly events: AuditEvent[] = [];
  private readonly maxEvents: number;
  private readonly logFilePath?: string;
  private sinkWriteFailures = 0;

  constructor(options?: AuditLoggerOptions) {
    this.maxEvents = options?.maxInMemoryEvents ?? DEFAULT_MAX_MEMORY_EVENTS;
    if (options?.logFilePath) {
      const resolved = validateRegularFilePath(options.logFilePath, undefined, 'audit log path');
      validateDirectoryPath(path.dirname(resolved), 'audit log directory');
      this.logFilePath = resolved;
    }
  }

  record(entry: Omit<AuditEvent, 'id' | 'timestamp'>): AuditEvent {
    const event: AuditEvent = {
      id: `evt_${crypto.randomBytes(8).toString('hex')}`,
      timestamp: new Date().toISOString(),
      eventType: entry.eventType,
      outcome: entry.outcome,
      ...(entry.target !== undefined ? { target: entry.target } : {}),
      ...(entry.affectedCount !== undefined ? { affectedCount: entry.affectedCount } : {}),
      ...(entry.detail !== undefined ? { detail: sanitizeAuditDetail(entry.detail) } : {})
    };

    if (this.events.length >= this.maxEvents) {
      this.events.shift();
    }
    this.events.push(event);

    if (this.logFilePath) {
      try {
        fs.mkdirSync(path.dirname(this.logFilePath), { recursive: true, mode: 0o700 });
        const fd = fs.openSync(this.logFilePath, 'a', 0o600);
        try {
          fs.writeSync(fd, JSON.stringify(event) + '\n', undefined, 'utf8');
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        // Logging sink errors must not disable engine security controls or leak paths.
        this.sinkWriteFailures++;
      }
    }

    return event;
  }

  getEvents(): readonly AuditEvent[] {
    return [...this.events];
  }

  getSinkWriteFailures(): number {
    return this.sinkWriteFailures;
  }
}

function sanitizeAuditDetail(detail: string): string {
  return detail.replace(/[\r\n\t\0]/g, ' ').slice(0, 200);
}

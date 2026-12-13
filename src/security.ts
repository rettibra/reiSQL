import fs from 'node:fs';
import path from 'node:path';
import { ReiSqlError } from './errors.js';

const IDENTIFIER_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Reserved JavaScript object property names blocked from use as box or column
 * identifiers to prevent prototype pollution across in-memory maps and JSON snapshots.
 */
const RESERVED_PROTOTYPE_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
  'tostring',
  'valueof',
  'tolocalestring',
  'hasownproperty',
  'isprototypeof',
  'propertyisenumerable',
  '__definegetter__',
  '__definesetter__',
  '__lookupgetter__',
  '__lookupsetter__'
]);

export function validateIdentifier(name: string, label = 'identifier', maxLength = 64): string {
  if (typeof name !== 'string' || name.length === 0) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: identifier cannot be empty`);
  }
  if (name.includes('\0')) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: null bytes are not permitted`);
  }
  if (name.length > maxLength) {
    throw new ReiSqlError(
      'LIMIT_ERROR',
      `Invalid ${label}: exceeds maximum length of ${maxLength} characters`
    );
  }
  if (!IDENTIFIER_REGEX.test(name)) {
    throw new ReiSqlError(
      'VALIDATION_ERROR',
      `Invalid ${label}: must start with ASCII letter or '_' and contain only ASCII letters, digits, or '_'`
    );
  }
  if (RESERVED_PROTOTYPE_KEYS.has(name.toLowerCase())) {
    throw new ReiSqlError(
      'VALIDATION_ERROR',
      `Invalid ${label}: '${name}' is a reserved system identifier`
    );
  }
  return name;
}

export function assertNoNullBytes(value: string, context = 'input'): void {
  if (value.includes('\0')) {
    throw new ReiSqlError('VALIDATION_ERROR', `Null byte detected in ${context}`);
  }
}

export function validateDirectoryPath(rawPath: string, label = 'data directory'): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: path cannot be empty`);
  }
  assertNoNullBytes(rawPath, label);
  if (/[\r\n]/.test(rawPath)) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: control characters are not permitted`);
  }

  const resolved = path.resolve(rawPath);
  if (fs.existsSync(resolved)) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(resolved);
    } catch {
      throw new ReiSqlError('STORAGE_ERROR', `Unable to inspect ${label}`);
    }
    if (stat.isSymbolicLink()) {
      throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: symbolic links are not permitted`);
    }
    if (!stat.isDirectory()) {
      throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: target path is not a directory`);
    }
  }
  return resolved;
}

export function validateRegularFilePath(
  rawPath: string,
  expectedParentDir?: string,
  label = 'file path'
): string {
  if (typeof rawPath !== 'string' || rawPath.trim().length === 0) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: path cannot be empty`);
  }
  assertNoNullBytes(rawPath, label);
  if (/[\r\n]/.test(rawPath)) {
    throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: control characters are not permitted`);
  }

  const resolved = path.resolve(rawPath);
  if (expectedParentDir) {
    const normalizedParent = path.resolve(expectedParentDir);
    const rel = path.relative(normalizedParent, resolved);
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: path escapes allowed directory`);
    }
  }

  if (fs.existsSync(resolved)) {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(resolved);
    } catch {
      throw new ReiSqlError('STORAGE_ERROR', `Unable to inspect ${label}`);
    }
    if (stat.isSymbolicLink()) {
      throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: symbolic links are not permitted`);
    }
    if (!stat.isFile()) {
      throw new ReiSqlError('VALIDATION_ERROR', `Invalid ${label}: target is not a regular file`);
    }
  }
  return resolved;
}

/**
 * Collapses consecutive '%' wildcards and validates LIKE pattern bounds
 * to guarantee polynomial/linear matching without RegExp backtracking (ReDoS).
 */
export function normalizeLikePattern(
  pattern: string,
  maxLength = 128,
  maxWildcards = 8
): string[] {
  if (pattern.length > maxLength) {
    throw new ReiSqlError(
      'LIMIT_ERROR',
      `LIKE pattern exceeds maximum length of ${maxLength} characters`
    );
  }
  const chars = Array.from(pattern.toLowerCase());
  const normalized: string[] = [];
  let wildcardCount = 0;

  for (const ch of chars) {
    if (ch === '%') {
      if (normalized[normalized.length - 1] !== '%') {
        normalized.push('%');
        wildcardCount++;
      }
    } else {
      normalized.push(ch);
    }
  }

  if (wildcardCount > maxWildcards) {
    throw new ReiSqlError(
      'LIMIT_ERROR',
      `LIKE pattern exceeds maximum of ${maxWildcards} '%' wildcards`
    );
  }

  return normalized;
}

/**
 * Case-insensitive SQL LIKE matcher using a bounded two-pointer scan.
 * Immune to catastrophic RegExp backtracking.
 */
export function matchLikePattern(
  text: string,
  pattern: string,
  maxLength = 128,
  maxWildcards = 8
): boolean {
  const p = normalizeLikePattern(pattern, maxLength, maxWildcards);
  const t = Array.from(text.toLowerCase());

  let ti = 0;
  let pi = 0;
  let starIdx = -1;
  let matchIdx = 0;

  while (ti < t.length) {
    if (pi < p.length && (p[pi] === '_' || p[pi] === t[ti])) {
      pi++;
      ti++;
    } else if (pi < p.length && p[pi] === '%') {
      starIdx = pi;
      matchIdx = ti;
      pi++;
    } else if (starIdx !== -1) {
      pi = starIdx + 1;
      matchIdx++;
      ti = matchIdx;
    } else {
      return false;
    }
  }

  while (pi < p.length && p[pi] === '%') {
    pi++;
  }

  return pi === p.length;
}

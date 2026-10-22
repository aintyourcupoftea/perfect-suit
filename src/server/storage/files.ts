import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const STORED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|txt)$/;

export type StoredExt = 'pdf' | 'docx' | 'txt';

export const sha256 = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/**
 * Application-managed files are always named by the app (uuid + known
 * extension). User-supplied names are never used on disk, which rules out
 * path traversal and odd characters in one place.
 */
export function newStoredName(ext: StoredExt): string {
  return `${randomUUID()}.${ext}`;
}

export function storedPath(dir: string, storedName: string): string {
  if (!STORED_NAME.test(storedName)) throw new Error('Refusing to resolve an unexpected file name');
  return join(dir, storedName);
}

/** Write atomically (temp file + rename) with owner-only permissions. */
export function writeStoredFile(dir: string, storedName: string, data: Buffer | string): void {
  const target = storedPath(dir, storedName);
  const temp = `${target}.${process.pid}.partial`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, target);
}

export function readStoredFile(dir: string, storedName: string): Buffer {
  return readFileSync(storedPath(dir, storedName));
}

export function removeStoredFile(dir: string, storedName: string): void {
  const path = storedPath(dir, storedName);
  if (existsSync(path)) rmSync(path, { force: true });
}

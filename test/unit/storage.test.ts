import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Database } from '../../src/server/storage/db.ts';

const version = (db: Database): number => (db.get<{ user_version: number }>('PRAGMA user_version') as { user_version: number }).user_version;

describe('database migrations', () => {
  it('brings a new database to the same version as every existing one', () => {
    const db = new Database(':memory:');
    expect(version(db)).toBe(3);
    db.close();
  });

  it('opens a data folder from the unmerged experiment that used v2, and can still write to it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'perfect-suit-db-'));
    const path = join(dir, 'test.db');
    try {
      const first = new Database(path);
      first.raw.exec('ALTER TABLE fittings ADD COLUMN found_on TEXT');
      first.close();
      const db = new Database(path);
      expect(version(db)).toBe(3);
      // The migration after it still ran: suits can be saved to folders.
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'suit_folders'")?.n).toBe(1);
      db.run(
        `INSERT INTO fittings (id, status, source, job_text, job_text_sha256, answers, created_at, updated_at) VALUES ('f1', 'ready', 'text', 'x', 'y', '[]', 'now', 'now')`,
      );
      expect(db.get<{ found_on: string | null }>('SELECT found_on FROM fittings WHERE id = ?', 'f1')?.found_on).toBeNull();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

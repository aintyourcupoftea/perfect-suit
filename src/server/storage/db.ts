import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { chmodSync, existsSync } from 'node:fs';

export type Row = Record<string, SQLInputValue>;

const MIGRATIONS: string[] = [
  /* v1 */ `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE resume_files (
    id TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    stored_name TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE profile_versions (
    id TEXT PRIMARY KEY,
    version_no INTEGER NOT NULL UNIQUE,
    resume_file_id TEXT REFERENCES resume_files(id) ON DELETE SET NULL,
    source_kind TEXT NOT NULL,
    source_name TEXT NOT NULL,
    source_text TEXT NOT NULL,
    text_sha256 TEXT NOT NULL,
    parse_meta TEXT NOT NULL,
    status TEXT NOT NULL,
    analysis_error TEXT,
    created_at TEXT NOT NULL,
    analyzed_at TEXT
  );
  CREATE INDEX idx_profile_versions_text ON profile_versions(text_sha256);

  CREATE TABLE profile_revisions (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL REFERENCES profile_versions(id) ON DELETE CASCADE,
    revision_no INTEGER NOT NULL,
    kind TEXT NOT NULL,
    facts TEXT NOT NULL,
    insights TEXT,
    confirmations TEXT NOT NULL,
    verification TEXT NOT NULL,
    computed TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (version_id, revision_no)
  );

  CREATE TABLE fittings (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    source TEXT NOT NULL,
    job_url TEXT,
    retrieval TEXT,
    job_text TEXT NOT NULL,
    job_text_sha256 TEXT NOT NULL,
    job TEXT,
    requirements TEXT,
    match TEXT,
    answers TEXT NOT NULL DEFAULT '[]',
    gap TEXT,
    profile_revision_id TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE applications (
    id TEXT PRIMARY KEY,
    fitting_id TEXT REFERENCES fittings(id) ON DELETE SET NULL,
    company TEXT,
    title TEXT,
    job_url TEXT,
    job_snapshot TEXT NOT NULL,
    profile_version_id TEXT,
    profile_version_no INTEGER,
    profile_revision_id TEXT,
    profile_revision_no INTEGER,
    profile_snapshot TEXT NOT NULL,
    gap TEXT NOT NULL,
    recommendations TEXT NOT NULL,
    validation TEXT NOT NULL,
    generation_meta TEXT NOT NULL,
    template TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_applications_created ON applications(created_at);

  CREATE TABLE documents (
    id TEXT PRIMARY KEY,
    application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    revision_no INTEGER NOT NULL,
    origin TEXT NOT NULL,
    content TEXT NOT NULL,
    provenance TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (application_id, kind, revision_no)
  );

  CREATE TABLE document_files (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    format TEXT NOT NULL,
    template TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE operations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    subject_id TEXT,
    status TEXT NOT NULL,
    stage TEXT,
    stages TEXT NOT NULL,
    result TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    finished_at TEXT
  );
  CREATE INDEX idx_operations_status ON operations(status);

  CREATE TABLE ai_calls (
    id TEXT PRIMARY KEY,
    operation_id TEXT,
    task TEXT NOT NULL,
    provider TEXT NOT NULL,
    model TEXT,
    status TEXT NOT NULL,
    error_code TEXT,
    duration_ms INTEGER,
    input_chars INTEGER,
    output_tokens INTEGER,
    cost_estimate_usd REAL,
    created_at TEXT NOT NULL
  );
  `,
  // Empty on purpose. An experiment that was never merged used this number on some data folders,
  // adding a nullable column nothing here reads. Reserving it means the next real migration runs everywhere.
  /* v2 */ `-- reserved`,
  /*
   * v3: where each suit was saved on disk. The folder is relative to the suit
   * folder chosen in Settings; the files are the ones Perfect Suit wrote there,
   * so saving again replaces exactly those and nothing the person put beside them.
   */ `
  CREATE TABLE suit_folders (
    application_id TEXT PRIMARY KEY REFERENCES applications(id) ON DELETE CASCADE,
    folder TEXT NOT NULL,
    files TEXT NOT NULL,
    saved_at TEXT NOT NULL
  );
  CREATE INDEX idx_suit_folders_folder ON suit_folders(folder);
  `,
];

export class Database {
  readonly raw: DatabaseSync;

  constructor(path: string) {
    const isNew = path !== ':memory:' && !existsSync(path);
    this.raw = new DatabaseSync(path);
    if (isNew) chmodSync(path, 0o600);
    this.raw.exec('PRAGMA journal_mode = WAL');
    this.raw.exec('PRAGMA foreign_keys = ON');
    // Overwrite deleted content so removed applications do not linger in free pages.
    this.raw.exec('PRAGMA secure_delete = ON');
    this.raw.exec('PRAGMA busy_timeout = 5000');
    this.migrate();
  }

  private migrate(): void {
    const current = Number((this.raw.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    for (let v = current; v < MIGRATIONS.length; v++) {
      this.transaction(() => {
        this.raw.exec(MIGRATIONS[v]!);
        this.raw.exec(`PRAGMA user_version = ${v + 1}`);
      });
    }
  }

  get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  all<T>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number } {
    const r = this.raw.prepare(sql).run(...params);
    return { changes: Number(r.changes) };
  }

  /** Run fn inside a transaction; nested calls join the outer transaction. */
  transaction<T>(fn: () => T): T {
    if (this.raw.isTransaction) return fn();
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (err) {
      this.raw.exec('ROLLBACK');
      throw err;
    }
  }

  /** Fold the WAL back into the main file so deleted rows leave no copy behind. */
  checkpoint(): void {
    this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  close(): void {
    try {
      this.checkpoint();
    } catch {
      /* closing anyway */
    }
    this.raw.close();
  }
}

export const toJson = (value: unknown): string => JSON.stringify(value);

export function fromJson<T>(value: unknown): T {
  if (typeof value !== 'string') throw new Error('Expected JSON text column');
  return JSON.parse(value) as T;
}

export function fromJsonOrNull<T>(value: unknown): T | null {
  return value === null || value === undefined ? null : fromJson<T>(value);
}

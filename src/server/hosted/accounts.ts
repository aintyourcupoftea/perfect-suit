import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/*
 * Accounts for the hosted server, in a database of their own (auth.db),
 * apart from every person's data. It holds only what signing in needs:
 * email, password hash, sessions, invite codes, and a count of each
 * person's AI requests per day.
 *
 * Session tokens and invite codes are stored only as keyed hashes
 * (HMAC-SHA256 with the server secret), so a copy of this file can't be
 * used to sign in as anyone.
 */

export interface Account {
  id: string;
  email: string;
  createdAt: string;
  disabled: boolean;
}

export interface SessionInfo {
  account: Account;
  expiresAt: string;
}

const ABSOLUTE_SESSION_MS = 30 * 24 * 3600_000;
/** A session's expiry moves forward at most this often, so every request isn't a write. */
const TOUCH_EVERY_MS = 3600_000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    password_changed_at TEXT NOT NULL,
    disabled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL,
    touched_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE TABLE IF NOT EXISTS invites (
    code_hash TEXT PRIMARY KEY,
    note TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    used_at TEXT
  );
  CREATE TABLE IF NOT EXISTS ai_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    calls INTEGER NOT NULL,
    PRIMARY KEY (user_id, day)
  );
`;

type Row = Record<string, SQLInputValue>;

export const normalizeEmail = (email: string): string => email.trim().toLowerCase();

const utcDay = (at = new Date()): string => at.toISOString().slice(0, 10);

export class AccountStore {
  private readonly db: DatabaseSync;
  private readonly secret: Buffer;
  private readonly sessionMs: number;

  constructor(file: string, secret: Buffer, opts: { sessionDays: number }) {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const fresh = !existsSync(file);
    this.db = new DatabaseSync(file);
    if (fresh) chmodSync(file, 0o600);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    this.secret = secret;
    this.sessionMs = opts.sessionDays * 24 * 3600_000;
  }

  private hash(kind: 'session' | 'invite', value: string): string {
    return createHmac('sha256', this.secret).update(`${kind}:${value}`).digest('base64url');
  }

  private get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }

  private run(sql: string, ...params: SQLInputValue[]): { changes: number | bigint } {
    return this.db.prepare(sql).run(...params);
  }

  // ---- accounts --------------------------------------------------------

  count(): number {
    return this.get<{ n: number }>('SELECT COUNT(*) AS n FROM users')?.n ?? 0;
  }

  create(email: string, passwordHash: string): Account {
    const now = new Date().toISOString();
    const account: Account = { id: randomUUID(), email: normalizeEmail(email), createdAt: now, disabled: false };
    this.run('INSERT INTO users (id, email, password_hash, created_at, password_changed_at) VALUES (?, ?, ?, ?, ?)', account.id, account.email, passwordHash, now, now);
    return account;
  }

  byEmail(email: string): (Account & { passwordHash: string }) | null {
    const row = this.get<Row>('SELECT * FROM users WHERE email = ?', normalizeEmail(email));
    return row ? { ...toAccount(row), passwordHash: String(row.password_hash) } : null;
  }

  byId(id: string): (Account & { passwordHash: string }) | null {
    const row = this.get<Row>('SELECT * FROM users WHERE id = ?', id);
    return row ? { ...toAccount(row), passwordHash: String(row.password_hash) } : null;
  }

  list(): Account[] {
    return (this.db.prepare('SELECT * FROM users ORDER BY created_at').all() as Row[]).map(toAccount);
  }

  /** A new password signs every device out. */
  setPassword(id: string, passwordHash: string): void {
    this.run('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?', passwordHash, new Date().toISOString(), id);
    this.run('DELETE FROM sessions WHERE user_id = ?', id);
  }

  setDisabled(id: string, disabled: boolean): void {
    this.run('UPDATE users SET disabled = ? WHERE id = ?', disabled ? 1 : 0, id);
    if (disabled) this.run('DELETE FROM sessions WHERE user_id = ?', id);
  }

  delete(id: string): void {
    this.run('DELETE FROM users WHERE id = ?', id);
  }

  // ---- sessions --------------------------------------------------------

  /** A new random token: returned once to be set as a cookie, kept only as a hash. */
  startSession(userId: string): { token: string; expiresAt: string } {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = new Date(now + this.sessionMs).toISOString();
    this.run('INSERT INTO sessions (token_hash, user_id, created_at, touched_at, expires_at) VALUES (?, ?, ?, ?, ?)', this.hash('session', token), userId, new Date(now).toISOString(), new Date(now).toISOString(), expiresAt);
    this.run('DELETE FROM sessions WHERE expires_at < ?', new Date(now).toISOString());
    return { token, expiresAt };
  }

  /** The signed-in account for a token, or null. Use extends the session, up to 30 days from sign-in. */
  session(token: string): SessionInfo | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const hash = this.hash('session', token);
    const row = this.get<Row>(
      `SELECT s.created_at AS s_created, s.touched_at, s.expires_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
      hash,
    );
    if (!row) return null;
    const now = Date.now();
    if (Date.parse(String(row.expires_at)) <= now || Number(row.disabled) === 1) {
      this.run('DELETE FROM sessions WHERE token_hash = ?', hash);
      return null;
    }
    let expiresAt = String(row.expires_at);
    if (now - Date.parse(String(row.touched_at)) > TOUCH_EVERY_MS) {
      const cap = Date.parse(String(row.s_created)) + ABSOLUTE_SESSION_MS;
      expiresAt = new Date(Math.min(now + this.sessionMs, cap)).toISOString();
      this.run('UPDATE sessions SET touched_at = ?, expires_at = ? WHERE token_hash = ?', new Date(now).toISOString(), expiresAt, hash);
    }
    return { account: toAccount(row), expiresAt };
  }

  endSession(token: string): void {
    this.run('DELETE FROM sessions WHERE token_hash = ?', this.hash('session', token));
  }

  endAllSessions(userId: string): void {
    this.run('DELETE FROM sessions WHERE user_id = ?', userId);
  }

  // ---- invites ---------------------------------------------------------

  createInvite(opts: { days: number; note?: string }): { code: string; expiresAt: string } {
    const code = randomBytes(12).toString('base64url');
    const expiresAt = new Date(Date.now() + opts.days * 24 * 3600_000).toISOString();
    this.run('INSERT INTO invites (code_hash, note, created_at, expires_at) VALUES (?, ?, ?, ?)', this.hash('invite', code), opts.note ?? null, new Date().toISOString(), expiresAt);
    return { code, expiresAt };
  }

  /** True if the code is valid and unused; marks it used by the account in the same step. */
  redeemInvite(code: string, userId: string): boolean {
    const res = this.run(
      'UPDATE invites SET used_by = ?, used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?',
      userId,
      new Date().toISOString(),
      this.hash('invite', code.trim()),
      new Date().toISOString(),
    );
    return Number(res.changes) === 1;
  }

  inviteUsable(code: string): boolean {
    return !!this.get('SELECT 1 FROM invites WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?', this.hash('invite', code.trim()), new Date().toISOString());
  }

  /** Signing up with an invite: the account and the used invite are written together, or neither is. */
  createWithInvite(email: string, passwordHash: string, code: string): Account | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const account = this.create(email, passwordHash);
      if (!this.redeemInvite(code, account.id)) {
        this.db.exec('ROLLBACK');
        return null;
      }
      this.db.exec('COMMIT');
      return account;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ---- AI allowance ----------------------------------------------------

  aiCallsToday(userId: string): number {
    return this.get<{ calls: number }>('SELECT calls FROM ai_usage WHERE user_id = ? AND day = ?', userId, utcDay())?.calls ?? 0;
  }

  /** Count one AI request if the person is under their daily allowance; false when they have used it up. */
  takeAiCall(userId: string, limit: number): boolean {
    const day = utcDay();
    const res = this.run(
      `INSERT INTO ai_usage (user_id, day, calls) VALUES (?, ?, 1)
       ON CONFLICT(user_id, day) DO UPDATE SET calls = calls + 1 WHERE calls < ?`,
      userId,
      day,
      limit,
    );
    return Number(res.changes) === 1;
  }

  close(): void {
    this.db.close();
  }
}

function toAccount(row: Row): Account {
  return { id: String(row.id), email: String(row.email), createdAt: String(row.created_at), disabled: Number(row.disabled) === 1 };
}

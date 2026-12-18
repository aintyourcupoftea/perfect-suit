import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

/*
 * Accounts for the hosted server, in a database of their own (auth.db),
 * apart from every person's data. It holds only what signing in and paying
 * need: email, password hash, the sign-in providers (Google, GitHub,
 * LinkedIn) connected to each account, sessions, invite codes, a count of
 * each person's AI requests per day, their passes, and the checkout
 * sessions they started.
 *
 * An account made through a provider has no password: its password hash is
 * the empty string, which no password can match.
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
  /** False for an account that signs in only through a provider. */
  hasPassword: boolean;
}

export interface SessionInfo {
  account: Account;
  expiresAt: string;
  /** When this sign-in happened; deleting an account without a password asks for a recent one. */
  startedAt: string;
}

/** A sign-in provider connected to an account. */
export interface Identity {
  provider: string;
  /** The email the provider vouched for when it was connected. */
  email: string | null;
  createdAt: string;
}

/** One pass: bought through the payment service, or added by the operator. */
export interface PassRecord {
  id: string;
  /** A plan id (14d, 1m, 3m), or `days` for a pass the operator added with its own length. */
  plan: string;
  days: number;
  createdAt: string;
  source: 'payment' | 'admin';
  /** The payment service's id for the payment; at most one pass per payment. */
  paymentId: string | null;
  /** What was charged, in the currency's smallest unit (cents for USD). */
  amount: number | null;
  currency: string | null;
  note: string | null;
  /** Set when the pass was taken back: refunded, or ended by the operator. */
  revokedAt: string | null;
  revokedReason: string | null;
  /** When it runs: from when it was added, or from the end of the pass before it. Null once revoked. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface AccessState {
  /** A pass is running now. */
  active: boolean;
  /** When access ends, or ended; null if there has never been a pass. */
  until: string | null;
  /** The pass running now. */
  current: PassRecord | null;
}

const DAY_MS = 24 * 3600_000;
/** Checkout sessions are kept this long: long enough for the payment service's last webhook retry. */
const CHECKOUT_KEEP_MS = 30 * DAY_MS;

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
  CREATE TABLE IF NOT EXISTS passes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    days INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    source TEXT NOT NULL,
    payment_id TEXT UNIQUE,
    amount INTEGER,
    currency TEXT,
    note TEXT,
    revoked_at TEXT,
    revoked_reason TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_passes_user ON passes(user_id);
  CREATE TABLE IF NOT EXISTS checkouts (
    session_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    plan TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_checkouts_user ON checkouts(user_id);
  CREATE TABLE IF NOT EXISTS identities (
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (provider, subject),
    UNIQUE (user_id, provider)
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
    const account: Account = { id: randomUUID(), email: normalizeEmail(email), createdAt: now, disabled: false, hasPassword: passwordHash !== '' };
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
    return { account: toAccount(row), expiresAt, startedAt: String(row.s_created) };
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

  // ---- sign-in providers ----------------------------------------------

  identities(userId: string): Identity[] {
    return (this.db.prepare('SELECT provider, email, created_at FROM identities WHERE user_id = ? ORDER BY created_at').all(userId) as Row[]).map((r) => ({
      provider: String(r.provider),
      email: r.email === null ? null : String(r.email),
      createdAt: String(r.created_at),
    }));
  }

  /** The account a provider's person is connected to. */
  byIdentity(provider: string, subject: string): Account | null {
    const row = this.get<Row>('SELECT u.* FROM identities i JOIN users u ON u.id = i.user_id WHERE i.provider = ? AND i.subject = ?', provider, subject);
    return row ? toAccount(row) : null;
  }

  /** Connects a provider; false if this person (or another provider account) is already connected elsewhere, or the account already has this provider. */
  addIdentity(userId: string, provider: string, subject: string, email: string | null): boolean {
    try {
      this.run('INSERT INTO identities (provider, subject, user_id, email, created_at) VALUES (?, ?, ?, ?, ?)', provider, subject, userId, email ? normalizeEmail(email) : null, new Date().toISOString());
      return true;
    } catch (err) {
      if (/UNIQUE|PRIMARY KEY/i.test((err as Error).message)) return false;
      throw err;
    }
  }

  removeIdentity(userId: string, provider: string): boolean {
    return Number(this.run('DELETE FROM identities WHERE user_id = ? AND provider = ?', userId, provider).changes) === 1;
  }

  /**
   * The account's email was confirmed by a provider: one connected to it
   * vouched for that same address. Accounts made with a password never had
   * their email checked, so a provider is linked to them only from Settings,
   * by someone signed in.
   */
  emailProven(userId: string): boolean {
    return !!this.get("SELECT 1 FROM identities i JOIN users u ON u.id = i.user_id WHERE i.user_id = ? AND i.email = u.email", userId);
  }

  /** A new account from a provider sign-in: the account, its provider and any invite are written together, or nothing is. */
  createFromIdentity(email: string, provider: string, subject: string, invite?: string): Account | null {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const account = this.create(email, '');
      if ((invite !== undefined && !this.redeemInvite(invite, account.id)) || !this.addIdentity(account.id, provider, subject, email)) {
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

  // ---- passes ----------------------------------------------------------
  //
  // Nothing is cached: every check reads the table, so a pass the admin
  // command adds (from another process) counts at once.

  /** Every pass the account has had, oldest first, with when each runs. */
  passes(userId: string): PassRecord[] {
    const rows = this.db.prepare('SELECT * FROM passes WHERE user_id = ? ORDER BY created_at, rowid').all(userId) as Row[];
    // Each pass starts when it was added, or when the one before it ends: passes bought early queue up.
    let end = 0;
    return rows.map((row) => {
      const pass = toPass(row);
      if (pass.revokedAt) return pass;
      const start = Math.max(Date.parse(pass.createdAt), end);
      end = start + pass.days * DAY_MS;
      return { ...pass, startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
    });
  }

  access(userId: string): AccessState {
    const now = Date.now();
    const running = this.passes(userId).filter((p) => p.endsAt !== null);
    if (running.length === 0) return { active: false, until: null, current: null };
    // Queued passes start exactly when the one before ends, so the last end is when access ends.
    const until = running[running.length - 1]!.endsAt!;
    const current = running.find((p) => Date.parse(p.startsAt!) <= now && now < Date.parse(p.endsAt!)) ?? null;
    return { active: Date.parse(until) > now, until, current };
  }

  /** True while a pass runs, and for `graceMs` after the last one ends (so work already under way can finish). */
  hasAccess(userId: string, graceMs = 0): boolean {
    const { until } = this.access(userId);
    return until !== null && Date.parse(until) + graceMs > Date.now();
  }

  /**
   * Add a pass. A payment adds at most one: the same payment confirmed again
   * (by a repeated webhook, or by the page the person returns to) changes
   * nothing, and `created` is false.
   */
  grantPass(
    userId: string,
    p: { plan: string; days: number; source: 'payment' | 'admin'; paymentId?: string | null; amount?: number | null; currency?: string | null; note?: string | null },
  ): { pass: PassRecord; created: boolean } {
    if (!Number.isInteger(p.days) || p.days < 1 || p.days > 3650) throw new Error('A pass lasts from 1 to 3650 days.');
    const id = randomUUID();
    const res = this.run(
      `INSERT INTO passes (id, user_id, plan, days, created_at, source, payment_id, amount, currency, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(payment_id) DO NOTHING`,
      id,
      userId,
      p.plan,
      p.days,
      new Date(Date.now()).toISOString(),
      p.source,
      p.paymentId ?? null,
      p.amount ?? null,
      p.currency ?? null,
      p.note?.slice(0, 200) ?? null,
    );
    const created = Number(res.changes) === 1;
    const key = created ? id : String(this.get<Row>('SELECT id FROM passes WHERE payment_id = ?', p.paymentId ?? null)?.id);
    const pass = this.passes(this.passOwner(key) ?? userId).find((x) => x.id === key);
    if (!pass) throw new Error('The pass could not be read back.');
    return { pass, created };
  }

  /** Who a pass belongs to. */
  private passOwner(passId: string): string | null {
    const row = this.get<Row>('SELECT user_id FROM passes WHERE id = ?', passId);
    return row ? String(row.user_id) : null;
  }

  /** The pass bought with a payment, and whose it is. */
  passForPayment(paymentId: string): { userId: string; pass: PassRecord } | null {
    const row = this.get<Row>('SELECT id, user_id FROM passes WHERE payment_id = ?', paymentId);
    if (!row) return null;
    const pass = this.passes(String(row.user_id)).find((p) => p.id === String(row.id));
    return pass ? { userId: String(row.user_id), pass } : null;
  }

  /** Take back the pass a payment bought (it was refunded). Passes queued after it move up. False if there was none to take back. */
  revokePaymentPass(paymentId: string, reason: string): boolean {
    const res = this.run('UPDATE passes SET revoked_at = ?, revoked_reason = ? WHERE payment_id = ? AND revoked_at IS NULL', new Date(Date.now()).toISOString(), reason.slice(0, 200), paymentId);
    return Number(res.changes) === 1;
  }

  /** End someone's access now: every pass they have is taken back. Returns how many were. */
  endAccess(userId: string, reason: string): number {
    const res = this.run('UPDATE passes SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL', new Date(Date.now()).toISOString(), reason.slice(0, 200), userId);
    return Number(res.changes);
  }

  // ---- checkout sessions ----------------------------------------------

  /** A checkout session this server started, so its payment can be matched to the account and plan. */
  recordCheckout(sessionId: string, userId: string, plan: string): void {
    const now = Date.now();
    this.run('INSERT OR REPLACE INTO checkouts (session_id, user_id, plan, created_at) VALUES (?, ?, ?, ?)', sessionId, userId, plan, new Date(now).toISOString());
    this.run('DELETE FROM checkouts WHERE created_at < ?', new Date(now - CHECKOUT_KEEP_MS).toISOString());
  }

  checkout(sessionId: string): { userId: string; plan: string } | null {
    const row = this.get<Row>('SELECT user_id, plan FROM checkouts WHERE session_id = ?', sessionId);
    return row ? { userId: String(row.user_id), plan: String(row.plan) } : null;
  }

  close(): void {
    this.db.close();
  }
}

function toPass(row: Row): PassRecord {
  const str = (v: SQLInputValue | undefined): string | null => (v === null || v === undefined ? null : String(v));
  return {
    id: String(row.id),
    plan: String(row.plan),
    days: Number(row.days),
    createdAt: String(row.created_at),
    source: row.source === 'payment' ? 'payment' : 'admin',
    paymentId: str(row.payment_id),
    amount: row.amount === null || row.amount === undefined ? null : Number(row.amount),
    currency: str(row.currency),
    note: str(row.note),
    revokedAt: str(row.revoked_at),
    revokedReason: str(row.revoked_reason),
    startsAt: null,
    endsAt: null,
  };
}

function toAccount(row: Row): Account {
  return { id: String(row.id), email: String(row.email), createdAt: String(row.created_at), disabled: Number(row.disabled) === 1, hasPassword: String(row.password_hash ?? '') !== '' };
}

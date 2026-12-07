import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import type { DocumentKind, TemplateId } from '../../shared/documents.ts';
import type { JobDetails } from '../../shared/job.ts';
import { displayPath } from '../config.ts';
import { AppError, notFound } from '../errors.ts';
import type { SettingsService } from '../services/settings.ts';
import { fromJson, toJson, type Database } from '../storage/db.ts';
import { writeFileAtomic } from '../storage/files.ts';
import { companyKey, folderSegment, postingIdentity, roleFolderName, samePosting, type PostingIdentity } from './folders.ts';
import type { ApplicationService } from './service.ts';

/*
 * Saving a suit writes its resume and cover letter, as PDFs, into a folder of
 * its own: <suit folder>/<Company>/<Role>/. Saving again replaces those files
 * in place, so the person never collects "Resume (1).pdf" copies. The files are
 * the person's: deleting a suit or the app's data never touches them.
 */

export const POSTING_FILE = 'Job posting.txt';
/** Where "Tidy Downloads" puts the files it moves, inside the suit folder. */
export const OLDER_DOWNLOADS = 'Older downloads';

export interface SavedFolder {
  /** The folder as the person reads it ("~/Documents/Perfect Suit/Acme/…"). */
  path: string;
  /** Relative to the suit folder: "Acme/DevOps Engineer - Pune (Job 4458213)". */
  folder: string;
  files: string[];
  savedAt: string;
  /** False when the folder was moved or deleted since. */
  exists: boolean;
  /** True when the suit was edited after it was saved, so the files on disk are older. */
  editedSince: boolean;
  /** True when another suit for the same job was saved into this folder later, replacing these files. */
  replaced: boolean;
}

export interface DownloadCandidate {
  name: string;
  size: number;
  modifiedAt: string;
}

type Launch = (command: string, args: string[]) => void;

export interface SuitFolderDeps {
  db: Database;
  settings: SettingsService;
  applications: ApplicationService;
  /** The default suit folder for this profile. */
  defaultRoot: string;
  downloadsDir: string;
  platform?: NodeJS.Platform;
  /** Opens a folder in the system's file manager; tests record the call instead. */
  launch?: Launch;
}

interface FolderRow {
  application_id: string;
  folder: string;
  files: string;
  saved_at: string;
}

interface SuitRow {
  id: string;
  company: string | null;
  title: string | null;
  job_url: string | null;
  job_snapshot: string;
  created_at: string;
}

const launchDetached: Launch = (command, args) => {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
  child.on('error', () => undefined);
  child.unref();
};

/** "~/Documents/Suits" or an absolute path, made absolute and tidy; anything else is refused. */
export function expandFolder(input: string, home: string = homedir()): string {
  const raw = input.trim();
  const expanded = raw === '~' ? home : raw.startsWith('~/') || raw.startsWith('~\\') ? join(home, raw.slice(2)) : raw;
  if (!isAbsolute(expanded)) {
    throw new AppError('INVALID_FOLDER', 'Give the full path of the folder.', { status: 400, action: 'For example ~/Documents/Perfect Suit.' });
  }
  return normalize(expanded).replace(/[\\/]+$/, '') || sep;
}

/** The command that shows a folder (or selects a file in it) in the system's file manager. */
export function revealCommand(os: NodeJS.Platform, folder: string, file: string | null): { command: string; args: string[] } {
  if (os === 'darwin') return file ? { command: 'open', args: ['-R', file] } : { command: 'open', args: [folder] };
  if (os === 'win32') return { command: 'explorer.exe', args: [folder] };
  return { command: 'xdg-open', args: [folder] };
}

function fileError(err: unknown, where: string, doing: 'write to' | 'read' = 'write to'): AppError {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'EBUSY' || code === 'ETXTBSY' || (code === 'EPERM' && process.platform === 'win32')) {
    return new AppError('FILE_IN_USE', 'One of the suit’s files is open in another app.', { status: 409, action: 'Close it (in Word or a PDF viewer) and save again.' });
  }
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
    return new AppError(doing === 'read' ? 'FOLDER_NOT_READABLE' : 'FOLDER_NOT_WRITABLE', `Perfect Suit isn’t allowed to ${doing} ${where}.`, {
      status: 409,
      action:
        process.platform === 'darwin'
          ? 'If macOS asked about access to the folder, allow it for Terminal in System Settings → Privacy & Security → Files and Folders, then try again.'
          : doing === 'read'
            ? 'Check the folder’s permissions and try again.'
            : 'Choose another folder in Settings.',
    });
  }
  if (code === 'ENOSPC') return new AppError('DISK_FULL', 'The disk is full.', { status: 507, action: 'Free some space and save again.' });
  return new AppError('SAVE_FAILED', `The suit couldn’t be saved to ${where}.`, { status: 500, action: 'Try again, or choose another folder in Settings.', cause: err });
}

export class SuitFolders {
  private readonly d: SuitFolderDeps;
  private readonly os: NodeJS.Platform;
  private readonly launch: Launch;

  constructor(deps: SuitFolderDeps) {
    this.d = deps;
    this.os = deps.platform ?? process.platform;
    this.launch = deps.launch ?? launchDetached;
  }

  /** The suit folder in use: the one chosen in Settings, else this profile's default. */
  root(): string {
    return this.d.settings.get().suitsFolder ?? this.d.defaultRoot;
  }

  rootView(): { path: string; isDefault: boolean; exists: boolean; defaultPath: string } {
    const root = this.root();
    return { path: displayPath(root), isDefault: root === this.d.defaultRoot, exists: existsSync(root), defaultPath: displayPath(this.d.defaultRoot) };
  }

  /** Choose where suits go. Folders already saved stay where they are; the next save of a suit writes to the new place. */
  setRoot(input: string | null): void {
    const next = input === null ? null : expandFolder(input);
    this.d.settings.setSuitsFolder(next === this.d.defaultRoot ? null : next);
  }

  private abs(folder: string): string {
    const root = resolve(this.root());
    const target = resolve(root, folder);
    // Folder names come from job postings: whatever they say, the result stays inside the suit folder.
    if (target === root || !target.startsWith(root + sep)) throw new AppError('INVALID_FOLDER', 'That folder name can’t be used.', { status: 400 });
    return target;
  }

  private rowOf(id: string): FolderRow | undefined {
    return this.d.db.get<FolderRow>('SELECT * FROM suit_folders WHERE application_id = ?', id);
  }

  private suit(id: string): SuitRow {
    const row = this.d.db.get<SuitRow>('SELECT id, company, title, job_url, job_snapshot, created_at FROM applications WHERE id = ?', id);
    if (!row) throw notFound('That application');
    return row;
  }

  private identity(row: SuitRow): PostingIdentity {
    const job = fromJson<{ details: JobDetails; jobText: string }>(row.job_snapshot);
    return postingIdentity({ company: row.company, jobUrl: row.job_url, jobText: job.jobText });
  }

  /** Where this suit was saved, if it was. */
  saved(id: string): SavedFolder | null {
    const row = this.rowOf(id);
    if (!row) return null;
    const lastEdit = this.d.db.get<{ at: string | null }>('SELECT MAX(created_at) AS at FROM documents WHERE application_id = ?', id)?.at ?? null;
    let abs: string | null = null;
    try {
      abs = this.abs(row.folder);
    } catch {
      abs = null;
    }
    return {
      path: abs ? displayPath(abs) : row.folder,
      folder: row.folder,
      files: fromJson<string[]>(row.files),
      savedAt: row.saved_at,
      exists: abs !== null && existsSync(abs),
      editedSince: lastEdit !== null && lastEdit > row.saved_at,
      replaced: (this.d.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM suit_folders WHERE folder = ? AND application_id <> ? AND saved_at > ?', row.folder, id, row.saved_at)?.n ?? 0) > 0,
    };
  }

  /** Ids of suits that have been saved to a folder. */
  savedIds(): Set<string> {
    return new Set(this.d.db.all<{ application_id: string }>('SELECT application_id FROM suit_folders').map((r) => r.application_id));
  }

  /** The company's folder: one that already exists for the same company, however it was spelled, or a new one. */
  private companyFolder(company: string | null): string {
    const name = folderSegment(company, 'Company not named');
    const key = company ? companyKey(company) : '';
    if (!key) return name;
    const known = [
      ...this.d.db.all<{ folder: string }>('SELECT folder FROM suit_folders').map((r) => r.folder.split('/')[0]!),
      ...this.folderNames(),
    ];
    return known.find((n) => n !== OLDER_DOWNLOADS && companyKey(n) === key) ?? name;
  }

  private folderNames(): string[] {
    const root = this.root();
    if (!existsSync(root)) return [];
    try {
      return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch (err) {
      throw fileError(err, displayPath(root), 'read');
    }
  }

  /**
   * The folder this suit saves to. A suit keeps the folder it was first saved
   * to; a new suit for a posting already saved (the same job, tailored again)
   * takes that posting's folder; anything else gets a new folder, numbered if
   * its name is already taken.
   */
  private target(row: SuitRow, me: PostingIdentity): { folder: string; sharedWith: string[] } {
    const others = this.d.db
      .all<FolderRow & SuitRow>('SELECT f.*, a.id, a.company, a.title, a.job_url, a.job_snapshot, a.created_at FROM suit_folders f JOIN applications a ON a.id = f.application_id WHERE f.application_id <> ?', row.id);
    const own = this.rowOf(row.id);
    const samePost = others.filter((o) => samePosting(me, this.identity(o)));
    const folder = own?.folder ?? samePost[0]?.folder;
    if (folder) return { folder, sharedWith: others.filter((o) => o.folder === folder).map((o) => o.application_id) };

    const job = fromJson<{ details: JobDetails }>(row.job_snapshot).details;
    const company = this.companyFolder(row.company ?? job.company);
    const role = roleFolderName({ title: row.title ?? job.title, location: job.location, workArrangement: job.workArrangement, postingId: me.displayId, createdAt: row.created_at });
    const taken = new Set(others.map((o) => o.folder.toLowerCase()));
    for (let n = 1; ; n++) {
      const candidate = `${company}/${n === 1 ? role : `${role} (${n})`}`;
      // A folder already on disk that no suit owns (left from a deleted suit, or made by hand) is never written into.
      if (!taken.has(candidate.toLowerCase()) && !existsSync(this.abs(candidate))) return { folder: candidate, sharedWith: [] };
    }
  }

  /**
   * Save the suit's latest resume and cover letter as PDFs, with the posting
   * beside them. Saving an older suit into a folder a newer suit for the same
   * posting already filled needs `replaceNewer`.
   */
  async save(id: string, opts: { template?: TemplateId; replaceNewer?: boolean } = {}): Promise<SavedFolder> {
    const row = this.suit(id);
    const me = this.identity(row);
    const { folder, sharedWith } = this.target(row, me);
    if (!opts.replaceNewer && sharedWith.length) {
      const newer = this.d.db.get<{ id: string; created_at: string }>(
        `SELECT id, created_at FROM applications WHERE id IN (${sharedWith.map(() => '?').join(', ')}) AND created_at > ? ORDER BY created_at DESC LIMIT 1`,
        ...sharedWith,
        row.created_at,
      );
      if (newer) {
        throw new AppError('NEWER_SUIT_IN_FOLDER', 'A newer suit for this job is already saved in this folder.', {
          status: 409,
          action: 'Save anyway to replace its files with this suit’s, or open the newer suit.',
          details: { newerId: newer.id, tailoredAt: newer.created_at },
        });
      }
    }

    const dir = this.abs(folder);
    const files: Array<{ name: string; data: Buffer | string }> = [];
    for (const kind of ['resume', 'cover_letter'] as const satisfies DocumentKind[]) {
      const f = await this.d.applications.file(id, kind, 'pdf', 'latest', opts.template);
      files.push({ name: f.filename, data: f.data });
    }
    files.push({ name: POSTING_FILE, data: this.postingText(row) });

    // What Perfect Suit wrote here before (for this suit or another for the same posting) and no longer writes.
    const earlier = new Set(
      this.d.db
        .all<{ files: string }>('SELECT files FROM suit_folders WHERE folder = ?', folder)
        .flatMap((r) => fromJson<string[]>(r.files)),
    );
    try {
      mkdirSync(dir, { recursive: true });
      for (const f of files) writeFileAtomic(join(dir, f.name), f.data);
      for (const name of earlier) {
        if (files.some((f) => f.name === name) || basename(name) !== name) continue;
        rmSync(join(dir, name), { force: true });
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw fileError(err, displayPath(this.root()));
    }

    const now = new Date().toISOString();
    this.d.db.run(
      'INSERT INTO suit_folders (application_id, folder, files, saved_at) VALUES (?, ?, ?, ?) ON CONFLICT(application_id) DO UPDATE SET folder = excluded.folder, files = excluded.files, saved_at = excluded.saved_at',
      id,
      folder,
      toJson(files.map((f) => f.name)),
      now,
    );
    // Remember the folder the first save went to, so renaming a profile later doesn't move where its suits go.
    if (this.d.settings.get().suitsFolder === null) this.d.settings.setSuitsFolder(this.root());
    return this.saved(id)!;
  }

  private postingText(row: SuitRow): string {
    const job = fromJson<{ details: JobDetails; jobText: string }>(row.job_snapshot);
    const d = job.details;
    const head = [
      [row.title ?? d.title, row.company ?? d.company].filter(Boolean).join(' at '),
      d.location,
      row.job_url,
      `Tailored ${row.created_at.slice(0, 10)}`,
    ].filter(Boolean);
    return `${head.join('\n')}\n\n${job.jobText.trim()}\n`;
  }

  /** Show the suit's folder in Finder (with the resume selected), File Explorer or the Linux file manager. */
  reveal(id: string): void {
    const row = this.rowOf(id);
    if (!row) throw new AppError('NOT_SAVED', 'This suit hasn’t been saved to a folder yet.', { status: 409, action: 'Save it first.' });
    const dir = this.abs(row.folder);
    if (!existsSync(dir)) throw new AppError('FOLDER_MISSING', 'The suit’s folder was moved or deleted.', { status: 409, action: 'Save the suit again to write it afresh.' });
    const resume = fromJson<string[]>(row.files).find((f) => /-Resume/.test(f));
    const file = resume && existsSync(join(dir, resume)) ? join(dir, resume) : null;
    const { command, args } = revealCommand(this.os, dir, file);
    this.launch(command, args);
  }

  /** Open the suit folder itself, creating it the first time. */
  revealRoot(): void {
    const root = this.root();
    try {
      mkdirSync(root, { recursive: true });
    } catch (err) {
      throw fileError(err, displayPath(root));
    }
    const { command, args } = revealCommand(this.os, root, null);
    this.launch(command, args);
  }

  /* ----------------------------------------------------------------------- */
  /* Tidy Downloads                                                           */

  /**
   * Files in Downloads that Perfect Suit made: "<Name>-Resume…" and
   * "<Name>-Cover-Letter…" as PDF, Word or text, for every name a suit was
   * written under, including the browser's "(1)" copies.
   */
  downloads(): { folder: string; files: DownloadCandidate[] } {
    const dir = this.d.downloadsDir;
    const prefixes = this.namePrefixes();
    const files: DownloadCandidate[] = [];
    if (prefixes.length && existsSync(dir)) {
      try {
        for (const e of readdirSync(dir, { withFileTypes: true })) {
          if (!e.isFile() || !this.isOurs(e.name, prefixes)) continue;
          const st = statSync(join(dir, e.name));
          files.push({ name: e.name, size: st.size, modifiedAt: st.mtime.toISOString() });
        }
      } catch (err) {
        throw fileError(err, displayPath(dir), 'read');
      }
    }
    files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
    return { folder: displayPath(dir), files };
  }

  /**
   * Move the named files (only ones `downloads()` lists) into "Older
   * downloads" in the suit folder. Nothing is deleted: a name already there
   * gets a number.
   */
  tidyDownloads(names: string[]): { moved: number; folder: string } {
    const allowed = new Set(this.downloads().files.map((f) => f.name));
    const dest = join(this.root(), OLDER_DOWNLOADS);
    let moved = 0;
    try {
      for (const name of names) {
        if (!allowed.has(name) || basename(name) !== name) continue;
        if (!moved) mkdirSync(dest, { recursive: true });
        const dot = name.lastIndexOf('.');
        const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
        let target = join(dest, name);
        for (let n = 2; existsSync(target); n++) target = join(dest, `${stem} (${n})${ext}`);
        moveFile(join(this.d.downloadsDir, name), target);
        moved++;
      }
    } catch (err) {
      throw fileError(err, displayPath(dest));
    }
    return { moved, folder: displayPath(dest) };
  }

  private namePrefixes(): string[] {
    const names = this.d.db
      .all<{ n: string | null }>("SELECT DISTINCT json_extract(content, '$.header.name') AS n FROM documents")
      .map((r) => r.n)
      .filter((n): n is string => typeof n === 'string' && n.trim() !== '');
    // Both spellings: files named before umlauts were written "oe" ("Borse") and since ("Boerse").
    const german = (s: string): string => s.replace(/[äöüÄÖÜß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' })[c]!);
    const ascii = (s: string): string =>
      s
        .normalize('NFKD')
        .replace(/[̀-ͯ]/g, '')
        .replace(/[^A-Za-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .toLowerCase();
    return [...new Set(names.flatMap((n) => [ascii(n), ascii(german(n))]).filter((p) => p.length >= 3))];
  }

  private isOurs(file: string, prefixes: string[]): boolean {
    const lower = file.toLowerCase();
    if (!/\.(pdf|docx|txt)$/.test(lower)) return false;
    return prefixes.some((p) => lower.startsWith(`${p}-resume`) || lower.startsWith(`${p}-cover-letter`));
  }
}

/** Rename, or copy and remove when Downloads and the suit folder are on different disks. */
function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    writeFileAtomic(to, readFileSync(from));
    rmSync(from, { force: true });
  }
}

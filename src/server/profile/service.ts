import { randomUUID } from 'node:crypto';
import {
  ProfileFactsSchema,
  ProfileInsightsSchema,
  type Confirmation,
  type ProfileComputed,
  type ProfileFacts,
  type ProfileInsights,
  type ProfileUpdate,
  type ProfileVerification,
} from '../../shared/profile.ts';
import type { AiProvider } from '../ai/types.ts';
import { AppError, notFound, type StoredError, toStoredError } from '../errors.ts';
import { type ParsedResume, type ParseReport } from '../resume/parse.ts';
import type { OperationRunner, OperationView } from '../services/operations.ts';
import type { SettingsService } from '../services/settings.ts';
import { fromJson, fromJsonOrNull, toJson, type Database } from '../storage/db.ts';
import { newStoredName, readStoredFile, removeStoredFile, sha256, writeStoredFile } from '../storage/files.ts';
import { normalizeConceptKey } from '../text/concepts.ts';
import { stripRefs } from '../text/match.ts';
import { PROFILE_EXTRACT_SYSTEM, PROFILE_INSIGHTS_SYSTEM, profileExtractPrompt, profileInsightsPrompt } from './prompts.ts';
import { changedRefs, computeProfile, definedRefs, dropDanglingRefs, sanitizeFacts, verifyFacts } from './verify.ts';

export type VersionStatus = 'parsed' | 'analyzing' | 'ready' | 'failed';

export interface ProfileVersionView {
  id: string;
  versionNo: number;
  sourceKind: string;
  sourceName: string;
  createdAt: string;
  analyzedAt: string | null;
  status: VersionStatus;
  parse: ParseReport;
  error: StoredError | null;
  isActive: boolean;
  hasFile: boolean;
}

export interface RevisionView {
  id: string;
  versionId: string;
  revisionNo: number;
  kind: 'analysis' | 'edit' | 'clarification';
  createdAt: string;
  note: string | null;
}

export interface ProfileView {
  version: ProfileVersionView;
  revision: RevisionView | null;
  facts: ProfileFacts | null;
  insights: ProfileInsights | null;
  confirmations: Confirmation[];
  verification: ProfileVerification | null;
  computed: ProfileComputed | null;
  operation: OperationView | null;
}

export interface ProfileSnapshot {
  versionId: string;
  versionNo: number;
  revisionId: string;
  revisionNo: number;
  facts: ProfileFacts;
  insights: ProfileInsights | null;
  confirmations: Confirmation[];
  computed: ProfileComputed;
  sourceText: string;
}

interface VersionRow {
  id: string;
  version_no: number;
  resume_file_id: string | null;
  source_kind: string;
  source_name: string;
  source_text: string;
  text_sha256: string;
  parse_meta: string;
  status: string;
  analysis_error: string | null;
  created_at: string;
  analyzed_at: string | null;
}

interface RevisionRow {
  id: string;
  version_id: string;
  revision_no: number;
  kind: string;
  facts: string;
  insights: string | null;
  confirmations: string;
  verification: string;
  computed: string;
  note: string | null;
  created_at: string;
}

export interface ProfileServiceDeps {
  db: Database;
  ai: AiProvider;
  settings: SettingsService;
  operations: OperationRunner;
  uploadsDir: string;
}

export const ANALYSIS_STAGES = [
  { key: 'extract', label: 'Taking your measurements' },
  { key: 'insights', label: 'Assessing strengths and gaps' },
  { key: 'verify', label: 'Checking every detail against your resume' },
];

export class ProfileService {
  private readonly d: ProfileServiceDeps;
  constructor(deps: ProfileServiceDeps) {
    this.d = deps;
  }

  /* ----------------------------- ingestion ------------------------------ */

  ingest(
    parsed: ParsedResume,
    source: { name: string; mime: string; file: Buffer | null },
  ): { version: ProfileVersionView; reused: boolean } {
    const textHash = sha256(parsed.text);
    const existing = this.d.db.get<VersionRow>('SELECT * FROM profile_versions WHERE text_sha256 = ? ORDER BY version_no DESC LIMIT 1', textHash);
    if (existing) {
      // Same content as a version we already have: never re-run a full analysis for it.
      if (existing.status === 'ready') this.d.settings.setActiveProfileVersion(existing.id);
      return { version: this.versionView(existing), reused: true };
    }
    const now = new Date().toISOString();
    const versionId = randomUUID();
    this.d.db.transaction(() => {
      let fileId: string | null = null;
      if (source.file) {
        fileId = randomUUID();
        const stored = newStoredName(parsed.report.kind === 'pdf' ? 'pdf' : parsed.report.kind === 'docx' ? 'docx' : 'txt');
        writeStoredFile(this.d.uploadsDir, stored, source.file);
        this.d.db.run(
          'INSERT INTO resume_files (id, sha256, original_name, mime, size, stored_name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          fileId,
          sha256(source.file),
          source.name.slice(0, 200),
          source.mime.slice(0, 100),
          source.file.length,
          stored,
          now,
        );
      }
      const next = (this.d.db.get<{ n: number | null }>('SELECT MAX(version_no) AS n FROM profile_versions')?.n ?? 0) + 1;
      this.d.db.run(
        `INSERT INTO profile_versions (id, version_no, resume_file_id, source_kind, source_name, source_text, text_sha256, parse_meta, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'parsed', ?)`,
        versionId,
        next,
        fileId,
        parsed.report.kind,
        source.name.slice(0, 200),
        parsed.text,
        textHash,
        toJson(parsed.report),
        now,
      );
    });
    return { version: this.versionView(this.versionRow(versionId)), reused: false };
  }

  /* ------------------------------ analysis ------------------------------ */

  startAnalysis(versionId: string, opts: { force?: boolean } = {}): OperationView {
    const row = this.versionRow(versionId);
    if (row.status === 'ready' && !opts.force && this.latestRevisionRow(versionId)) {
      throw new AppError('ALREADY_ANALYZED', 'This resume version has already been analysed.', {
        status: 409,
        action: 'Your existing profile is used for every application. Re-analyse only if you want a fresh read.',
      });
    }
    const settings = this.d.settings.get();
    const model = settings.deepProfileAnalysis ? 'opus' : settings.model;
    const effort = settings.effort === 'low' ? 'medium' : settings.effort;
    const ai = this.d.ai;
    return this.d.operations.start(
      'profile.analyze',
      versionId,
      ANALYSIS_STAGES,
      async (op) => {
        this.d.db.run("UPDATE profile_versions SET status = 'analyzing', analysis_error = NULL WHERE id = ?", versionId);
        op.stage('extract');
        const extracted = await ai.generate({
          task: 'profile.extract',
          system: PROFILE_EXTRACT_SYSTEM,
          prompt: profileExtractPrompt(row.source_text),
          schema: ProfileFactsSchema,
          model,
          effort,
          timeoutMs: 8 * 60_000,
          signal: op.signal,
          operationId: op.id,
        });
        let facts = sanitizeFacts(extracted.data);
        op.stage('insights');
        const insightsRes = await ai.generate({
          task: 'profile.insights',
          system: PROFILE_INSIGHTS_SYSTEM,
          prompt: profileInsightsPrompt(facts, row.source_text),
          schema: ProfileInsightsSchema,
          model,
          effort,
          timeoutMs: 8 * 60_000,
          signal: op.signal,
          operationId: op.id,
        });
        op.stage('verify');
        const confirmations = this.carriedConfirmations(versionId);
        facts = dropDanglingRefs(facts, confirmations);
        const insights = sanitizeInsights(insightsRes.data, definedRefs(facts, confirmations));
        const revisionId = this.d.db.transaction(() => {
          const id = this.insertRevision(versionId, 'analysis', facts, insights, confirmations, row.source_text, new Set(), null);
          this.d.db.run("UPDATE profile_versions SET status = 'ready', analyzed_at = ?, analysis_error = NULL WHERE id = ?", new Date().toISOString(), versionId);
          this.d.settings.setActiveProfileVersion(versionId);
          return id;
        });
        return { versionId, revisionId };
      },
      ({ ok, error }) => {
        if (ok) return;
        const hasRevision = this.latestRevisionRow(versionId) !== undefined;
        this.d.db.run(
          'UPDATE profile_versions SET status = ?, analysis_error = ? WHERE id = ?',
          hasRevision ? 'ready' : 'failed',
          toJson(toStoredError(error)),
          versionId,
        );
      },
    );
  }

  /** Confirmations are facts about the person, so they follow them to a new resume version. */
  private carriedConfirmations(forVersionId: string): Confirmation[] {
    const ownLatest = this.latestRevisionRow(forVersionId);
    if (ownLatest) return fromJson<Confirmation[]>(ownLatest.confirmations);
    const activeId = this.d.settings.get().activeProfileVersionId;
    if (!activeId || activeId === forVersionId) return [];
    const prev = this.latestRevisionRow(activeId);
    return prev ? fromJson<Confirmation[]>(prev.confirmations) : [];
  }

  private insertRevision(
    versionId: string,
    kind: RevisionView['kind'],
    facts: ProfileFacts,
    insights: ProfileInsights | null,
    confirmations: Confirmation[],
    sourceText: string,
    userEditedRefs: Set<string>,
    note: string | null,
  ): string {
    const id = randomUUID();
    const prev = this.latestRevisionRow(versionId);
    // Edited refs accumulate: once the user has vouched for an item it stays vouched for.
    const carriedEdited = prev ? new Set<string>((fromJson<ProfileVerification & { userEditedRefs?: string[] }>(prev.verification).userEditedRefs ?? [])) : new Set<string>();
    for (const r of userEditedRefs) carriedEdited.add(r);
    const verification = { ...verifyFacts(facts, sourceText, { userEditedRefs: carriedEdited, confirmations }), userEditedRefs: [...carriedEdited] };
    const computed = computeProfile(facts, confirmations);
    const next = (this.d.db.get<{ n: number | null }>('SELECT MAX(revision_no) AS n FROM profile_revisions WHERE version_id = ?', versionId)?.n ?? 0) + 1;
    this.d.db.run(
      `INSERT INTO profile_revisions (id, version_id, revision_no, kind, facts, insights, confirmations, verification, computed, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      versionId,
      next,
      kind,
      toJson(facts),
      insights ? toJson(insights) : null,
      toJson(confirmations),
      toJson(verification),
      toJson(computed),
      note,
      new Date().toISOString(),
    );
    return id;
  }

  /* ------------------------------- edits -------------------------------- */

  update(patch: ProfileUpdate): ProfileView {
    const versionId = this.requireActiveReadyVersion();
    const row = this.versionRow(versionId);
    const latest = this.latestRevisionRow(versionId)!;
    const prevFacts = upgradeFacts(fromJson<ProfileFacts>(latest.facts));
    let confirmations = patch.confirmations ? normalizeConfirmations(patch.confirmations) : fromJson<Confirmation[]>(latest.confirmations);
    let facts = patch.facts ? sanitizeFacts(patch.facts) : prevFacts;
    facts = dropDanglingRefs(facts, confirmations);
    const edited = patch.facts ? changedRefs(prevFacts, facts) : new Set<string>();
    const insights = fromJsonOrNull<ProfileInsights>(latest.insights);
    confirmations = normalizeConfirmations(confirmations);
    this.insertRevision(versionId, 'edit', facts, insights ? sanitizeInsights(insights, definedRefs(facts, confirmations)) : null, confirmations, row.source_text, edited, patch.note ?? null);
    return this.view(versionId)!;
  }

  /**
   * Record answers the user gave to clarification questions as profile
   * confirmations (new revision). Same concept answered again replaces the old answer.
   */
  recordConfirmations(entries: Array<Pick<Confirmation, 'conceptKey' | 'label' | 'status' | 'years' | 'details'>>): RevisionView {
    const versionId = this.requireActiveReadyVersion();
    const row = this.versionRow(versionId);
    const latest = this.latestRevisionRow(versionId)!;
    const facts = upgradeFacts(fromJson<ProfileFacts>(latest.facts));
    const insights = fromJsonOrNull<ProfileInsights>(latest.insights);
    const current = fromJson<Confirmation[]>(latest.confirmations);
    const now = new Date().toISOString();
    for (const e of entries) {
      const key = normalizeConceptKey(e.conceptKey);
      const existing = current.find((c) => c.conceptKey === key);
      if (existing) {
        Object.assign(existing, { label: e.label, status: e.status, years: e.years, details: e.details, source: 'clarification', createdAt: now });
      } else {
        current.push({ id: '', conceptKey: key, label: e.label, status: e.status, years: e.years, details: e.details, source: 'clarification', createdAt: now });
      }
    }
    const confirmations = normalizeConfirmations(current);
    const id = this.insertRevision(versionId, 'clarification', facts, insights, confirmations, row.source_text, new Set(), 'Answers to clarification questions');
    return this.revisionView(this.d.db.get<RevisionRow>('SELECT * FROM profile_revisions WHERE id = ?', id)!);
  }

  /* ------------------------------ queries ------------------------------- */

  private versionRow(id: string): VersionRow {
    const row = this.d.db.get<VersionRow>('SELECT * FROM profile_versions WHERE id = ?', id);
    if (!row) throw notFound('That resume version');
    return row;
  }

  private latestRevisionRow(versionId: string): RevisionRow | undefined {
    return this.d.db.get<RevisionRow>('SELECT * FROM profile_revisions WHERE version_id = ? ORDER BY revision_no DESC LIMIT 1', versionId);
  }

  private requireActiveReadyVersion(): string {
    const id = this.d.settings.get().activeProfileVersionId;
    if (!id) throw new AppError('NO_PROFILE', 'Upload and analyse your resume first.', { status: 409 });
    const row = this.d.db.get<VersionRow>('SELECT * FROM profile_versions WHERE id = ?', id);
    if (!row || !this.latestRevisionRow(id)) {
      throw new AppError('PROFILE_NOT_READY', 'Your profile is not ready yet.', { status: 409, action: 'Wait for the analysis to finish.' });
    }
    return id;
  }

  private versionView(row: VersionRow): ProfileVersionView {
    return {
      id: row.id,
      versionNo: row.version_no,
      sourceKind: row.source_kind,
      sourceName: row.source_name,
      createdAt: row.created_at,
      analyzedAt: row.analyzed_at,
      status: row.status as VersionStatus,
      parse: fromJson<ParseReport>(row.parse_meta),
      error: fromJsonOrNull<StoredError>(row.analysis_error),
      isActive: this.d.settings.get().activeProfileVersionId === row.id,
      hasFile: row.resume_file_id !== null,
    };
  }

  private revisionView(row: RevisionRow): RevisionView {
    return {
      id: row.id,
      versionId: row.version_id,
      revisionNo: row.revision_no,
      kind: row.kind as RevisionView['kind'],
      createdAt: row.created_at,
      note: row.note,
    };
  }

  view(versionId: string): ProfileView | null {
    const row = this.d.db.get<VersionRow>('SELECT * FROM profile_versions WHERE id = ?', versionId);
    if (!row) return null;
    const rev = this.latestRevisionRow(versionId);
    const op = this.d.operations.findActive('profile.analyze', versionId);
    return {
      version: this.versionView(row),
      revision: rev ? this.revisionView(rev) : null,
      facts: rev ? upgradeFacts(fromJson<ProfileFacts>(rev.facts)) : null,
      insights: rev ? fromJsonOrNull<ProfileInsights>(rev.insights) : null,
      confirmations: rev ? fromJson<Confirmation[]>(rev.confirmations) : [],
      verification: rev ? fromJson<ProfileVerification>(rev.verification) : null,
      computed: rev ? fromJson<ProfileComputed>(rev.computed) : null,
      operation: op,
    };
  }

  active(): ProfileView | null {
    const id = this.d.settings.get().activeProfileVersionId;
    if (id) {
      const v = this.view(id);
      if (v) return v;
    }
    // No active pointer yet (e.g. first analysis still running): show the newest version.
    const newest = this.d.db.get<{ id: string }>('SELECT id FROM profile_versions ORDER BY version_no DESC LIMIT 1');
    return newest ? this.view(newest.id) : null;
  }

  listVersions(): ProfileVersionView[] {
    return this.d.db.all<VersionRow>('SELECT * FROM profile_versions ORDER BY version_no DESC').map((r) => this.versionView(r));
  }

  /** The exact profile state that analysis and tailoring will use. */
  snapshot(): ProfileSnapshot {
    const versionId = this.requireActiveReadyVersion();
    return this.snapshotOf(this.latestRevisionRow(versionId)!.id)!;
  }

  snapshotOf(revisionId: string): ProfileSnapshot | null {
    const rev = this.d.db.get<RevisionRow>('SELECT * FROM profile_revisions WHERE id = ?', revisionId);
    if (!rev) return null;
    const ver = this.versionRow(rev.version_id);
    return {
      versionId: ver.id,
      versionNo: ver.version_no,
      revisionId: rev.id,
      revisionNo: rev.revision_no,
      facts: upgradeFacts(fromJson<ProfileFacts>(rev.facts)),
      insights: fromJsonOrNull<ProfileInsights>(rev.insights),
      confirmations: fromJson<Confirmation[]>(rev.confirmations),
      computed: fromJson<ProfileComputed>(rev.computed),
      sourceText: ver.source_text,
    };
  }

  summary(): {
    hasProfile: boolean;
    ready: boolean;
    versionId: string | null;
    versionNo: number | null;
    revisionNo: number | null;
    name: string | null;
    headline: string | null;
    status: VersionStatus | null;
  } {
    const v = this.active();
    return {
      hasProfile: v !== null,
      ready: v?.facts != null,
      versionId: v?.version.id ?? null,
      versionNo: v?.version.versionNo ?? null,
      revisionNo: v?.revision?.revisionNo ?? null,
      name: v?.facts?.contact.fullName ?? null,
      headline: v?.facts?.contact.headline ?? v?.computed?.currentRole?.title ?? null,
      status: v?.version.status ?? null,
    };
  }

  activate(versionId: string): ProfileView {
    const row = this.versionRow(versionId);
    if (!this.latestRevisionRow(row.id)) {
      throw new AppError('PROFILE_NOT_READY', 'That version has not been analysed yet.', { status: 409, action: 'Analyse it first.' });
    }
    this.d.settings.setActiveProfileVersion(row.id);
    return this.view(row.id)!;
  }

  resumeFile(versionId: string): { data: Buffer; name: string; mime: string } {
    const row = this.versionRow(versionId);
    if (!row.resume_file_id) throw notFound('The original file for this version');
    const file = this.d.db.get<{ stored_name: string; original_name: string; mime: string }>(
      'SELECT stored_name, original_name, mime FROM resume_files WHERE id = ?',
      row.resume_file_id,
    );
    if (!file) throw notFound('The original file for this version');
    return { data: readStoredFile(this.d.uploadsDir, file.stored_name), name: file.original_name, mime: file.mime };
  }

  deleteVersion(versionId: string): void {
    const row = this.versionRow(versionId);
    if (this.d.operations.findActive('profile.analyze', versionId)) {
      throw new AppError('BUSY', 'This version is being analysed. Cancel the analysis first.', { status: 409 });
    }
    const file = row.resume_file_id
      ? this.d.db.get<{ stored_name: string | null }>('SELECT stored_name FROM resume_files WHERE id = ?', row.resume_file_id)
      : undefined;
    this.d.db.transaction(() => {
      this.d.db.run('DELETE FROM profile_versions WHERE id = ?', versionId);
      if (row.resume_file_id) this.d.db.run('DELETE FROM resume_files WHERE id = ?', row.resume_file_id);
      if (this.d.settings.get().activeProfileVersionId === versionId) {
        const fallback = this.d.db.get<{ id: string }>(
          "SELECT v.id FROM profile_versions v WHERE v.status = 'ready' ORDER BY v.version_no DESC LIMIT 1",
        );
        this.d.settings.setActiveProfileVersion(fallback?.id ?? null);
      }
    });
    if (file?.stored_name) removeStoredFile(this.d.uploadsDir, file.stored_name);
    this.d.db.checkpoint();
  }
}

/**
 * Bring facts stored by an older version up to the current shape (fields
 * added later default to null), so edits of old profiles still validate.
 */
export function upgradeFacts(raw: ProfileFacts): ProfileFacts {
  return {
    ...raw,
    education: raw.education.map((d) => ({ ...d, location: d.location ?? null })),
  };
}

function sanitizeInsights(insights: ProfileInsights, refs: Set<string>): ProfileInsights {
  const keep = (list: string[]): string[] => list.filter((r) => refs.has(r));
  const prose = <T extends Record<string, unknown>>(o: T, keys: Array<keyof T>): T => {
    const out = { ...o };
    for (const k of keys) if (typeof out[k] === 'string') (out[k] as unknown) = stripRefs(out[k] as string);
    return out;
  };
  return {
    ...insights,
    overview: stripRefs(insights.overview),
    strengths: insights.strengths.map((x) => prose(x, ['detail'])),
    improvementAreas: insights.improvementAreas.map((x) => prose(x, ['detail'])),
    ambiguities: insights.ambiguities.map((x) => prose(x, ['detail', 'question'])),
    resumeQuality: { summary: stripRefs(insights.resumeQuality.summary), issues: insights.resumeQuality.issues.map((x) => prose(x, ['issue', 'suggestion'])) },
    industries: insights.industries.map((i) => ({ ...i, evidenceRefs: keep(i.evidenceRefs) })),
    domainKnowledge: insights.domainKnowledge.map((i) => ({ ...i, evidenceRefs: keep(i.evidenceRefs) })),
    softSkillEvidence: insights.softSkillEvidence.map((i) => ({ ...i, evidenceRefs: keep(i.evidenceRefs) })),
    achievements: insights.achievements.filter((a) => refs.has(a.evidenceRef)),
    transferableSkills: insights.transferableSkills.map((i) => ({ ...i, evidenceRefs: keep(i.evidenceRefs) })),
  };
}

/** Assign stable U-ids, normalise concept keys and drop duplicates (latest wins). */
export function normalizeConfirmations(list: Confirmation[]): Confirmation[] {
  const byKey = new Map<string, Confirmation>();
  for (const c of list) {
    const key = normalizeConceptKey(c.conceptKey || c.label);
    if (!key) continue;
    byKey.set(key, { ...c, conceptKey: key });
  }
  const used = new Set<number>();
  const out = [...byKey.values()];
  for (const c of out) {
    const m = /^U(\d+)$/.exec(c.id);
    if (m && !used.has(Number(m[1]))) used.add(Number(m[1]));
    else c.id = '';
  }
  let next = 1;
  for (const c of out) {
    if (c.id) continue;
    while (used.has(next)) next++;
    c.id = `U${next}`;
    used.add(next);
  }
  return out;
}

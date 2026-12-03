import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { METHODOLOGY_VERSION, type ClarificationAnswer, type GapResult } from '../../shared/gap.ts';
import { mustHaveOutlook, type Grade, type MustHaveOutlook } from '../../shared/screening.ts';
import {
  ImportanceEnum,
  JobDetailsSchema,
  JobExtractionSchema,
  MatchResultSchema,
  RequirementCategoryEnum,
  type JobDetails,
  type JobExtraction,
  type MatchResult,
  type NormalizedRequirement,
} from '../../shared/job.ts';
import type { AiProvider } from '../ai/types.ts';
import { AppError, notFound, type StoredError, toStoredError } from '../errors.ts';
import { computeGap, type FittingAnswer, type GapInput } from '../gap/engine.ts';
import { isPersonalGate, normalizeRequirements } from '../gap/normalize.ts';
import type { ProfileFacts } from '../../shared/profile.ts';
import type { ProfileService, ProfileSnapshot } from '../profile/service.ts';
import { citableTexts, definedRefs } from '../profile/verify.ts';
import type { OperationRunner, OperationView } from '../services/operations.ts';
import type { SettingsService } from '../services/settings.ts';
import { fromJson, fromJsonOrNull, toJson, type Database } from '../storage/db.ts';
import { sha256 } from '../storage/files.ts';
import { normalizeConceptKey, termIndex } from '../text/concepts.ts';
import { SourceIndex, stripRefs } from '../text/match.ts';
import { JOB_EXTRACT_SYSTEM, MATCH_SYSTEM, jobExtractPrompt, matchPrompt } from './prompts.ts';

export const MAX_JOB_CHARS = 60_000;
export const MIN_JOB_CHARS = 200;

export interface RetrievalMeta {
  method: string;
  finalUrl: string | null;
  fetchedAt: string;
  warnings: string[];
}

export interface StoredMatch extends MatchResult {
  profileRevisionId: string;
  factsHash: string;
  matchedAt: string;
  model: string | null;
}

export interface FittingView {
  id: string;
  status: 'analyzing' | 'ready' | 'failed';
  source: 'url' | 'text' | 'manual';
  jobUrl: string | null;
  jobText: string;
  retrieval: RetrievalMeta | null;
  job: JobDetails | null;
  requirements: NormalizedRequirement[] | null;
  match: StoredMatch | null;
  answers: FittingAnswer[];
  gap: GapResult | null;
  /** The same gap read must-haves first, the way big-company screeners do. */
  outlook: MustHaveOutlook | null;
  stale: boolean;
  unassessed: string[];
  operation: OperationView | null;
  /** An in-flight tailoring run for this job, if any. */
  generation: OperationView | null;
  /** Why the last tailoring run stopped, when it did not finish and no suit has been made since. */
  generationFailure: StoredError | null;
  lastError: StoredError | null;
  applications: Array<{ id: string; createdAt: string }>;
  createdAt: string;
  updatedAt: string;
}

export interface FittingSummary {
  id: string;
  status: FittingView['status'];
  company: string | null;
  title: string | null;
  jobUrl: string | null;
  score: number | null;
  decision: GapResult['decision'] | null;
  /** The best grade a resume can reach on a must-have-first screener. */
  bestGrade: Grade | null;
  applicationCount: number;
  analyzing: boolean;
  /** A suit is being tailored for this job right now. */
  generating: boolean;
  createdAt: string;
  updatedAt: string;
}

interface FittingRow {
  id: string;
  status: string;
  source: string;
  job_url: string | null;
  retrieval: string | null;
  job_text: string;
  job_text_sha256: string;
  job: string | null;
  requirements: string | null;
  match: string | null;
  answers: string;
  gap: string | null;
  profile_revision_id: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export const CreateFittingSchema = z.discriminatedUnion('source', [
  z.object({
    source: z.literal('url'),
    url: z.string().url().max(2048),
    text: z.string().min(1).max(MAX_JOB_CHARS),
    retrieval: z
      .object({ method: z.string().max(40), finalUrl: z.string().max(2048).nullable(), fetchedAt: z.string().max(40), warnings: z.array(z.string().max(300)).max(10) })
      .nullable()
      .optional(),
  }),
  z.object({
    source: z.literal('text'),
    text: z.string().min(1).max(MAX_JOB_CHARS),
    url: z.string().url().max(2048).nullable().optional(),
  }),
  z.object({
    source: z.literal('manual'),
    company: z.string().min(1).max(200),
    title: z.string().min(1).max(200),
    requirements: z.string().max(20_000).nullable().optional(),
    url: z.string().url().max(2048).nullable().optional(),
  }),
]);
export type CreateFittingInput = z.infer<typeof CreateFittingSchema>;

const EditableRequirementSchema = z.object({
  id: z.string().max(16).nullable(),
  text: z.string().min(2).max(300),
  category: RequirementCategoryEnum,
  importance: ImportanceEnum,
  hardPrerequisite: z.boolean(),
  yearsRequired: z.number().min(0).max(40).nullable(),
});

export const UpdateFittingSchema = z
  .object({
    job: JobDetailsSchema.optional(),
    requirements: z.array(EditableRequirementSchema).max(60).optional(),
  })
  .strict();
export type UpdateFittingInput = z.infer<typeof UpdateFittingSchema>;

export const ANALYZE_STAGES = [
  { key: 'extract', label: 'Reading the job requirements' },
  { key: 'match', label: 'Measuring you against each requirement' },
  { key: 'score', label: 'Calculating the gap' },
];
const REMATCH_STAGES = ANALYZE_STAGES.slice(1);

export interface FittingServiceDeps {
  db: Database;
  ai: AiProvider;
  settings: SettingsService;
  operations: OperationRunner;
  profiles: ProfileService;
}

/** Drop requirements whose quoted source is not in the posting (guards against invented requirements). */
export function verifyExtraction(extraction: JobExtraction, jobText: string): { extraction: JobExtraction; dropped: string[] } {
  const index = new SourceIndex(jobText);
  const kept = [];
  const dropped: string[] = [];
  for (const r of extraction.requirements) {
    const quote = r.sourceQuote.trim();
    const supported = quote.length > 0 && (index.containsPhrase(quote) || index.bigramCoverage(quote) >= 0.6 || index.supports(r.text, 0.7));
    if (supported) kept.push(r);
    else dropped.push(r.text);
  }
  const warnings = [...extraction.extractionWarnings];
  if (dropped.length) warnings.push(`${dropped.length} extracted requirement(s) could not be matched to the posting text and were left out.`);
  return { extraction: { ...extraction, requirements: kept, extractionWarnings: warnings.slice(0, 10) }, dropped };
}

/**
 * What the scoring engine checks the AI's evidence against: the date span of
 * each role (to measure the years cited evidence covers) and what the profile
 * mentions anywhere versus in described work.
 */
export function roleSpansOf(facts: ProfileFacts, now = new Date()): NonNullable<GapInput['roleSpans']> {
  const roleSpans: NonNullable<GapInput['roleSpans']> = {};
  for (const e of facts.experience) {
    if (!e.start?.year) continue;
    const start = e.start.year * 12 + ((e.start.month ?? 7) - 1);
    const end = e.isCurrent ? now.getUTCFullYear() * 12 + now.getUTCMonth() : e.end?.year ? e.end.year * 12 + ((e.end.month ?? 7) - 1) : null;
    if (end !== null && end >= start) roleSpans[e.id] = { start, end };
  }
  return roleSpans;
}

export function scoringContext(p: ProfileSnapshot, now = new Date()): Pick<GapInput, 'roleSpans' | 'terms'> {
  const roleSpans = roleSpansOf(p.facts, now);
  const held = p.confirmations.filter((c) => c.status !== 'denied');
  const work = [...citableTexts(p.facts, held).values()];
  return {
    roleSpans,
    terms: {
      all: termIndex([p.sourceText, p.facts.summary ?? '', p.facts.contact.headline ?? '', ...p.facts.skills.map((s) => s.name), ...work]),
      work: termIndex(work),
      listedOnly: new Set(p.facts.skills.filter((s) => s.evidenceLevel === 'mentioned').map((s) => normalizeConceptKey(s.conceptKey || s.name))),
    },
  };
}

/** Canonical facts: key order is stable and a null field equals an absent one (schema upgrades add nulls). */
const canonicalFacts = (p: ProfileSnapshot): string => JSON.stringify(p.facts, (_k, v: unknown) => (v === null ? undefined : v));
const factsHash = (p: ProfileSnapshot): string => sha256(canonicalFacts(p));

function cleanMatch(m: MatchResult): MatchResult {
  return {
    assessments: m.assessments.map((a) => ({ ...a, evidenceSummary: stripRefs(a.evidenceSummary), clarifyingQuestion: a.clarifyingQuestion ? stripRefs(a.clarifyingQuestion) : null })),
    recommendations: m.recommendations.map((r) => ({
      ...r,
      whyItMatters: stripRefs(r.whyItMatters),
      action: stripRefs(r.action),
      practiceProject: r.practiceProject ? stripRefs(r.practiceProject) : null,
      evidenceToProduce: stripRefs(r.evidenceToProduce),
    })),
    fitNarrative: stripRefs(m.fitNarrative),
  };
}

export class FittingService {
  private readonly d: FittingServiceDeps;
  constructor(deps: FittingServiceDeps) {
    this.d = deps;
  }

  private row(id: string): FittingRow {
    const row = this.d.db.get<FittingRow>('SELECT * FROM fittings WHERE id = ?', id);
    if (!row) throw notFound('That job analysis');
    return row;
  }

  /* ------------------------------- create ------------------------------- */

  create(input: CreateFittingInput): { fitting: FittingView; operation: OperationView } {
    if (!this.d.profiles.summary().ready) {
      throw new AppError('NO_PROFILE', 'Upload and analyse your resume before tailoring a suit.', { status: 409 });
    }
    let text: string;
    let url: string | null = null;
    let retrieval: RetrievalMeta | null = null;
    if (input.source === 'manual') {
      const reqs = input.requirements?.trim();
      text = [`Company: ${input.company.trim()}`, `Job title: ${input.title.trim()}`, '', reqs ? `Requirements:\n${reqs}` : 'No requirements were provided.'].join('\n');
      url = input.url ?? null;
    } else {
      text = input.text.replace(/\r\n?/g, '\n').trim();
      url = input.url ?? null;
      if (input.source === 'url') retrieval = input.retrieval ?? null;
      if (text.length < MIN_JOB_CHARS) {
        throw new AppError('JOB_TOO_SHORT', 'That job description is too short to analyse.', {
          status: 422,
          action: 'Paste the full posting, including responsibilities and requirements.',
        });
      }
    }
    const id = randomUUID();
    const now = new Date().toISOString();
    this.d.db.run(
      `INSERT INTO fittings (id, status, source, job_url, retrieval, job_text, job_text_sha256, answers, created_at, updated_at)
       VALUES (?, 'analyzing', ?, ?, ?, ?, ?, '[]', ?, ?)`,
      id,
      input.source,
      url,
      retrieval ? toJson(retrieval) : null,
      text,
      sha256(text),
      now,
      now,
    );
    const hints =
      input.source === 'manual' ? { url, company: input.company, title: input.title } : { url, company: null, title: null };
    const operation = this.startAnalysis(id, hints);
    return { fitting: this.view(id), operation };
  }

  private startAnalysis(id: string, hints: { url: string | null; company: string | null; title: string | null }): OperationView {
    const settings = this.d.settings.get();
    return this.d.operations.start(
      'fitting.analyze',
      id,
      ANALYZE_STAGES,
      async (op) => {
        const row = this.row(id);
        op.stage('extract');
        const res = await this.d.ai.generate({
          task: 'job.extract',
          system: JOB_EXTRACT_SYSTEM,
          prompt: jobExtractPrompt(row.job_text, hints),
          schema: JobExtractionSchema,
          model: settings.model,
          effort: settings.effort,
          timeoutMs: 5 * 60_000,
          signal: op.signal,
          operationId: op.id,
        });
        const { extraction } = verifyExtraction(res.data, row.job_text);
        const details: JobDetails = {
          company: extraction.company ?? hints.company,
          title: extraction.title ?? hints.title,
          location: extraction.location,
          workArrangement: extraction.workArrangement,
          employmentType: extraction.employmentType,
          seniority: extraction.seniority,
          summary: extraction.summary,
          responsibilities: extraction.responsibilities,
          applicationInstructions: extraction.applicationInstructions,
          compensation: extraction.compensation,
          companyFacts: extraction.companyFacts,
          extractionWarnings: extraction.extractionWarnings,
        };
        const requirements = normalizeRequirements(extraction.requirements);
        this.d.db.run(
          'UPDATE fittings SET job = ?, requirements = ?, match = NULL, gap = NULL, updated_at = ? WHERE id = ?',
          toJson(details),
          toJson(requirements),
          new Date().toISOString(),
          id,
        );
        await this.matchAndScore(id, op);
        return { fittingId: id };
      },
      (outcome) => this.onSettled(id, outcome),
    );
  }

  private onSettled(id: string, { ok, error }: { ok: boolean; error: unknown }): void {
    const exists = this.d.db.get<{ id: string; match: string | null }>('SELECT id, match FROM fittings WHERE id = ?', id);
    if (!exists) return;
    if (ok) {
      this.d.db.run("UPDATE fittings SET status = 'ready', last_error = NULL, updated_at = ? WHERE id = ?", new Date().toISOString(), id);
      return;
    }
    // Keep a previous successful analysis usable if a re-measure fails.
    this.d.db.run(
      'UPDATE fittings SET status = ?, last_error = ?, updated_at = ? WHERE id = ?',
      exists.match ? 'ready' : 'failed',
      toJson(toStoredError(error)),
      new Date().toISOString(),
      id,
    );
  }

  private async matchAndScore(id: string, op: { stage(key: string): void; signal: AbortSignal; id: string }): Promise<void> {
    const settings = this.d.settings.get();
    const row = this.row(id);
    const details = fromJson<JobDetails>(row.job);
    const requirements = fromJson<NormalizedRequirement[]>(row.requirements);
    const profile = this.d.profiles.snapshot();
    op.stage('match');
    let match: StoredMatch;
    if (requirements.length === 0) {
      match = {
        assessments: [],
        recommendations: [],
        fitNarrative: 'No requirements were found in this posting, so fit could not be measured.',
        profileRevisionId: profile.revisionId,
        factsHash: factsHash(profile),
        matchedAt: new Date().toISOString(),
        model: null,
      };
    } else {
      const res = await this.d.ai.generate({
        task: 'job.match',
        system: MATCH_SYSTEM,
        prompt: matchPrompt(details, requirements, profile),
        schema: MatchResultSchema,
        model: settings.model,
        effort: settings.effort,
        timeoutMs: 6 * 60_000,
        signal: op.signal,
        operationId: op.id,
      });
      const ids = new Set(requirements.map((r) => r.id));
      const clean = cleanMatch(res.data);
      match = {
        assessments: clean.assessments.filter((a) => ids.has(a.requirementId)),
        recommendations: clean.recommendations.filter((r) => ids.has(r.requirementId)),
        fitNarrative: clean.fitNarrative,
        profileRevisionId: profile.revisionId,
        factsHash: factsHash(profile),
        matchedAt: new Date().toISOString(),
        model: res.meta.model,
      };
    }
    op.stage('score');
    this.d.db.run('UPDATE fittings SET match = ?, profile_revision_id = ?, updated_at = ? WHERE id = ?', toJson(match), profile.revisionId, new Date().toISOString(), id);
    this.persistGap(id);
  }

  /* ------------------------------ re-measure ----------------------------- */

  rematch(id: string): OperationView {
    const row = this.row(id);
    if (!row.requirements || !row.job) {
      throw new AppError('NOT_READY', 'This job has not been read yet.', { status: 409, action: 'Run the analysis again.' });
    }
    return this.d.operations.start(
      'fitting.rematch',
      id,
      REMATCH_STAGES,
      async (op) => {
        this.d.db.run("UPDATE fittings SET status = 'analyzing', updated_at = ? WHERE id = ?", new Date().toISOString(), id);
        await this.matchAndScore(id, op);
        return { fittingId: id };
      },
      (outcome) => this.onSettled(id, outcome),
    );
  }

  retryAnalysis(id: string): OperationView {
    const row = this.row(id);
    if (row.requirements && row.job) return this.rematch(id);
    this.d.db.run("UPDATE fittings SET status = 'analyzing', last_error = NULL, updated_at = ? WHERE id = ?", new Date().toISOString(), id);
    return this.startAnalysis(id, { url: row.job_url, company: null, title: null });
  }

  /* ------------------------------- scoring ------------------------------- */

  /** Compute the gap from stored assessments + the current profile confirmations and threshold. */
  computeGapFor(row: FittingRow): GapResult | null {
    if (!row.requirements) return null;
    const requirements = fromJson<NormalizedRequirement[]>(row.requirements);
    const match = fromJsonOrNull<StoredMatch>(row.match);
    if (!match) return null;
    const current = this.d.profiles.summary().ready ? this.d.profiles.snapshot() : null;
    const basis = this.d.profiles.snapshotOf(match.profileRevisionId) ?? current;
    if (!basis) return null;
    const confirmations = current?.confirmations ?? basis.confirmations;
    return computeGap({
      requirements,
      assessments: match.assessments,
      confirmations,
      answers: fromJson<FittingAnswer[]>(row.answers),
      validRefs: definedRefs(basis.facts, confirmations),
      totalYearsExperience: basis.computed.totalYearsExperience,
      threshold: this.d.settings.get().gapThreshold,
      ...scoringContext({ ...basis, confirmations }),
    });
  }

  private persistGap(id: string): GapResult | null {
    const gap = this.computeGapFor(this.row(id));
    this.d.db.run('UPDATE fittings SET gap = ?, updated_at = ? WHERE id = ?', gap ? toJson(gap) : null, new Date().toISOString(), id);
    return gap;
  }

  /* ------------------------------ user input ----------------------------- */

  answer(id: string, answers: ClarificationAnswer[]): FittingView {
    const row = this.row(id);
    if (this.d.operations.findActive('fitting.analyze', id) || this.d.operations.findActive('fitting.rematch', id)) {
      throw new AppError('BUSY', 'Wait for the analysis to finish before answering.', { status: 409 });
    }
    const requirements = fromJsonOrNull<NormalizedRequirement[]>(row.requirements) ?? [];
    const byId = new Map(requirements.map((r) => [r.id, r]));
    const stored = fromJson<FittingAnswer[]>(row.answers).filter((a) => !answers.some((n) => n.requirementId === a.requirementId));
    const confirmations: Parameters<ProfileService['recordConfirmations']>[0] = [];
    const now = new Date().toISOString();
    for (const a of answers) {
      const r = byId.get(a.requirementId);
      if (!r) throw new AppError('INVALID_REQUEST', `Unknown requirement ${a.requirementId}.`, { status: 400 });
      const details = a.details?.trim() ? a.details.trim() : null;
      stored.push({ requirementId: a.requirementId, answer: a.answer, years: a.years ?? null, details, answeredAt: now });
      if (a.answer !== 'skip') {
        confirmations.push({
          conceptKey: r.conceptKey,
          label: r.text,
          status: a.answer === 'yes' ? 'confirmed' : a.answer === 'some' ? 'limited' : 'denied',
          years: a.years ?? null,
          details,
        });
      }
    }
    // Answers are facts about the person: keep them in the profile for future applications.
    if (confirmations.length) this.d.profiles.recordConfirmations(confirmations);
    this.d.db.run('UPDATE fittings SET answers = ?, updated_at = ? WHERE id = ?', toJson(stored), now, id);
    // Saved answers can move other jobs' scores too; keep every stored score current.
    if (confirmations.length) this.rescoreAll();
    else this.persistGap(id);
    return this.view(id);
  }

  update(id: string, input: UpdateFittingInput): FittingView {
    const row = this.row(id);
    if (this.d.operations.findActive('fitting.analyze', id) || this.d.operations.findActive('fitting.rematch', id)) {
      throw new AppError('BUSY', 'Wait for the analysis to finish before editing.', { status: 409 });
    }
    const now = new Date().toISOString();
    if (input.job) this.d.db.run('UPDATE fittings SET job = ?, updated_at = ? WHERE id = ?', toJson(input.job), now, id);
    if (input.requirements) {
      const previous = fromJsonOrNull<NormalizedRequirement[]>(row.requirements) ?? [];
      const prevById = new Map(previous.map((r) => [r.id, r]));
      const answers = fromJson<FittingAnswer[]>(row.answers);
      // New ids never reuse one that answers or assessments still refer to.
      const usedIds = [...previous.flatMap((r) => [r.id, ...r.mergedFrom]), ...answers.map((a) => a.requirementId), ...(fromJsonOrNull<StoredMatch>(row.match)?.assessments.map((a) => a.requirementId) ?? [])];
      let maxN = usedIds.reduce((m, id) => Math.max(m, Number(/^R(\d+)$/.exec(id)?.[1] ?? 0)), 0);
      const changedText = new Set<string>();
      const next: NormalizedRequirement[] = input.requirements.map((e) => {
        const prev = e.id ? prevById.get(e.id) : undefined;
        if (!prev) {
          maxN++;
          const newId = `R${maxN}`;
          changedText.add(newId);
          return {
            id: newId,
            text: e.text.trim(),
            sourceQuote: e.text.trim(),
            category: e.category,
            importance: e.importance,
            hardPrerequisite: e.hardPrerequisite,
            conceptKey: normalizeConceptKey(e.text),
            group: null,
            yearsRequired: e.yearsRequired,
            emphasis: 1,
            mergedFrom: [],
            userEdited: true,
          };
        }
        const textChanged = prev.text !== e.text.trim();
        if (textChanged) changedText.add(prev.id);
        const edited =
          textChanged ||
          prev.category !== e.category ||
          prev.importance !== e.importance ||
          prev.hardPrerequisite !== e.hardPrerequisite ||
          prev.yearsRequired !== e.yearsRequired;
        return {
          ...prev,
          text: e.text.trim(),
          category: e.category,
          importance: e.importance,
          hardPrerequisite: e.hardPrerequisite,
          yearsRequired: e.yearsRequired,
          conceptKey: textChanged ? normalizeConceptKey(e.text) : prev.conceptKey,
          userEdited: prev.userEdited || edited,
        };
      });
      // Changed or new wording invalidates the old assessment of that item.
      const match = fromJsonOrNull<StoredMatch>(row.match);
      if (match) {
        match.assessments = match.assessments.filter((a) => !changedText.has(a.requirementId) && next.some((r) => r.id === a.requirementId));
        match.recommendations = match.recommendations.filter((r) => next.some((n) => n.id === r.requirementId));
      }
      // An answer belongs to the wording it answered: drop answers to removed or reworded requirements.
      const kept = answers.filter((a) => next.some((r) => r.id === a.requirementId) && !changedText.has(a.requirementId));
      this.d.db.run(
        'UPDATE fittings SET requirements = ?, match = ?, answers = ?, updated_at = ? WHERE id = ?',
        toJson(next),
        match ? toJson(match) : null,
        toJson(kept),
        now,
        id,
      );
    }
    this.persistGap(id);
    return this.view(id);
  }

  /* -------------------------------- reads -------------------------------- */

  private outlookOf(gap: GapResult, requirements: NormalizedRequirement[], profile: ProfileSnapshot | null): MustHaveOutlook {
    return mustHaveOutlook(gap, {
      formOnly: new Set(requirements.filter((r) => isPersonalGate(r)).map((r) => r.id)),
      confirmations: profile?.confirmations ?? [],
      careerYears: profile?.computed.totalYearsExperience ?? null,
    });
  }

  view(id: string): FittingView {
    const row = this.row(id);
    const requirements = fromJsonOrNull<NormalizedRequirement[]>(row.requirements);
    const match = fromJsonOrNull<StoredMatch>(row.match);
    const op = this.d.operations.findActive('fitting.analyze', id) ?? this.d.operations.findActive('fitting.rematch', id);
    let stale = false;
    if (match && this.d.profiles.summary().ready) {
      // Compare what the match was measured against with today's profile (both upgraded on read).
      const basis = this.d.profiles.snapshotOf(match.profileRevisionId);
      stale = !basis || canonicalFacts(basis) !== canonicalFacts(this.d.profiles.snapshot());
    }
    const assessed = new Set(match?.assessments.map((a) => a.requirementId) ?? []);
    const gap = this.computeGapFor(row);
    const profile = gap && this.d.profiles.summary().ready ? this.d.profiles.snapshot() : null;
    const apps = this.d.db.all<{ id: string; created_at: string }>('SELECT id, created_at FROM applications WHERE fitting_id = ? ORDER BY created_at DESC', id);
    // A run that stopped is worth saying until a later one succeeds, even if nobody was watching when it happened.
    const lastRun = this.d.operations.latestOf('suit.generate', id);
    const stopped = lastRun && (lastRun.status === 'failed' || lastRun.status === 'interrupted') && !apps.some((a) => a.created_at > lastRun.createdAt);
    return {
      id: row.id,
      status: op ? 'analyzing' : (row.status as FittingView['status']),
      source: row.source as FittingView['source'],
      jobUrl: row.job_url,
      jobText: row.job_text,
      retrieval: fromJsonOrNull<RetrievalMeta>(row.retrieval),
      job: fromJsonOrNull<JobDetails>(row.job),
      requirements,
      match,
      answers: fromJson<FittingAnswer[]>(row.answers),
      gap,
      outlook: gap && requirements ? this.outlookOf(gap, requirements, profile) : null,
      stale,
      unassessed: match && requirements ? requirements.filter((r) => !assessed.has(r.id)).map((r) => r.id) : [],
      operation: op,
      generation: this.d.operations.findActive('suit.generate', id),
      generationFailure: stopped ? lastRun.error : null,
      lastError: fromJsonOrNull<StoredError>(row.last_error),
      applications: apps.map((a) => ({ id: a.id, createdAt: a.created_at })),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  list(): FittingSummary[] {
    const rows = this.d.db.all<FittingRow & { app_count: number }>(
      `SELECT f.*, (SELECT COUNT(*) FROM applications a WHERE a.fitting_id = f.id) AS app_count
       FROM fittings f ORDER BY f.updated_at DESC LIMIT 100`,
    );
    const profile = this.d.profiles.summary().ready ? this.d.profiles.snapshot() : null;
    const active = this.d.operations.listActive();
    const busyWith = (id: string, ...kinds: string[]): boolean => active.some((op) => op.subjectId === id && kinds.includes(op.kind));
    return rows.map((r) => {
      const job = fromJsonOrNull<JobDetails>(r.job);
      const gap = fromJsonOrNull<GapResult>(r.gap);
      const requirements = fromJsonOrNull<NormalizedRequirement[]>(r.requirements);
      const analyzing = busyWith(r.id, 'fitting.analyze', 'fitting.rematch');
      return {
        id: r.id,
        status: analyzing ? 'analyzing' : (r.status as FittingView['status']),
        company: job?.company ?? null,
        title: job?.title ?? null,
        jobUrl: r.job_url,
        score: gap?.score ?? null,
        decision: gap?.decision ?? null,
        bestGrade: gap && requirements ? this.outlookOf(gap, requirements, profile).bestGrade : null,
        applicationCount: r.app_count,
        analyzing,
        generating: busyWith(r.id, 'suit.generate'),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      };
    });
  }

  /** After a scoring-method change, recompute stored gaps once so lists agree with the live view. */
  refreshOutdatedScores(): void {
    const rows = this.d.db.all<{ gap: string | null }>('SELECT gap FROM fittings WHERE match IS NOT NULL');
    if (rows.some((r) => fromJsonOrNull<GapResult>(r.gap)?.methodologyVersion !== METHODOLOGY_VERSION)) this.rescoreAll();
  }

  /** Recompute stored gaps (e.g. after the threshold setting changes). */
  rescoreAll(): void {
    for (const { id } of this.d.db.all<{ id: string }>('SELECT id FROM fittings WHERE match IS NOT NULL')) this.persistGap(id);
  }

  delete(id: string): void {
    this.row(id);
    // Whatever is still being done for this job stops with it, a suit being tailored included.
    for (const kind of ['fitting.analyze', 'fitting.rematch', 'suit.generate'] as const) {
      const op = this.d.operations.findActive(kind, id);
      if (op) this.d.operations.cancel(op.id);
    }
    this.d.db.run('DELETE FROM fittings WHERE id = ?', id);
    this.d.db.checkpoint();
  }

  rawRow(id: string): FittingRow {
    return this.row(id);
  }
}

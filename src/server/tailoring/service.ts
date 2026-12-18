import { randomUUID } from 'node:crypto';
import { TEMPLATE_IDS, type AnyDocument } from '../../shared/documents.ts';
import type { GapResult } from '../../shared/gap.ts';
import type { JobDetails, NormalizedRequirement } from '../../shared/job.ts';
import type { ScreeningReport } from '../../shared/screening.ts';
import { AuditOutputSchema, StrengthenOutputSchema, TailoringOutputSchema, keptKinds, type SuitContents, type ValidationCheck, type ValidationReport } from '../../shared/tailoring.ts';
import type { AiProvider, CallMeta } from '../ai/types.ts';
import { verifyExport } from '../documents/export-check.ts';
import { renderText } from '../documents/format.ts';
import { renderDocx } from '../documents/render-docx.ts';
import { renderPdf } from '../documents/render-pdf.ts';
import { getTemplate } from '../documents/templates.ts';
import { AppError } from '../errors.ts';
import { roleSpansOf, type FittingService, type StoredMatch } from '../jobs/fittings.ts';
import type { ProfileService, ProfileSnapshot } from '../profile/service.ts';
import { LAYOUT_VERSION } from '../applications/service.ts';
import { buildPanelReport, panelOnPdf, readResume, type PanelDeps } from '../screening/panel.ts';
import type { OperationRunner, OperationView } from '../services/operations.ts';
import type { SettingsService } from '../services/settings.ts';
import { toJson, type Database } from '../storage/db.ts';
import { newStoredName, removeStoredFile, sha256, writeStoredFile } from '../storage/files.ts';
import { applyEdits, assembleDraft, finishDraft, listDraft, orderBullets, orderSkills, type Draft } from './assemble.ts';
import { addPostingTerms, enforceUntilClean, findProblems, guardAuditEdits, mustHaveWeight, soleProofsLost, topThirdGaps, wordingGaps, listedOnlyRequirements, missingKeywords, unaddressedRequirements, unusedNumbers, type CheckContext, type EvidencedRequirement, type FixRecord } from './checks.ts';
import { fitResume, pageBudget, type FitOutcome } from './fit.ts';
import { AUDIT_SYSTEM, TAILOR_SYSTEM, auditPrompt, resumeBrief, tailorPrompt } from './prompts.ts';
import { STRENGTHEN_SYSTEM, applyStrengthening, holesToClose, strengthenPrompt } from './strengthen.ts';

export const GENERATE_STAGES = [
  { key: 'generate', label: 'Cutting the cloth: writing your resume and cover letter' },
  { key: 'strengthen', label: 'Reading it like a screener, then closing what it couldn’t see' },
  { key: 'audit', label: 'Independent fact-check of every claim' },
  { key: 'finish', label: 'Final checks, pressing PDF and Word files' },
  { key: 'panel', label: 'Final inspection: a blind read of the finished PDF' },
];

/**
 * The stages a run goes through. The letter is always written from a tailored
 * resume, so the writing and fact-check run for every kind; the screener's
 * reads are of the resume, so a letter on its own skips them.
 */
export function generateStages(contents: SuitContents): typeof GENERATE_STAGES {
  if (contents === 'both') return GENERATE_STAGES;
  if (contents === 'resume') {
    return GENERATE_STAGES.map((s) => (s.key === 'generate' ? { ...s, label: 'Cutting the cloth: writing your resume' } : s));
  }
  return GENERATE_STAGES.filter((s) => s.key !== 'strengthen' && s.key !== 'panel').map((s) =>
    s.key === 'generate' ? { ...s, label: 'Cutting the cloth: writing your cover letter from a tailored record' } : s,
  );
}

/** A problem's location ('resume.experience.0.bullets.1', 'cover.p2', 'cover') belongs to one of the documents. */
function inKept(location: string, kinds: ReadonlyArray<'resume' | 'cover_letter'>): boolean {
  return kinds.some((k) => location.startsWith(k === 'resume' ? 'resume' : 'cover'));
}

export interface TailoringServiceDeps {
  db: Database;
  ai: AiProvider;
  settings: SettingsService;
  operations: OperationRunner;
  profiles: ProfileService;
  fittings: FittingService;
  documentsDir: string;
}

function roleYears(snapshot: ProfileSnapshot, now: Date): number[] {
  const out: number[] = [];
  if (snapshot.computed.totalYearsExperience !== null) out.push(snapshot.computed.totalYearsExperience);
  for (const e of snapshot.facts.experience) {
    if (!e.start?.year) continue;
    const s = e.start.year * 12 + ((e.start.month ?? 7) - 1);
    const endYear = e.isCurrent ? now.getUTCFullYear() : e.end?.year;
    if (!endYear) continue;
    const eIdx = e.isCurrent ? now.getUTCFullYear() * 12 + now.getUTCMonth() : endYear * 12 + ((e.end?.month ?? 7) - 1);
    if (eIdx >= s) out.push((eIdx - s + 1) / 12);
  }
  return out;
}

const EVIDENCED = new Set(['demonstrated', 'user_confirmed', 'partial', 'user_limited']);

/** Requirements the fit analysis found evidence for, heaviest first. */
export function evidencedRequirements(gap: GapResult): EvidencedRequirement[] {
  return gap.requirements
    .filter((r) => EVIDENCED.has(r.status))
    .sort((a, b) => b.share - a.share)
    .map((r) => ({ id: r.requirementId, text: r.text, conceptKey: r.conceptKey, importance: r.importance, share: r.share, refs: r.evidenceRefs }));
}

/** Problems found in many places, sent to the editor as one note each (the note list is capped). */
const GROUPED: Record<string, string> = {
  em_dash: 'Em dashes at {locations}. Rewrite each sentence without one: a comma, a colon, parentheses or two sentences.',
  ai_tell: 'Machine-sounding wording at {locations} ({details}). Replace it with plain, specific words; say what was done.',
  repeated_opener: 'Bullets opening with the same verb at {locations}. Give each a different, precise verb.',
};
const STYLE = new Set(['weak_opener', 'first_person', 'duplicate', 'length', 'cliche', 'self_undermining', 'no_call_to_action', 'i_heavy', 'title_missing']);

/** What the automated checks found, phrased as notes for the editing pass: the posting's keywords and title first. */
export function editorNotes(draft: Draft, ctx: CheckContext): string[] {
  const notes: string[] = [];
  const problems = findProblems(draft, ctx);
  const inDocument = (loc: string): boolean => loc.startsWith('resume.') || /^cover(\.p\d+)?$/.test(loc);
  const grouped = new Map<string, Array<{ location: string; message: string }>>();
  const style: string[] = [];
  for (const p of problems) {
    if (!inDocument(p.location)) continue;
    if (GROUPED[p.kind]) grouped.set(p.kind, [...(grouped.get(p.kind) ?? []), p]);
    else if (STYLE.has(p.kind)) (p.kind === 'title_missing' ? notes : style).push(`${p.location}: ${p.message}`);
  }
  const bulletsCiting = (ref: string): string[] =>
    Object.entries(draft.provenance)
      .filter(([loc, refs]) => loc.startsWith('resume.') && refs.some((r) => r === ref || r.startsWith(`${ref}.`) || ref.startsWith(`${r}.`)))
      .map(([loc]) => loc);
  // A skill already on the page under a specific name gets the precise note below instead.
  const wording = wordingGaps(draft, ctx);
  const shownElsewhere = new Set(wording.filter((w) => w.shownAs).map((w) => w.requirementId));
  for (const m of missingKeywords(draft, ctx).filter((x) => !shownElsewhere.has(x.id))) {
    const where = [...new Set(m.refs.flatMap(bulletsCiting))].slice(0, 3);
    notes.push(
      `Missing keyword: the posting asks for “${m.text}” (${m.importance}, ${m.share}% of the weight) and the profile supports it (${m.refs.join(', ') || 'your answers'}), but the resume never names it.${where.length ? ` Bullets citing that evidence: ${where.join(', ')}.` : ''}`,
    );
  }
  const topGaps = topThirdGaps(draft, ctx);
  if (topGaps.length) {
    notes.push(
      `Top of the page: a recruiter's first seconds go to the headline and summary, and they never name ${topGaps.map((r) => `“${r.text}”`).join(', ')}, the heaviest must-haves the profile supports. Name them in the summary where they truly describe the person, in the posting's words.`,
    );
  }
  for (const m of listedOnlyRequirements(draft, ctx)) {
    const where = [...new Set(m.refs.flatMap(bulletsCiting))].slice(0, 3);
    notes.push(`Only listed: the posting requires “${m.text}” (${m.share}% of the weight) and the resume names it only in Skills. Show it in use.${where.length ? ` Bullets citing its evidence: ${where.join(', ')}.` : ''}`);
  }
  // Vocabulary mismatch is how keyword filters reject people who qualify: say it in the posting's words.
  const missingIds = new Set(missingKeywords(draft, ctx).map((m) => m.id));
  const evidence = new Map((ctx.evidenced ?? []).map((r) => [r.id, r.refs]));
  for (const w of wording.filter((g) => g.shownAs || !missingIds.has(g.requirementId)).slice(0, 6)) {
    if (w.shownAs) {
      notes.push(`Exact words: the posting says “${w.term}”. ${w.shownAs.location} shows ${w.shownAs.kind}, which is ${w.term}; name “${w.term}” there (for example “${w.shownAs.kind} (${w.term})”) so a keyword filter finds it.`);
    } else {
      const where = [...new Set((evidence.get(w.requirementId) ?? []).flatMap(bulletsCiting))].slice(0, 3);
      notes.push(`Exact words: the posting says “${w.term}” and the profile supports it, but the resume words it differently. Use “${w.term}” where it truly describes the work${where.length ? ` (bullets citing its evidence: ${where.join(', ')})` : ''}.`);
    }
  }
  for (const [kind, list] of grouped) {
    const locations = [...new Set(list.map((p) => p.location))].slice(0, 12).join(', ');
    const details = [...new Set(list.map((p) => /“([^”]+)”/.exec(p.message)?.[1]).filter(Boolean))].slice(0, 8).join(', ');
    notes.push(GROUPED[kind]!.replace('{locations}', locations).replace('{details}', details));
  }
  return [...notes, ...style].slice(0, 30);
}

export class TailoringService {
  private readonly d: TailoringServiceDeps;
  constructor(deps: TailoringServiceDeps) {
    this.d = deps;
  }

  /** Re-check every gate on the server; the UI's state is never trusted for this. */
  private gate(fittingId: string): { gap: GapResult; job: JobDetails; requirements: NormalizedRequirement[]; match: StoredMatch; jobText: string; jobUrl: string | null } {
    if (!this.d.settings.privacyAcknowledged()) {
      throw new AppError('PRIVACY_NOTICE_REQUIRED', 'Please review the privacy notice before using AI features.', { status: 412 });
    }
    const view = this.d.fittings.view(fittingId);
    if (view.operation) throw new AppError('BUSY', 'This job is still being analysed.', { status: 409 });
    if (!view.job || !view.requirements || !view.match || !view.gap) {
      throw new AppError('NOT_READY', 'Analyse the job before tailoring.', { status: 409 });
    }
    if (view.stale) {
      throw new AppError('STALE_ANALYSIS', 'Your profile changed since this job was measured.', {
        status: 409,
        action: 'Re-measure the fit first so the documents use your current profile.',
      });
    }
    if (view.unassessed.length) {
      throw new AppError('UNASSESSED_REQUIREMENTS', 'Some requirements you edited have not been measured yet.', {
        status: 409,
        action: 'Click "Re-measure" to assess them.',
      });
    }
    if (!view.gap.canGenerate) {
      const out = view.gap.decision === 'out_of_stock' || view.gap.decision === 'blocked_prerequisite';
      throw new AppError(out ? 'OUT_OF_STOCK' : 'NEEDS_CLARIFICATION', out ? 'This suit is currently out of stock.' : view.gap.decisionReason, {
        status: 409,
        action: out ? view.gap.decisionReason : 'Answer the open questions first.',
      });
    }
    return { gap: view.gap, job: view.job, requirements: view.requirements, match: view.match, jobText: view.jobText, jobUrl: view.jobUrl };
  }

  start(fittingId: string, contents: SuitContents = 'both'): OperationView {
    this.gate(fittingId);
    const settings = this.d.settings.get();
    const kinds = keptKinds(contents);
    const wantsResume = kinds.includes('resume');
    const wantsCover = kinds.includes('cover_letter');
    return this.d.operations.start('suit.generate', fittingId, generateStages(contents), async (op) => {
      // Re-validate inside the operation: state may have changed while queued.
      const { gap, job, requirements, match, jobText, jobUrl } = this.gate(fittingId);
      const profile = this.d.profiles.snapshot();
      const now = new Date();
      const calls: Array<{ task: string } & CallMeta> = [];
      const started = Date.now();

      op.stage('generate');
      const template = getTemplate(settings.defaultTemplate);
      const paper = settings.paperSize;
      const budget = pageBudget(settings.resumeLength);
      const brief = resumeBrief(profile, budget, TEMPLATE_IDS.map(getTemplate), paper);
      const gen = await this.d.ai.generate({
        task: 'suit.generate',
        system: TAILOR_SYSTEM,
        prompt: tailorPrompt(job, requirements, gap, profile, brief),
        schema: TailoringOutputSchema,
        model: settings.model,
        effort: settings.effort,
        timeoutMs: 8 * 60_000,
        signal: op.signal,
        operationId: op.id,
      });
      calls.push({ task: 'suit.generate', ...gen.meta });
      const draft = assembleDraft(gen.data, profile.facts, job, jobText, { now, paper });
      const evidenced = evidencedRequirements(gap);
      const panelDeps: PanelDeps = { ai: this.d.ai, settings: this.d.settings, signal: op.signal, operationId: op.id };
      const panelFacts = { job, requirements, measured: gap, confirmations: profile.confirmations, totalYears: profile.computed.totalYearsExperience, roleSpans: roleSpansOf(profile.facts, now), documentRevision: 1 };
      const ctx: CheckContext = {
        facts: profile.facts,
        confirmations: profile.confirmations,
        sourceText: profile.sourceText,
        jobText,
        job,
        requirements,
        computedYears: roleYears(profile, now),
        evidenced,
      };

      // A blind read of the draft: what can't it see that the person really has? The audit below checks whatever changes.
      // It reads the resume, so a cover letter on its own goes straight to the fact-check.
      let firstRead: ScreeningReport['firstRead'] = null;
      let strengthened = false;
      if (wantsResume) try {
        op.stage('strengthen');
        const text = renderText(draft.resume);
        const first = await readResume(panelDeps, { job, requirements, doc: draft.resume, facts: profile.facts, text });
        calls.push({ task: 'suit.screen', ...first.meta });
        const read = buildPanelReport({ ...panelFacts, output: first.output, doc: draft.resume, text, source: 'draft', now });
        firstRead = { grade: read.grade, met: read.mustHaves.met, total: read.mustHaves.total };
        const holes = holesToClose(read);
        const unused = unusedNumbers(draft, ctx);
        const doubts = read.doubts.filter((d) => d.serious);
        if (holes.length || unused.length || doubts.length) {
          const revised = await this.d.ai.generate({
            task: 'suit.strengthen',
            system: STRENGTHEN_SYSTEM,
            prompt: strengthenPrompt(draft, holes, unused, job, gap, profile, { maxBulletChars: brief.maxBulletChars }, doubts),
            schema: StrengthenOutputSchema,
            model: settings.model,
            effort: settings.effort,
            timeoutMs: 6 * 60_000,
            signal: op.signal,
            operationId: op.id,
          });
          calls.push({ task: 'suit.strengthen', ...revised.meta });
          // A rewrite may not trade one requirement's only proof for another's.
          const safe = guardAuditEdits(draft, ctx, revised.data.edits.map((e) => ({ ...e, kind: 'rewrite', severity: 'should_fix' }))).kept;
          const applied = applyStrengthening(draft, { ...revised.data, edits: safe }, profile.facts, profile.confirmations);
          strengthened = applied.edited + applied.added > 0;
        }
      } catch (err) {
        if (op.signal.aborted) throw err;
        // The suit is still complete and fact-checked without this; say so rather than fail it.
        draft.assemblyNotes.push('The screener’s first read could not run, so this suit had no revision pass. Tailor again later for the full treatment.');
      }

      op.stage('audit');
      const audit = await this.d.ai.generate({
        task: 'suit.audit',
        system: AUDIT_SYSTEM,
        prompt: auditPrompt(listDraft(draft), job, profile, [...editorNotes(draft, ctx), `Keep every bullet under ${brief.maxBulletChars} characters. Tighten a longer one without losing a number, a tool or a requirement it carries.`]),
        schema: AuditOutputSchema,
        model: settings.model,
        effort: settings.effort,
        timeoutMs: 6 * 60_000,
        signal: op.signal,
        operationId: op.id,
      });
      calls.push({ task: 'suit.audit', ...audit.meta });
      const known = new Set(listDraft(draft).map((i) => i.location));
      // Wording edits may not take a requirement's only proof off the page; findings about truth always apply.
      const guarded = guardAuditEdits(draft, ctx, audit.data.findings.filter((f) => known.has(f.location)));
      const { applied } = applyEdits(draft, guarded.kept.map((f) => ({ location: f.location, replacement: f.replacement })));
      const protectedReqs = [...new Set(guarded.refused.flatMap((r) => r.protects))];
      if (protectedReqs.length) {
        draft.assemblyNotes.push(
          `${guarded.refused.length === 1 ? 'One wording suggestion was' : `${guarded.refused.length} wording suggestions were`} left out because ${guarded.refused.length === 1 ? 'it' : 'they'} would have removed the only described proof of: ${protectedReqs.join('; ')}.`,
        );
      }
      const auditFixes: FixRecord[] = guarded.kept
        .filter((f) => applied.some((a) => a.location === f.location))
        .map((f) => ({ location: f.location, kind: f.kind, problem: f.problem, action: f.replacement ? 'rewritten' : 'removed' }));

      op.stage('finish');
      // Last word on wording: a skill the person has goes on the page in the posting's own words, checked like any other.
      const named = addPostingTerms(draft, ctx);
      if (named.length) {
        draft.assemblyNotes.push(
          `Added the posting’s own words to your skills so keyword filters find them: ${named.map((n) => (n.via ? `${n.term} (you have ${n.via})` : n.term)).join(', ')}.`,
        );
      }
      const { fixes: enforced, stuck: stuckAll } = enforceUntilClean(draft, ctx);
      const finished = finishDraft(draft);
      // The order a seven-second skim needs: each role and each skills group leads with what the posting asks for most.
      const weight = mustHaveWeight(ctx);
      orderBullets(draft, weight);
      orderSkills(draft, weight);
      // Fit the page budget in every template, so switching template later never spills a page.
      const fit = wantsResume
        ? fitResume(draft, {
            templates: TEMPLATE_IDS.map(getTemplate),
            primary: template,
            paper,
            budget,
            keepEvidenceFor: new Set(evidenced.filter((r) => r.importance !== 'bonus').map((r) => r.id)),
            soleProof: (d, location) => soleProofsLost(d, ctx, location, null).length > 0,
          })
        : null;
      if (fit) draft.assemblyNotes.push(...fit.notes);
      // Only the documents being made are judged: a problem in the one left out cannot fail the run.
      const stuck = stuckAll.filter((p) => inKept(p.location, kinds));
      const remaining = findProblems(draft, ctx).filter((p) => inKept(p.location, kinds));
      const unfixable = [...stuck, ...remaining.filter((p) => p.severity === 'must_fix' && !stuck.some((s) => s.location === p.location && s.kind === p.kind))];
      if (unfixable.length) {
        throw new AppError('VALIDATION_FAILED', 'The documents did not pass validation, so they were not saved.', {
          status: 422,
          action: 'Try generating again. If it keeps failing, check your profile for unusual content.',
          details: { problems: unfixable.slice(0, 8).map((p) => `${p.location}: ${p.message}`) },
          retryable: true,
        });
      }
      // Press, re-open and read back only the documents being made.
      const press = async (doc: AnyDocument, maxPages: number) => {
        const pdf = await renderPdf(doc, template, paper, { maxPages });
        const docx = await renderDocx(doc, template, paper, { level: pdf.level });
        return { doc, pdf, docx, check: await verifyExport(doc, pdf.buffer, docx) };
      };
      const [resumeOut, coverOut] = await Promise.all([
        wantsResume && fit ? press(draft.resume, fit.target) : null,
        wantsCover ? press(draft.cover, 1) : null,
      ]);
      const report = buildReport({
        draft,
        contents,
        auditFixes: auditFixes.filter((f) => inKept(f.location, kinds)),
        enforced: enforced.filter((f) => inKept(f.location, kinds)),
        remaining,
        auditSummary: audit.data.overall,
        coverage: gen.data.requirementCoverage,
        requirements,
        exports: { resume: resumeOut?.check ?? null, cover: coverOut?.check ?? null },
        fit,
        unaddressed: wantsResume ? unaddressedRequirements(draft, ctx) : [],
        emDashes: finished.emDashes,
      });
      if (!report.passed) {
        throw new AppError('EXPORT_FAILED', 'The documents were generated but the exported files failed verification.', {
          status: 500,
          action: 'Try again.',
          details: { problems: report.checks.filter((c) => c.status === 'fail').map((c) => c.detail) },
          retryable: true,
        });
      }

      // The last word goes to a reader who has seen only the finished file.
      if (resumeOut) {
        op.stage('panel');
        try {
          const panel = await panelOnPdf(panelDeps, { ...panelFacts, pdf: resumeOut.pdf.buffer, doc: draft.resume, facts: profile.facts, now: new Date(), firstRead, strengthened });
          calls.push({ task: 'suit.screen', ...panel.meta });
          report.screening = panel.report;
        } catch (err) {
          if (op.signal.aborted) throw err;
          report.screening = null;
        }
      } else {
        report.screening = null;
      }

      const applicationId = randomUUID();
      const created = new Date().toISOString();
      const written: string[] = [];
      try {
        const pressed = [resumeOut, coverOut].filter((x) => x !== null);
        const files: Array<{ kind: 'resume' | 'cover_letter'; format: 'pdf' | 'docx'; data: Buffer }> = pressed.flatMap((p) => [
          { kind: p.doc.kind, format: 'pdf' as const, data: p.pdf.buffer },
          { kind: p.doc.kind, format: 'docx' as const, data: p.docx },
        ]);
        const stored = files.map((f) => {
          const name = newStoredName(f.format);
          writeStoredFile(this.d.documentsDir, name, f.data);
          written.push(name);
          return { ...f, name };
        });
        const provenanceFor = (prefix: string): Record<string, string[]> =>
          Object.fromEntries(Object.entries(draft.provenance).filter(([k]) => k.startsWith(prefix)));
        this.d.db.transaction(() => {
          // Other work runs alongside this, so the job analysis may have been removed meanwhile; the suit carries its own copy.
          const analysisKept = this.d.db.get<{ id: string }>('SELECT id FROM fittings WHERE id = ?', fittingId) !== undefined;
          this.d.db.run(
            `INSERT INTO applications (id, fitting_id, company, title, job_url, job_snapshot, profile_version_id, profile_version_no,
               profile_revision_id, profile_revision_no, profile_snapshot, gap, recommendations, validation, generation_meta, template, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            applicationId,
            analysisKept ? fittingId : null,
            job.company,
            job.title,
            jobUrl,
            toJson({ details: job, requirements, jobText }),
            profile.versionId,
            profile.versionNo,
            profile.revisionId,
            profile.revisionNo,
            toJson({ facts: profile.facts, confirmations: profile.confirmations, computed: profile.computed }),
            toJson(gap),
            toJson({ items: match.recommendations, fitNarrative: match.fitNarrative }),
            toJson(report),
            toJson({
              model: calls.map((c) => c.model).find(Boolean) ?? null,
              effort: settings.effort,
              calls: calls.map((c) => ({ task: c.task, model: c.model, durationMs: c.durationMs, attempts: c.attempts })),
              durationMs: Date.now() - started,
              generatedAt: created,
              template: template.id,
              paper,
              pageBudget: budget,
              layoutVersion: LAYOUT_VERSION,
              density: { resume: resumeOut?.pdf.level ?? null, coverLetter: coverOut?.pdf.level ?? null },
              threshold: gap.threshold,
              methodologyVersion: gap.methodologyVersion,
              pages: { resume: resumeOut?.check.pages ?? null, coverLetter: coverOut?.check.pages ?? null },
              documents: contents,
              assemblyNotes: draft.assemblyNotes,
            }),
            template.id,
            created,
          );
          for (const doc of pressed.map((p) => p.doc)) {
            const docId = randomUUID();
            this.d.db.run(
              `INSERT INTO documents (id, application_id, kind, revision_no, origin, content, provenance, created_at) VALUES (?, ?, ?, 1, 'generated', ?, ?, ?)`,
              docId,
              applicationId,
              doc.kind,
              toJson(doc),
              toJson(provenanceFor(doc.kind === 'resume' ? 'resume.' : 'cover.')),
              created,
            );
            for (const f of stored.filter((s) => s.kind === doc.kind)) {
              this.d.db.run(
                `INSERT INTO document_files (id, document_id, format, template, stored_name, sha256, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                randomUUID(),
                docId,
                f.format,
                template.id,
                f.name,
                sha256(f.data),
                f.data.length,
                created,
              );
            }
          }
        });
      } catch (err) {
        for (const name of written) removeStoredFile(this.d.documentsDir, name);
        throw err;
      }
      return { applicationId };
    });
  }
}

function status(fixed: boolean, warn = false, fail = false): ValidationCheck['status'] {
  if (fail) return 'fail';
  if (fixed) return 'fixed';
  if (warn) return 'warning';
  return 'pass';
}

/** Checks about the resume's own content: not shown for a cover letter made on its own. */
const RESUME_CHECKS = new Set(['history', 'skills', 'keywords', 'job_keywords', 'in_use', 'coverage']);

type ExportCheck = { ok: boolean; problems: string[]; pages: number };

function buildReport(input: {
  draft: Draft;
  contents: SuitContents;
  auditFixes: FixRecord[];
  enforced: FixRecord[];
  remaining: ReturnType<typeof findProblems>;
  auditSummary: string;
  coverage: Array<{ requirementId: string; addressedIn: string; note: string }>;
  requirements: NormalizedRequirement[];
  exports: { resume: ExportCheck | null; cover: ExportCheck | null };
  /** Missing when no resume was made. */
  fit: FitOutcome | null;
  unaddressed: EvidencedRequirement[];
  emDashes: number;
}): ValidationReport {
  const all = [...input.auditFixes, ...input.enforced];
  const has = (...kinds: string[]): FixRecord[] => all.filter((f) => kinds.includes(f.kind));
  const left = (...kinds: string[]): typeof input.remaining => input.remaining.filter((p) => kinds.includes(p.kind));
  const describe = (fixes: FixRecord[], clean: string): string =>
    fixes.length ? `${fixes.length} item${fixes.length > 1 ? 's' : ''} corrected: ${fixes.slice(0, 3).map((f) => f.problem).join('; ')}` : clean;
  const historyFallback = input.draft.assemblyNotes.some((n) => n.startsWith('No tailored bullets'));
  const { fit, contents } = input;
  const resumeExport = input.exports.resume;
  const coverExport = input.exports.cover;
  const exportProblems = [...(resumeExport?.problems ?? []), ...(coverExport?.problems ?? [])];
  const pageWord = (n: number): string => (n === 1 ? 'one page' : n === 2 ? 'two pages' : `${n} pages`);
  const overBudget = (resumeExport !== null && fit !== null && resumeExport.pages > fit.budget) || (coverExport !== null && coverExport.pages > 1);
  const pagesLine = [resumeExport ? `Resume: ${pageWord(resumeExport.pages)}.` : null, coverExport ? `Cover letter: ${pageWord(coverExport.pages)}.` : null].filter(Boolean).join(' ');
  const style = left('weak_opener', 'first_person', 'duplicate', 'self_undermining', 'no_call_to_action', 'i_heavy');
  const missing = left('missing_keyword');
  const listedOnly = left('listed_only');
  const tells = left('ai_tell', 'repeated_opener');
  const title = left('title_missing');

  const checks: ValidationCheck[] = [
    {
      id: 'evidence',
      label: 'Every claim traces to your profile',
      status: status(has('unsupported_claim', 'embellishment', 'bad_ref').length > 0),
      detail: describe(has('unsupported_claim', 'embellishment', 'bad_ref'), 'Each bullet cites evidence from your profile or your own answers.'),
    },
    {
      id: 'numbers',
      label: 'Every number comes from your own records',
      status: status(has('unsupported_number').length > 0),
      detail: describe(has('unsupported_number'), 'All figures match your resume or confirmations.'),
    },
    {
      id: 'identity',
      label: 'Employers, titles and dates copied exactly',
      status: 'pass',
      detail: 'Filled in by Perfect Suit from your profile — never written by AI.',
    },
    {
      id: 'history',
      label: 'Complete employment history',
      status: status(false, historyFallback),
      detail: historyFallback ? input.draft.assemblyNotes.filter((n) => n.startsWith('No tailored bullets')).join(' ') : 'Every role in your profile is included.',
    },
    {
      id: 'skills',
      label: 'Skills limited to what you have shown or confirmed',
      status: status(has('unsupported_skill').length > 0),
      detail: describe(has('unsupported_skill'), 'Every listed skill appears in your profile.'),
    },
    {
      id: 'company',
      label: 'Nothing invented about the employer',
      status: status(has('company_claim').length > 0),
      detail: describe(has('company_claim'), 'Company references come only from the posting.'),
    },
    {
      id: 'placeholders',
      label: 'No placeholders or unfinished text',
      status: status(has('placeholder').length > 0),
      detail: describe(has('placeholder'), 'No template text, brackets or blanks.'),
    },
    {
      id: 'metadata',
      label: 'No internal notes, ids or analysis in the documents',
      status: status(has('metadata').length > 0),
      detail: describe(has('metadata'), 'Clean, recruiter-ready text only.'),
    },
    {
      id: 'language',
      label: 'Specific, natural language',
      status: status(has('generic_language').length > 0, left('cliche').length > 0),
      detail: left('cliche').length ? left('cliche').map((p) => p.message).join(' ') : describe(has('generic_language'), 'No filler or clichés detected.'),
    },
    {
      id: 'keywords',
      label: 'No keyword stuffing',
      status: status(has('keyword_stuffing').length > 0, left('stuffing').length > 0),
      detail: left('stuffing').length ? left('stuffing').map((p) => p.message).join(' ') : 'Job terms are used naturally.',
    },
    {
      id: 'consistency',
      label: 'Resume and letter tell one story',
      status: status(has('inconsistency').length > 0, left('consistency').length > 0),
      detail: left('consistency').length ? left('consistency').map((p) => p.message).join(' ') : 'Names, roles and figures agree across both documents.',
    },
    {
      id: 'layout',
      label: 'Fits the page cleanly',
      status: status(fit !== null && (fit.removed.length > 0 || fit.headline !== null), overBudget),
      detail: [
        pagesLine,
        !resumeExport
          ? 'The letter fits on one page.'
          : resumeExport.pages > 1
            ? 'No bullet is split across the page break and headings stay with what follows. In the PDF, page one runs to the bottom margin and a role that carries onto page two is labelled as continued.'
            : 'No bullet is split and every heading stays with what follows.',
        ...(fit?.notes ?? []),
      ].join(' '),
    },
    {
      id: 'bullets',
      label: contents === 'resume' ? 'Strong, distinct bullets' : contents === 'cover_letter' ? 'A confident letter' : 'Strong, distinct bullets and a confident letter',
      status: status(has('weak_bullet').length > 0, style.length > 0 || left('length').some((p) => p.location !== 'cover')),
      detail: style.length
        ? style.slice(0, 4).map((p) => p.message).join(' ')
        : describe(
            has('weak_bullet'),
            contents === 'resume'
              ? 'Each bullet leads with what you did and what came of it.'
              : contents === 'cover_letter'
                ? 'The letter argues for you.'
                : 'Each bullet leads with what you did and what came of it; the letter argues for you.',
          ),
    },
    {
      id: 'job_keywords',
      label: 'Job keywords you can claim are named',
      status: status(has('missing_keyword').length > 0, missing.length > 0),
      detail: missing.length
        ? `${missing.map((p) => p.message).join(' ')} Add ${missing.length > 1 ? 'them' : 'it'} with Edit if it describes your work.`
        : describe(has('missing_keyword'), 'Every requirement your profile supports is named in the posting’s own words.'),
    },
    {
      id: 'in_use',
      label: 'Required skills shown in use, not just listed',
      status: status(false, listedOnly.length > 0),
      detail: listedOnly.length ? `${listedOnly.map((p) => p.message).join(' ')} Add it to a bullet with Edit if it describes your work.` : 'Every required item your profile supports appears outside the skills list too.',
    },
    {
      id: 'title',
      label: 'The posting’s job title is echoed',
      status: status(false, title.length > 0),
      detail: title.length
        ? `${title.map((p) => p.message).join(' ')} Screeners search for the title first; add it with Edit where it truthfully describes you, without a seniority you haven’t held.`
        : 'The headline or summary and the letter’s opening name the role in the posting’s own words.',
    },
    {
      id: 'dashes',
      label: 'No em dashes',
      status: status(input.emDashes > 0),
      detail: input.emDashes
        ? `${input.emDashes} em dash${input.emDashes > 1 ? 'es were' : ' was'} replaced with commas, parentheses or a range dash. Neither document contains one now.`
        : 'Neither document contains an em dash.',
    },
    {
      id: 'human',
      label: 'Reads as written by a person',
      status: status(false, tells.length > 0),
      detail: tells.length
        ? `${[...new Set(tells.map((p) => p.message))].slice(0, 4).join(' ')} Consider plainer wording with Edit.`
        : 'No stock phrases or machine-sounding filler, and bullets open with varied verbs.',
    },
    {
      id: 'length',
      label: 'Length and readability',
      status: status(false, left('length').length > 0),
      detail: left('length').length ? left('length').map((p) => p.message).join(' ') : 'Bullets stay within two lines; the letter is a comfortable length.',
    },
    {
      id: 'coverage',
      label: 'Key requirements addressed',
      status: status(false, input.unaddressed.length > 0),
      detail: input.unaddressed.length
        ? `Your profile supports these required items, but the resume neither names them nor cites their evidence: ${input.unaddressed.map((u) => u.text).join('; ')}.`
        : 'Every required item your profile supports is addressed in the resume.',
    },
    {
      id: 'export',
      label: 'PDF and Word files verified',
      status: status(false, false, exportProblems.length > 0),
      detail: exportProblems.length ? exportProblems.join(' ') : 'The PDF and Word files were re-opened and their text read back successfully.',
    },
  ];
  // A run that made one document is judged on that document alone.
  const shown = checks.filter((c) => !(contents !== 'both' && c.id === 'consistency') && !(contents === 'cover_letter' && RESUME_CHECKS.has(c.id)));
  return {
    passed: !shown.some((c) => c.status === 'fail'),
    checks: shown,
    fixesApplied: all.map((f) => ({ location: f.location, kind: f.kind, problem: f.problem, action: f.action })),
    warnings: input.draft.assemblyNotes,
    auditSummary: input.auditSummary,
    requirementCoverage: input.coverage,
  };
}

import type { DocEntry, ResumeDocument } from '../../shared/documents.ts';
import type { GapResult, RequirementScore } from '../../shared/gap.ts';
import type { JobDetails, NormalizedRequirement, RequirementAssessment } from '../../shared/job.ts';
import type { Confirmation, ProfileFacts } from '../../shared/profile.ts';
import {
  ELITE_MAX_SERIOUS_DOUBTS,
  ELITE_NUMBERS_SHARE,
  MIN_PROOF_CHARS,
  SCREENING_VERSION,
  SOFT_CATEGORIES,
  ScreenOutputSchema,
  gradeOf,
  yearsOutOfReach,
  yearsShownNote,
  type Fix,
  type Grade,
  type NumberQuestion,
  type ProofDepth,
  type ProofPlace,
  type ScreenOutput,
  type ScreenVerdict,
  type ScreenedRequirement,
  type ScreeningCheck,
  type ScreeningReport,
  type Verdict,
} from '../../shared/screening.ts';
import { fence, sanitizeForPrompt, UNTRUSTED_CONTENT_RULE } from '../ai/prompt-utils.ts';
import type { AiProvider, CallMeta } from '../ai/types.ts';
import { missing } from '../documents/export-check.ts';
import { displayContact, displayName, renderText } from '../documents/format.ts';
import { computeGap, type GapInput } from '../gap/engine.ts';
import { isPersonalGate } from '../gap/normalize.ts';
import { redactContact } from '../profile/prompts.ts';
import { extractPdfText } from '../resume/extract-pdf.ts';
import type { SettingsService } from '../services/settings.ts';
import { sha256 } from '../storage/files.ts';
import { namesTitle, roleProofKey, titleCoreWords } from '../tailoring/checks.ts';
import { keywordScreen } from './keywords.ts';
import { numberHint, roleFamily } from '../tailoring/roles.ts';
import { mentions, normalizeConceptKey, termIndex } from '../text/concepts.ts';
import { measures, normalizeForMatch, SourceIndex, tokens } from '../text/match.ts';

export const SCREEN_SYSTEM = `You are a strict resume screener at a large employer. You receive the requirements of one job and the text a parser extracted from one resume file. That text is all you know about this candidate: no profile, no interview, no benefit of the doubt. Judge only what the text proves.

JUDGE EVERY REQUIREMENT, ONE AT A TIME
Return exactly one reading per requirement id.
- met: the text proves it, through described work that shows it, a credential, or dated history that settles it.
- partly: it is only named (a skills list, a claim in a summary) with no described use, or the evidence is narrower, shorter or older than asked.
- not_shown: the text does not say.
- not_met: the text shows it is not met, for example the dates show far fewer years than asked.
- quote: copy the exact words from the resume that best prove it, one excerpt from a single line. Prefer a line describing work over a skills list. Null when nothing does. Never write a quote that is not in the text.
- yearsShown: for a requirement stating years, the years the dated roles show for it; otherwise null.
- reason: one plain sentence to the candidate ("you") on what you found or what is missing.
Be exacting but fair. Do not demand the posting's exact phrase when the described work clearly is the thing, and accept common equivalents (K8s for Kubernetes, GCP for Google Cloud). A different tool is not the same tool unless the requirement accepts alternatives.

THEN READ IT AS A RECRUITER
You have seconds per resume and many applicants. decision: advance, maybe or hold. reason: what decided it, in two sentences at most, to the candidate.

THEN READ IT AS A SKEPTIC
doubts: up to 8 lines a skeptical reader would not take at face value: a claim of expertise that the tenure does not support, an outcome with no means behind it, scope beyond what the role and dates suggest, buzzwords with nothing behind them. Quote the exact words. Empty when nothing stands out. Do not flag a line only for having no number. Set serious only when a reader would suspect the line is inflated or untrue, not when they would just want more detail.

FINALLY, ASK FOR THE NUMBERS
numberQuestions: up to 8 lines describing real work where one honest number would make the line much stronger. Quote the line and ask one short, specific question, such as "How many services deployed with these charts?". Never suggest a value and never imply a number exists.

${UNTRUSTED_CONTENT_RULE}`;

export function screenPrompt(job: JobDetails, requirements: NormalizedRequirement[], resumeText: string): string {
  const posting = {
    title: job.title,
    company: job.company,
    seniority: job.seniority,
    requirements: requirements.map((r) => ({ id: r.id, text: r.text, importance: r.importance, yearsRequired: r.yearsRequired })),
  };
  const hint = numberHint(roleFamily(job, requirements));
  return `Screen this resume for this job.${hint ? `\n${hint}` : ''}

${fence('job_posting', JSON.stringify(posting))}

${fence('resume', sanitizeForPrompt(resumeText, 60_000))}`;
}

/** Screeners are blind to who the person is, and the AI never needs their contact details. */
export function screenerText(text: string, doc: ResumeDocument, facts: ProfileFacts): string {
  let out = text;
  for (const item of doc.header.contact) {
    for (const value of [item, displayContact(item)]) if (value.length >= 4) out = out.split(value).join('[contact detail]');
  }
  out = redactContact(out, facts);
  for (const name of [doc.header.name, displayName(doc.header.name)]) if (name.length >= 2) out = out.split(name).join('[candidate]');
  return out;
}

/* ------------------------------------------------------------------------- */
/* Where in the resume a quote sits.                                          */
/* ------------------------------------------------------------------------- */

export interface DocItem {
  ref: string;
  where: ProofPlace;
  text: string;
  /** A role's own line (title, employer, dates) rather than a bullet. */
  header?: boolean;
}

export function documentItems(doc: ResumeDocument): DocItem[] {
  const out: DocItem[] = [];
  if (doc.header.headline) out.push({ ref: 'HEADLINE', where: 'headline', text: doc.header.headline });
  for (const s of doc.sections) {
    if (s.type === 'paragraph') out.push({ ref: 'SUMMARY', where: 'summary', text: s.text });
    else if (s.type === 'groups') for (const g of s.groups) out.push({ ref: 'SKILLS', where: 'skills', text: `${g.label}: ${g.items.join(', ')}` });
    else if (s.type === 'list') {
      const certs = s.id === 'certifications';
      s.items.forEach((text, i) => out.push({ ref: `${certs ? 'C' : s.id.toUpperCase()}${i + 1}`, where: certs ? 'certifications' : 'other', text }));
    } else {
      const where: ProofPlace = s.id === 'experience' ? 'experience' : s.id === 'projects' ? 'projects' : s.id === 'education' ? 'education' : 'other';
      for (const e of s.entries) {
        const head = [e.heading, e.subheading, e.location, e.dates].filter(Boolean).join(' ');
        if (where === 'education') out.push({ ref: e.id, where, text: [head, ...e.bullets].join(' ') });
        else {
          out.push({ ref: e.id, where, text: head, header: true });
          e.bullets.forEach((text, i) => out.push({ ref: `${e.id}.${i + 1}`, where, text }));
        }
      }
    }
  }
  return out;
}

/** When a phrase appears in both a bullet and a list, the bullet is the proof. */
function placeRank(item: DocItem): number {
  if ((item.where === 'experience' || item.where === 'projects') && !item.header) return 4;
  if (item.where === 'experience' || item.where === 'projects') return 3;
  if (item.where === 'education' || item.where === 'certifications') return 3;
  if (item.where === 'summary' || item.where === 'other') return 2;
  return 1;
}

/** Find the line of the resume a quote came from. Its words may wrap or carry different punctuation. */
export function locateQuote(quote: string | null, items: DocItem[]): DocItem | null {
  const q = quote ? tokens(quote) : [];
  if (!q.length) return null;
  let best: DocItem | null = null;
  let bestScore = 0;
  for (const item of items) {
    const words = new Set(tokens(item.text));
    const score = q.filter((w) => words.has(w)).length / q.length;
    if (score > bestScore || (score === bestScore && best && placeRank(item) > placeRank(best))) {
      best = item;
      bestScore = score;
    }
  }
  return bestScore >= 0.75 ? best : null;
}

/* ------------------------------------------------------------------------- */
/* Turning the reader's answers into a report. Every number is computed here. */
/* ------------------------------------------------------------------------- */

export interface PanelInput {
  output: ScreenOutput;
  doc: ResumeDocument;
  /** What a parser extracts from the file, before anything is redacted for the reader. */
  text: string;
  source: 'pdf' | 'draft';
  job: JobDetails;
  requirements: NormalizedRequirement[];
  measured: GapResult;
  confirmations: Confirmation[];
  totalYears: number | null;
  roleSpans: GapInput['roleSpans'];
  documentRevision: number;
  now: Date;
  firstRead?: ScreeningReport['firstRead'];
  strengthened?: boolean;
}

function assess(input: PanelInput, judged: NormalizedRequirement[], items: DocItem[], located: Map<string, DocItem | null>): RequirementAssessment[] {
  const readings = new Map(input.output.readings.map((r) => [r.requirementId, r]));
  return judged.map((req) => {
    const r = readings.get(req.id);
    if (!r) return { requirementId: req.id, status: 'unknown', evidenceRefs: [], evidenceSummary: 'The reader gave no answer for this one.', candidateYears: null, clarifyingQuestion: null };
    const item = locateQuote(r.quote, items);
    located.set(req.id, item);
    const inList = item?.where === 'skills' || item?.where === 'headline';
    // A "met" that can't be traced to a line, or that rests on a list, is only partly shown.
    const status: RequirementAssessment['status'] =
      r.verdict === 'met' ? (item && !inList ? 'demonstrated' : 'partial') : r.verdict === 'partly' ? 'partial' : r.verdict === 'not_met' ? 'contradicted' : 'unknown';
    return { requirementId: req.id, status, evidenceRefs: item ? [item.ref] : [], evidenceSummary: r.reason, candidateYears: r.yearsShown, clarifyingQuestion: null };
  });
}

function depthOf(verdict: ScreenVerdict, item: DocItem | null): ProofDepth {
  if (verdict === 'not_shown' || verdict === 'not_met') return 0;
  if (verdict === 'partly' || !item) return 1;
  if (item.where === 'education' || item.where === 'certifications') return 3;
  if (item.where === 'experience' || item.where === 'projects') return !item.header && measures(item.text).length > 0 ? 3 : 2;
  return 1;
}

const FIX_NOTE: Record<Exclude<Fix, 'none' | 'years'>, string> = {
  show: 'Your profile has the evidence, but this resume doesn’t prove it yet. Tailoring again should bring it out.',
  prove: 'A screener can’t see your yes. Add which role, what you did, and any real number.',
  answer: 'Your profile doesn’t say. If you have done this, say where.',
  real_gap: 'You told us you don’t have this, or your record shows it isn’t met. A small real project is the honest way in: see your growth plan.',
};

function fixFor(row: Pick<ScreenedRequirement, 'verdict' | 'depth' | 'importance'>, m: RequirementScore | undefined, details: Map<string, string>, careerYears: number | null): Fix {
  if (row.importance === 'bonus' || (row.verdict === 'met' && row.depth >= 2)) return 'none';
  if (!m) return 'answer';
  if (yearsOutOfReach(m, careerYears)) return 'years';
  switch (m.status) {
    case 'contradicted':
    case 'user_denied':
      return 'real_gap';
    case 'unknown':
    case 'inferred':
      return 'answer';
    case 'partial':
    case 'user_limited':
      return 'prove';
    case 'user_confirmed':
      return m.evidenceRefs.some((r) => !r.startsWith('U')) || (details.get(m.conceptKey) ?? '').length >= MIN_PROOF_CHARS ? 'show' : 'prove';
    case 'demonstrated':
      return 'show';
  }
}

const baseEmployer = (e: DocEntry): string => normalizeForMatch((e.subheading ?? '').replace(/\([^)]*\)/g, ' '));

/** The current role and any unbroken run of roles before it at the same employer. */
function recentRun(entries: DocEntry[]): DocEntry[] {
  const first = entries[0];
  if (!first) return [];
  const employer = baseEmployer(first);
  const run = [first];
  for (const e of entries.slice(1)) {
    if (!employer || baseEmployer(e) !== employer) break;
    run.push(e);
  }
  return run;
}

function deterministicChecks(input: PanelInput, rows: ScreenedRequirement[], requirements: NormalizedRequirement[]): { checks: ScreeningCheck[]; numbers: ScreeningReport['numbers'] } {
  const { doc, job, text, source } = input;
  const checks: ScreeningCheck[] = [];
  const experience = doc.sections.find((s) => s.id === 'experience');
  const entries = experience?.type === 'entries' ? experience.entries : [];
  const projects = doc.sections.find((s) => s.id === 'projects');
  const bullets = [...entries, ...(projects?.type === 'entries' ? projects.entries : [])].flatMap((e) => e.bullets);
  const withNumbers = bullets.filter((b) => measures(b).length > 0).length;

  if (source === 'pdf') {
    // What a parser reads must be exactly what a person sees: both directions.
    const lost = missing(text, bullets.map((b) => normalizeForMatch(b.slice(0, 60))).filter(Boolean));
    // Parsers find sections by their headings, so each must come back as the word it is.
    const lines = new Set(text.split('\n').map((l) => normalizeForMatch(l)));
    const headings = doc.sections.map((s) => s.title).filter((t) => !lines.has(normalizeForMatch(t)));
    checks.push({
      id: 'parse',
      label: 'A parser reads every line and heading',
      status: lost.length || headings.length ? 'fail' : 'pass',
      detail:
        lost.length || headings.length
          ? [lost.length ? `${lost.length} bullet${lost.length > 1 ? 's' : ''} could not be read back from the PDF.` : null, headings.length ? `These headings did not come back whole: ${headings.join(', ')}.` : null].filter(Boolean).join(' ')
          : 'Every bullet and section heading was read back from the exported PDF, in plain single-column text.',
    });
    const seen = new Set(tokens(renderText(doc)));
    const extra = [...new Set(tokens(text))].filter((w) => !seen.has(w) && !/^\d+$/.test(w) && w !== 'page' && w !== 'of' && w !== 'continued');
    checks.push({
      id: 'hidden',
      label: 'Nothing hidden in the file',
      status: extra.length > 3 ? 'fail' : 'pass',
      detail: extra.length > 3 ? `The PDF holds words a reader can’t see: ${extra.slice(0, 6).join(', ')}.` : 'What software extracts matches what a person sees. Screeners now compare the two to catch white text.',
    });
  }

  const named = rows.filter((r) => r.screenable && r.importance === 'required' && r.verdict !== 'not_shown' && r.verdict !== 'not_met' && r.depth === 1);
  checks.push({
    id: 'in_use',
    label: 'Must-haves shown in use, not just listed',
    status: named.length ? 'warning' : 'pass',
    detail: named.length ? `Only named, never shown in a role: ${named.slice(0, 5).map((r) => r.text).join('; ')}.` : 'Every must-have it found is shown in described work.',
  });

  checks.push({
    id: 'numbers',
    label: 'Bullets with a real number',
    status: bullets.length && withNumbers * 2 >= bullets.length ? 'pass' : 'warning',
    detail: `${withNumbers} of ${bullets.length} bullets carry a measured result or scope. Your answers below can add more, but no number is ever invented.`,
  });

  const run = recentRun(entries);
  const recentIndex = termIndex(run.flatMap((e) => e.bullets));
  const stale = requirements.filter((r) => r.importance === 'required' && r.category === 'technical_skill' && rows.find((x) => x.requirementId === r.id)?.verdict === 'met' && !mentions(recentIndex, r.conceptKey));
  const thin = entries[0] && entries[0].bullets.length < 3 ? entries[0] : null;
  checks.push({
    id: 'recent',
    label: 'Must-have skills appear in your most recent work',
    status: stale.length || thin ? 'warning' : 'pass',
    detail:
      [
        stale.length ? `Eightfold, for one, scores skills from your most recent experience separately. Not named there: ${stale.slice(0, 5).map((r) => r.text).join('; ')}.` : null,
        thin ? `Your current role has only ${thin.bullets.length} bullet${thin.bullets.length === 1 ? '' : 's'}: the first thing a screener reads is the thinnest.` : null,
      ]
        .filter(Boolean)
        .join(' ') || 'The skills this role needs are named in your latest work.',
  });

  const core = titleCoreWords(job.title);
  const top = [doc.header.headline ?? '', ...doc.sections.flatMap((s) => (s.type === 'paragraph' ? [s.text] : []))].join(' ');
  checks.push({
    id: 'title',
    label: 'The posting’s job title is named near the top',
    status: core.length && !namesTitle(top, core) ? 'warning' : 'pass',
    detail: core.length && !namesTitle(top, core) ? `The headline and summary never say “${core.join(' ')}”.` : 'The headline or summary uses the posting’s title words.',
  });

  // The oldest kind of filter, still common: the posting's exact words, and nothing else.
  const keywords = keywordScreen(requirements, text);
  if (keywords.length) {
    const absent = keywords.filter((k) => !k.found);
    const mustAbsent = absent.filter((k) => k.importance === 'required');
    checks.push({
      id: 'keywords',
      label: 'A keyword filter finds the posting’s own words',
      status: mustAbsent.length ? 'warning' : 'pass',
      detail: absent.length
        ? `Found ${keywords.length - absent.length} of ${keywords.length} as the posting writes them. Not on the page in those words: ${absent.map((k) => `“${k.term}”`).join(', ')}. Where you have one under another name, use the posting’s word too.`
        : `All ${keywords.length} tools and credentials the posting asks for appear in its own words, so a word-matching filter finds them.`,
    });
  }

  const undated = entries.filter((e) => !e.dates || !/\d{4}/.test(e.dates));
  checks.push({
    id: 'dates',
    label: 'Every role is dated',
    status: undated.length ? 'warning' : 'pass',
    detail: undated.length ? `No year on: ${undated.map((e) => e.heading).join('; ')}. Screeners count experience from these dates.` : 'Screeners can count your experience from the dates.',
  });
  return { checks, numbers: { bullets: bullets.length, withNumbers } };
}

/** What an A still lacks to be elite. Empty when it's there. */
function eliteGaps(input: { recruiter: ScreenOutput['recruiter']['decision']; serious: number; failed: boolean; floor: ProofDepth; floorItem: string | null; numbers: ScreeningReport['numbers'] }): string[] {
  const { numbers } = input;
  const gaps: string[] = [];
  if (input.failed) gaps.push('a file check failed');
  if (input.floor < 2 && input.floorItem) gaps.push(`“${input.floorItem}” needs showing in a role, not only naming`);
  if (numbers.withNumbers < numbers.bullets * ELITE_NUMBERS_SHARE) gaps.push(`real numbers on more bullets (${numbers.withNumbers} of ${numbers.bullets} now, a third is the bar)`);
  if (input.recruiter !== 'advance') gaps.push('a recruiter read that says “advance”');
  if (input.serious > ELITE_MAX_SERIOUS_DOUBTS) gaps.push(`answers to the ${input.serious} lines a skeptic suspects are inflated`);
  return gaps;
}

function verdictFor(grade: Grade, recruiter: ScreenOutput['recruiter']['decision'], gaps: string[]): Verdict {
  const base: Verdict = grade === 'A' ? 'elite' : grade === 'B' ? 'strong' : grade === 'C' ? 'at_risk' : 'held';
  // A hold usually comes from what already set the grade, so it can't push a C down to held on its own.
  if (recruiter === 'hold' && (base === 'elite' || base === 'strong')) return base === 'elite' ? 'strong' : 'at_risk';
  return base === 'elite' && gaps.length ? 'strong' : base;
}

function verdictReasonFor(report: Pick<ScreeningReport, 'verdict' | 'grade' | 'mustHaves' | 'recruiter'>, rows: ScreenedRequirement[], gaps: string[]): string {
  const { met, total } = report.mustHaves;
  const held = rows.filter((r) => r.screenable && r.importance === 'required' && r.verdict !== 'met');
  const proven = `The file proves ${met} of ${total} must-have${total === 1 ? '' : 's'}.`;
  if (report.verdict === 'elite') return `${proven} Most nice-to-haves are there too, the proof runs deep, and the recruiter read would advance it.`;
  if (!held.length) {
    if (report.grade === 'A') return `${proven} What stands between this and elite: ${gaps.join('; ')}.`;
    return `${proven} More of the nice-to-haves on the page is what stands between this and the top grade.`;
  }
  const hardest = held.filter((r) => r.fix === 'years' || r.fix === 'real_gap');
  return `${proven} ${hardest.length ? `Writing can’t close ${hardest.length === 1 ? 'one' : hardest.length}: ${hardest.slice(0, 2).map((r) => r.text).join('; ')}.` : `Still unproven: ${held.slice(0, 2).map((r) => r.text).join('; ')}.`}`;
}

function numberQuestionsFrom(input: PanelInput, items: DocItem[]): NumberQuestion[] {
  const out: NumberQuestion[] = [];
  const seen = new Set<string>();
  const experience = input.doc.sections.find((s) => s.id === 'experience');
  const current = experience?.type === 'entries' ? experience.entries[0] : undefined;
  // The first role a screener reads should not be the thinnest one.
  if (current && current.bullets.length < 3) {
    const subject = [current.heading, current.subheading].filter(Boolean).join(', ');
    out.push({ key: roleProofKey(current.heading, current.subheading), quote: subject, question: 'What else do you actually do in this role? Tools, systems you own, scale, and any result so far.' });
  }
  for (const q of input.output.numberQuestions) {
    const item = locateQuote(q.quote, items);
    if (!item || item.header || (item.where !== 'experience' && item.where !== 'projects') || measures(item.text).length > 0 || seen.has(item.text)) continue;
    seen.add(item.text);
    out.push({ key: `proof-${sha256(item.text).slice(0, 10)}`, quote: item.text, question: q.question });
  }
  return out.slice(0, 8);
}

export function buildPanelReport(input: PanelInput): ScreeningReport {
  const { requirements, measured, output } = input;
  const items = documentItems(input.doc);
  const judged = requirements.filter((r) => !isPersonalGate(r));
  const formOnly = requirements.filter((r) => isPersonalGate(r));
  const located = new Map<string, DocItem | null>();
  const assessments = assess(input, judged, items, located);
  const skills = input.doc.sections.flatMap((s) => (s.type === 'groups' ? s.groups.flatMap((g) => g.items) : []));
  const workTexts = items.filter((i) => (i.where === 'experience' || i.where === 'projects') && !i.header).map((i) => i.text);
  const work = termIndex(workTexts);
  // A real line of described work that the reader quoted as proof is proof, even if it never uses the skills list's word.
  const shownInWork = new Set(judged.filter((r) => located.get(r.id)?.where === 'experience' || located.get(r.id)?.where === 'projects').map((r) => r.conceptKey));
  // The same engine that measures the person, given only what the file shows.
  const visible = computeGap({
    requirements: judged,
    assessments,
    confirmations: [],
    answers: [],
    validRefs: new Set(items.map((i) => i.ref)),
    totalYearsExperience: input.totalYears,
    threshold: measured.threshold,
    now: input.now,
    roleSpans: input.roleSpans,
    terms: {
      all: termIndex([input.text]),
      work,
      listedOnly: new Set(skills.map((s) => normalizeConceptKey(s)).filter((k) => !shownInWork.has(k) && !mentions(work, k))),
    },
  });
  const readings = new Map(output.readings.map((r) => [r.requirementId, r]));
  const measuredById = new Map(measured.requirements.map((r) => [r.requirementId, r]));
  const details = new Map(input.confirmations.map((c) => [c.conceptKey, c.details?.trim() ?? '']));
  const rows: ScreenedRequirement[] = visible.requirements.map((v) => {
    const verdict: ScreenVerdict = v.status === 'demonstrated' ? 'met' : v.status === 'partial' || v.status === 'inferred' ? 'partly' : v.status === 'contradicted' ? 'not_met' : 'not_shown';
    const item = located.get(v.requirementId) ?? null;
    const m = measuredById.get(v.requirementId);
    const depth = depthOf(verdict, item);
    const row = { verdict, depth, importance: v.importance };
    const first = fixFor(row, m, details, input.totalYears);
    // Once the writer has had its pass at the file, only the person can add more.
    const fix = first === 'show' && input.firstRead ? 'prove' : first;
    const reading = readings.get(v.requirementId);
    const yearsShown = v.candidateYears ?? reading?.yearsShown ?? null;
    return {
      requirementId: v.requirementId,
      text: v.text,
      importance: v.importance,
      category: v.category,
      share: v.share,
      screenable: !SOFT_CATEGORIES.has(v.category),
      verdict,
      depth,
      where: item?.where ?? null,
      quote: verdict === 'not_shown' ? null : (reading?.quote ?? null),
      reason: reading?.reason ?? v.evidenceSummary,
      measured: m?.status ?? null,
      fix,
      fixNote:
        fix === 'none'
          ? null
          : fix === 'years'
            ? `${yearsShownNote(m?.candidateYears ?? null, input.totalYears)} against ${v.yearsRequired} asked. Wording can’t change that.`
            : FIX_NOTE[fix],
      yearsRequired: v.yearsRequired,
      yearsShown,
    };
  });

  const must = rows.filter((r) => r.screenable && r.importance === 'required');
  const nice = rows.filter((r) => r.screenable && r.importance === 'preferred');
  const counts = (list: ScreenedRequirement[], v: ScreenVerdict): number => list.filter((r) => r.verdict === v).length;
  const mustHaves = { total: must.length, met: counts(must, 'met'), partly: counts(must, 'partly'), notMet: counts(must, 'not_shown') + counts(must, 'not_met') };
  const grade = gradeOf({ required: mustHaves, preferred: { met: counts(nice, 'met'), total: nice.length }, gap: visible.score, threshold: measured.threshold });

  const extreme = (pick: (a: ScreenedRequirement, b: ScreenedRequirement) => ScreenedRequirement): ScreeningReport['floor'] => {
    if (!must.length) return { depth: 0, requirement: null };
    const r = must.reduce(pick);
    return { depth: r.depth, requirement: r.text };
  };
  const index = new SourceIndex(input.text);
  const doubts = output.doubts.filter((d) => index.supports(d.quote, 0.6));
  const { checks, numbers } = deterministicChecks(input, rows, judged);
  const floor = extreme((a, b) => (b.depth < a.depth ? b : a));
  const gaps = eliteGaps({
    recruiter: output.recruiter.decision,
    serious: doubts.filter((d) => d.serious).length,
    failed: checks.some((c) => c.status === 'fail'),
    floor: floor.depth,
    floorItem: floor.requirement,
    numbers,
  });
  const verdict = verdictFor(grade, output.recruiter.decision, gaps);
  const base = { verdict, grade, mustHaves, recruiter: output.recruiter };
  return {
    version: SCREENING_VERSION,
    checkedAt: input.now.toISOString(),
    source: input.source,
    documentRevision: input.documentRevision,
    ...base,
    verdictReason: verdictReasonFor(base, rows, gaps),
    niceToHaves: { total: nice.length, met: counts(nice, 'met') },
    visibleGap: visible.score,
    measuredGap: measured.score,
    floor,
    ceiling: extreme((a, b) => (b.depth > a.depth ? b : a)),
    doubts,
    checks,
    numbers,
    requirements: rows,
    formOnly: formOnly.map((r) => r.text),
    numberQuestions: numberQuestionsFrom(input, items),
    firstRead: input.firstRead ?? null,
    strengthened: input.strengthened ?? false,
  };
}

/* ------------------------------------------------------------------------- */
/* Running it.                                                                */
/* ------------------------------------------------------------------------- */

export interface PanelDeps {
  ai: AiProvider;
  settings: SettingsService;
  signal: AbortSignal;
  operationId: string;
}

/** One blind read of the given text. The reader sees the job's requirements and the file's text, nothing else. */
export async function readResume(
  deps: PanelDeps,
  input: { job: JobDetails; requirements: NormalizedRequirement[]; doc: ResumeDocument; facts: ProfileFacts; text: string },
): Promise<{ output: ScreenOutput; meta: CallMeta }> {
  const settings = deps.settings.get();
  const judged = input.requirements.filter((r) => !isPersonalGate(r));
  const res = await deps.ai.generate({
    task: 'suit.screen',
    system: SCREEN_SYSTEM,
    prompt: screenPrompt(input.job, judged, screenerText(input.text, input.doc, input.facts)),
    schema: ScreenOutputSchema,
    model: settings.model,
    effort: settings.effort,
    timeoutMs: 5 * 60_000,
    signal: deps.signal,
    operationId: deps.operationId,
  });
  return { output: res.data, meta: res.meta };
}

/** The final read: the text of the exported file, as an applicant tracking system extracts it. */
export async function panelOnPdf(
  deps: PanelDeps,
  input: Omit<PanelInput, 'output' | 'text' | 'source'> & { pdf: Buffer; facts: ProfileFacts },
): Promise<{ report: ScreeningReport; meta: CallMeta }> {
  const { text } = await extractPdfText(new Uint8Array(input.pdf));
  const { output, meta } = await readResume(deps, { job: input.job, requirements: input.requirements, doc: input.doc, facts: input.facts, text });
  return { report: buildPanelReport({ ...input, output, text, source: 'pdf' }), meta };
}

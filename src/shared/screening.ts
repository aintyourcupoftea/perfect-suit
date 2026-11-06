import { z } from 'zod';
import { YEARS_TOLERANCE, type EngineStatus, type GapResult, type RequirementScore } from './gap.ts';
import type { Importance, RequirementCategory } from './job.ts';

/*
 * The screening panel reads a finished resume the way big-company software
 * does: the file's text alone, one requirement at a time, must-haves first.
 * It is our simulation of published rules, not any employer's real system.
 * See docs/SCREENING.md for the sources and for every assumption made here.
 */

export const SCREENING_VERSION = 'screen-v1';

/** What the blind reader returns. It classifies; every number and grade is computed in code. */
export const ScreenOutputSchema = z.object({
  readings: z
    .array(
      z.object({
        requirementId: z.string().max(16),
        verdict: z
          .enum(['met', 'partly', 'not_shown', 'not_met'])
          .describe(
            'met = the text proves it through described work, a credential or dated history; partly = only named (a skills list, a summary claim), or narrower, shorter or older than asked; not_shown = the text does not say; not_met = the text shows it is not met.',
          ),
        quote: z.string().max(500).nullable().describe('The exact words from the resume that best prove it, one excerpt from one line. Null when nothing does.'),
        reason: z.string().max(400).describe('One plain sentence to the candidate ("you") on what was found or is missing.'),
        yearsShown: z.number().min(0).max(60).nullable().describe('If the requirement states years: the years the dated roles in the text show for it. Otherwise null.'),
      }),
    )
    .max(80),
  recruiter: z.object({
    decision: z.enum(['advance', 'maybe', 'hold']),
    reason: z.string().max(500).describe('Two sentences at most, to the candidate ("you"): what decided it.'),
  }),
  doubts: z
    .array(
      z.object({
        quote: z.string().max(400).describe('The exact words from the resume.'),
        concern: z.string().max(300).describe('Why a skeptical reader would not take this at face value.'),
        serious: z.boolean().describe('True only if a reader would suspect this is inflated or untrue: scope or title beyond what the dates allow, or a contradiction with another line. False if they would simply want more detail.'),
      }),
    )
    .max(8),
  numberQuestions: z
    .array(
      z.object({
        quote: z.string().max(500).describe('The exact line from the resume.'),
        question: z.string().max(200).describe('One short, specific question whose honest answer would put a real number on this line. Never suggest a value.'),
      }),
    )
    .max(8),
});
export type ScreenOutput = z.infer<typeof ScreenOutputSchema>;

export type Grade = 'A' | 'B' | 'C' | 'D';
export type Verdict = 'elite' | 'strong' | 'at_risk' | 'held';
export type ScreenVerdict = ScreenOutput['readings'][number]['verdict'];
/** 0 not shown, 1 only named, 2 used in described work, 3 used with a number or settled by a credential. */
export type ProofDepth = 0 | 1 | 2 | 3;
/** What would close it: show it (the evidence exists), prove it, answer, or nothing wording can do (years, a real gap). */
export type Fix = 'none' | 'show' | 'prove' | 'answer' | 'years' | 'real_gap';
export type ProofPlace = 'experience' | 'projects' | 'summary' | 'skills' | 'headline' | 'education' | 'certifications' | 'other';

export interface ScreenedRequirement {
  requirementId: string;
  text: string;
  importance: Importance;
  category: RequirementCategory;
  share: number;
  /** Counted as a must-have or nice-to-have. Working-style items can't be proven from a page, so they aren't. */
  screenable: boolean;
  verdict: ScreenVerdict;
  depth: ProofDepth;
  where: ProofPlace | null;
  quote: string | null;
  reason: string;
  /** The person's measured status, from their whole profile and answers. */
  measured: EngineStatus | null;
  fix: Fix;
  fixNote: string | null;
  yearsRequired: number | null;
  yearsShown: number | null;
}

export interface ScreeningCheck {
  id: string;
  label: string;
  status: 'pass' | 'warning' | 'fail';
  detail: string;
}

export interface NumberQuestion {
  /** Stable key for saving the answer to the profile. */
  key: string;
  quote: string;
  question: string;
}

export interface ScreeningReport {
  version: string;
  checkedAt: string;
  /** What was read: the exported PDF's text, as a parser sees it. */
  source: 'pdf' | 'draft';
  /** The resume revision that was read. A later edit makes the report out of date. */
  documentRevision: number;
  verdict: Verdict;
  verdictReason: string;
  grade: Grade;
  mustHaves: { total: number; met: number; partly: number; notMet: number };
  niceToHaves: { total: number; met: number };
  /** The weighted gap as the file alone shows it, next to the gap measured from the whole profile. */
  visibleGap: number;
  measuredGap: number;
  floor: { depth: ProofDepth; requirement: string | null };
  ceiling: { depth: ProofDepth; requirement: string | null };
  recruiter: ScreenOutput['recruiter'];
  doubts: ScreenOutput['doubts'];
  checks: ScreeningCheck[];
  numbers: { bullets: number; withNumbers: number };
  requirements: ScreenedRequirement[];
  /** Requirements a form answers, not a resume (work authorisation, clearances, licences). */
  formOnly: string[];
  numberQuestions: NumberQuestion[];
  /** The panel's first read of the draft, and whether a revision pass closed what it could not see. */
  firstRead: { grade: Grade; met: number; total: number } | null;
  strengthened: boolean;
}

export const DEPTH_LABEL: Record<ProofDepth, string> = {
  0: 'Not shown',
  1: 'Only named',
  2: 'Used in work',
  3: 'Proven with numbers',
};

export const VERDICT_LABEL: Record<Verdict, string> = { elite: 'Elite', strong: 'Strong', at_risk: 'At risk', held: 'Held' };

/** The share of bullets that must carry a real number for a resume to count as elite. */
export const ELITE_NUMBERS_SHARE = 1 / 3;
/** More doubts than this, of the kind that suggest a line is inflated, and a resume isn't elite. */
export const ELITE_MAX_SERIOUS_DOUBTS = 1;

/**
 * Must-haves first, as Workday's published Spotlight rule does it:
 *   A: all basic qualifications, most preferred ones, and a good average match
 *   B: all basic qualifications
 *   C: most but not all basic qualifications
 *   D: not most of them
 * Workday doesn't publish what "most" or the average's threshold are. Here
 * "most" means more than half, an item only partly shown counts as half, and
 * a good average means a visible gap of at most half the person's limit.
 */
export function gradeOf(input: {
  required: { met: number; partly: number; total: number };
  preferred: { met: number; total: number };
  gap: number;
  threshold: number;
}): Grade {
  const { required: r, preferred: p } = input;
  if (r.met >= r.total) {
    const mostPreferred = p.total === 0 || p.met * 2 > p.total;
    return mostPreferred && input.gap <= input.threshold / 2 ? 'A' : 'B';
  }
  return (r.met + r.partly / 2) * 2 > r.total ? 'C' : 'D';
}

/** Working style can't be proven from a page, and legal status belongs on the form. */
export const SOFT_CATEGORIES: ReadonlySet<RequirementCategory> = new Set<RequirementCategory>(['soft_skill', 'other']);

/* ------------------------------------------------------------------------- */
/* Before tailoring: what the person's own record allows.                     */
/* ------------------------------------------------------------------------- */

export interface OutlookItem {
  requirementId: string;
  text: string;
  note: string;
  /** The person already said they have only some of this, so an added line keeps that. */
  limited?: boolean;
}

export interface MustHaveOutlook {
  total: number;
  /** Evidenced today, in the profile or by the person's word. */
  met: number;
  /** The best grade a resume can reach for this job if every open question is answered yes. */
  bestGrade: Grade;
  /** Wording can't change these: years the dates don't show, things the person said they don't have. */
  blockers: OutlookItem[];
  /** The profile doesn't settle these. An honest answer could. */
  open: OutlookItem[];
  /** "Yes" with nothing behind it: true, but invisible to a screener. */
  needsProof: OutlookItem[];
  formOnly: string[];
}

/** A short answer like "Ofc. I know them." gives a writer nothing to put on the page. */
export const MIN_PROOF_CHARS = 25;

const hasWorkEvidence = (r: Pick<RequirementScore, 'evidenceRefs'>): boolean => r.evidenceRefs.some((id) => !id.startsWith('U'));

/** True when the dates can't reach the years this item asks for, whatever else is answered. */
export function yearsOutOfReach(r: Pick<RequirementScore, 'yearsRequired' | 'shortfall' | 'candidateYears'>, careerYears: number | null): boolean {
  if (!r.yearsRequired || r.shortfall.min <= 0) return false;
  const shown = r.candidateYears ?? careerYears;
  return shown !== null && shown / r.yearsRequired < YEARS_TOLERANCE;
}

/** What the dates show: never more than the whole career, whatever an estimate said. */
export function yearsShownNote(estimate: number | null, careerYears: number | null): string {
  const shown = estimate === null ? careerYears : careerYears === null ? estimate : Math.min(estimate, careerYears);
  return `Your dates show about ${shown} years`;
}

/**
 * Read a job's gap the way a must-have-first screener would. A compensatory
 * score hides this: "3-5 years" against 1.9 costs six points of a 10% gap,
 * but it still stops that resume reaching a B.
 */
export function mustHaveOutlook(
  gap: GapResult,
  opts: { formOnly: ReadonlySet<string>; confirmations: ReadonlyArray<{ conceptKey: string; details: string | null }>; careerYears: number | null },
): MustHaveOutlook {
  const details = new Map(opts.confirmations.map((c) => [c.conceptKey, c.details?.trim() ?? '']));
  const screenable = gap.requirements.filter((r) => !opts.formOnly.has(r.requirementId) && !SOFT_CATEGORIES.has(r.category));
  const required = screenable.filter((r) => r.importance === 'required');
  const preferred = screenable.filter((r) => r.importance === 'preferred');
  const out: MustHaveOutlook = {
    total: required.length,
    met: 0,
    bestGrade: 'D',
    blockers: [],
    open: [],
    needsProof: [],
    formOnly: gap.requirements.filter((r) => opts.formOnly.has(r.requirementId)).map((r) => r.text),
  };
  let reachable = 0;
  let limited = 0;
  const item = (r: RequirementScore, note: string): OutlookItem => ({ requirementId: r.requirementId, text: r.text, note });
  for (const r of required) {
    if (yearsOutOfReach(r, opts.careerYears)) {
      out.blockers.push(item(r, `${yearsShownNote(r.candidateYears, opts.careerYears)} against ${r.yearsRequired} asked. Wording can’t change that.`));
    } else if (r.status === 'contradicted' || r.status === 'user_denied') {
      out.blockers.push(item(r, r.status === 'user_denied' ? 'You told us you don’t have this. If that undersells you, change the answer; otherwise a small real project is the honest way in.' : 'Your record shows this isn’t met.'));
    } else if (r.status === 'user_limited') {
      limited++;
      out.open.push({ ...item(r, 'You said you have some. Say exactly what, so a screener can give you credit for it.'), limited: true });
    } else if (r.status === 'unknown' || r.status === 'inferred' || r.status === 'partial') {
      reachable++;
      out.open.push(item(r, r.status === 'partial' ? 'Your profile only names this. Say where you used it.' : 'Your profile doesn’t settle this. If you have done it, say where.'));
    } else {
      out.met++;
      reachable++;
      if (r.status === 'user_confirmed' && !hasWorkEvidence(r) && (details.get(r.conceptKey) ?? '').length < MIN_PROOF_CHARS) {
        out.needsProof.push(item(r, 'You said yes, but a screener can’t see that. One line: which role, what you did, and any real number.'));
      }
    }
  }
  const met = (r: RequirementScore): boolean => r.status === 'demonstrated' || r.status === 'user_confirmed' || r.status === 'unknown' || r.status === 'inferred';
  out.bestGrade = gradeOf({
    required: { met: reachable, partly: limited, total: required.length },
    preferred: { met: preferred.filter(met).length, total: preferred.length },
    gap: gap.range.min,
    threshold: gap.threshold,
  });
  return out;
}

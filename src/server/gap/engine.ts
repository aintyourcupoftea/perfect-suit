import {
  METHODOLOGY_VERSION,
  type Band,
  type ClarificationPrompt,
  type Confidence,
  type Decision,
  type EngineStatus,
  type GapResult,
  type RequirementScore,
  type Shortfall,
} from '../../shared/gap.ts';
import type { NormalizedRequirement, RequirementAssessment } from '../../shared/job.ts';
import type { Confirmation } from '../../shared/profile.ts';
import { conceptParts, mentions, normalizeConceptKey, type TermIndex } from '../text/concepts.ts';
import { isPersonalGate, yearsStated } from './normalize.ts';
import {
  baseWeight,
  CONFIDENCE_BANDS,
  EMPHASIS_MULTIPLIER,
  GENERIC_CONCEPTS,
  GROUP_CAP_FACTOR,
  MATERIAL_IMPACT_POINTS,
  MAX_CLARIFICATIONS,
  MIN_COVERAGE_TO_DECIDE,
  OPTIONAL_SHARE_CAP,
  SOFT_SHARE_CAP,
  STATUS_PROFILE,
  YEARS_TOLERANCE,
} from './weights.ts';

export interface FittingAnswer {
  requirementId: string;
  answer: 'yes' | 'some' | 'no' | 'skip';
  years: number | null;
  details: string | null;
  answeredAt: string;
}

export interface GapInput {
  requirements: NormalizedRequirement[];
  assessments: RequirementAssessment[];
  confirmations: Confirmation[];
  answers: FittingAnswer[];
  /** Citation ids that exist in the profile (E1.2, P1, U3, ...). */
  validRefs: Set<string>;
  totalYearsExperience: number | null;
  threshold: number;
  now?: Date;
  /** Date span of each experience entry (E1, E2…) in months, to measure the years cited evidence covers. */
  roleSpans?: Record<string, { start: number; end: number }>;
  /** What the profile mentions anywhere, and in described work only, for sanity checks on "demonstrated". */
  terms?: { all: TermIndex; work: TermIndex; listedOnly: Set<string> };
}

interface Working {
  req: NormalizedRequirement;
  status: EngineStatus;
  statusSource: RequirementScore['statusSource'];
  shortfall: Shortfall;
  certainty: number;
  baseWeight: number;
  weight: number;
  evidenceRefs: string[];
  evidenceSummary: string;
  candidateYears: number | null;
  notes: string[];
  question: string | null;
  answered: boolean;
}

const round1 = (n: number): number => Math.round(n * 10) / 10;
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

function profileFor(status: EngineStatus): { shortfall: Shortfall; certainty: number } {
  const p = STATUS_PROFILE[status];
  return { shortfall: { ...p.shortfall }, certainty: p.certainty };
}

/** Apply a user statement (answer or stored confirmation) to a requirement. */
function applyUserStatement(
  w: Working,
  status: 'confirmed' | 'limited' | 'denied',
  years: number | null,
  source: string,
  details: string | null,
): void {
  const req = w.req;
  // The person's own words become the evidence; the resume reading stays as context.
  if (details && details.trim()) {
    if (w.statusSource === 'ai' || w.statusSource === 'rule') w.notes.push(`From your resume: ${w.evidenceSummary}`);
    w.evidenceSummary = `You said: ${details.trim()}`;
  }
  if (status === 'denied') {
    Object.assign(w, { status: 'user_denied', statusSource: 'user' }, profileFor('user_denied'));
    w.notes.push(`You said you don't have this (${source}).`);
    return;
  }
  if (status === 'limited') {
    Object.assign(w, { status: 'user_limited', statusSource: 'user' }, profileFor('user_limited'));
    w.notes.push(`You reported some, but limited, experience (${source}).`);
    return;
  }
  Object.assign(w, { status: 'user_confirmed', statusSource: 'user' }, profileFor('user_confirmed'));
  w.notes.push(`You confirmed this (${source}).`);
  if (req.yearsRequired && years !== null && years / req.yearsRequired < YEARS_TOLERANCE) {
    const gap = clamp01(1 - years / req.yearsRequired);
    Object.assign(w, { status: 'user_limited', statusSource: 'user', certainty: 1, shortfall: { min: gap, central: gap, max: gap } });
    w.notes.push(`You reported ${years} years against ${req.yearsRequired} asked.`);
  }
}

function weigh(items: Working[]): void {
  for (const w of items) {
    w.baseWeight = baseWeight(w.req.importance, w.req.category);
    w.weight = w.baseWeight * (EMPHASIS_MULTIPLIER[w.req.emphasis] ?? 1);
  }
  // Cap clusters of overlapping requirements (e.g. AWS, AWS Lambda, AWS S3).
  const groups = new Map<string, Working[]>();
  for (const w of items) {
    if (!w.req.group) continue;
    const list = groups.get(w.req.group) ?? [];
    list.push(w);
    groups.set(w.req.group, list);
  }
  for (const [group, members] of groups) {
    if (members.length < 2) continue;
    const total = members.reduce((s, m) => s + m.weight, 0);
    const cap = GROUP_CAP_FACTOR * Math.max(...members.map((m) => m.weight));
    if (total <= cap) continue;
    const factor = cap / total;
    for (const m of members) {
      m.weight *= factor;
      m.notes.push(`Weight shared with overlapping "${group}" requirements.`);
    }
  }
  capShare(items, (w) => w.req.category === 'soft_skill' || w.req.category === 'other', SOFT_SHARE_CAP, 'Working-style items share at most a fifth of the score.');
  capShare(items, (w) => w.req.importance !== 'required', OPTIONAL_SHARE_CAP, 'Nice-to-haves share at most two fifths of the score.');
}

function capShare(items: Working[], pick: (w: Working) => boolean, maxShare: number, note: string): void {
  const capped = items.filter(pick);
  const capTotal = capped.reduce((s, w) => s + w.weight, 0);
  const rest = items.reduce((s, w) => s + w.weight, 0) - capTotal;
  if (capTotal === 0 || rest === 0 || capTotal / (capTotal + rest) <= maxShare) return;
  const factor = (maxShare * rest) / ((1 - maxShare) * capTotal);
  for (const w of capped) {
    w.weight *= factor;
    w.notes.push(note);
  }
}

/** Years covered by the dated roles a set of citations points into (overlaps count once), or null if none are dated. */
function citedYears(refs: string[], spans: GapInput['roleSpans']): number | null {
  if (!spans) return null;
  const intervals = [...new Set(refs.map((r) => r.split('.')[0]!))]
    .map((id) => spans[id])
    .filter((x): x is { start: number; end: number } => Boolean(x))
    .sort((a, b) => a.start - b.start);
  if (!intervals.length) return null;
  let months = 0;
  let [cs, ce] = [intervals[0]!.start, intervals[0]!.end];
  for (const iv of intervals.slice(1)) {
    if (iv.start <= ce) ce = Math.max(ce, iv.end);
    else {
      months += ce - cs + 1;
      [cs, ce] = [iv.start, iv.end];
    }
  }
  months += ce - cs + 1;
  return months / 12;
}

/** A single named technology or tool ("kubernetes", "grpc", "c#"), as opposed to a broad capability. */
function namedTerm(key: string): boolean {
  return !key.includes('-') || conceptParts(key).length === 1;
}

/** When the model assessed one requirement twice, keep the more cautious reading. */
const CAUTION: Record<RequirementAssessment['status'], number> = { contradicted: 4, unknown: 3, partial: 2, inferred: 1, demonstrated: 0 };

function bandFor(score: number, threshold: number): Band {
  if (score > threshold) return 'outside';
  if (score > threshold - Math.max(1, Math.round(threshold * 0.1))) return 'at_limit';
  if (score <= threshold / 2) return 'strong';
  return 'stretch';
}

function confidenceFor(coverage: number): Confidence {
  if (coverage >= CONFIDENCE_BANDS.high) return 'high';
  if (coverage >= CONFIDENCE_BANDS.medium) return 'medium';
  return 'low';
}

function defaultQuestion(req: NormalizedRequirement): string {
  const label = req.text.replace(/\.$/, '');
  if (req.yearsRequired) return `Do you have ${req.yearsRequired}+ years of hands-on experience for: ${label}?`;
  if (req.category === 'certification_education' || req.category === 'mandatory_qualification') return `Do you meet this requirement: ${label}?`;
  return `Do you have practical experience with this: ${label}?`;
}

/**
 * Deterministic, explainable gap score. The AI only classifies evidence per
 * requirement; this function owns every number: weights, shortfalls, the
 * aggregate score, its range, evidence coverage and the threshold decision.
 *
 *   G = 100 × Σ wᵢ·gᵢ / Σ wᵢ
 *
 * computed with the central shortfall for the headline, and with min/max
 * shortfalls for the range a user's answers could still move it through.
 */
export function computeGap(input: GapInput): GapResult {
  const now = (input.now ?? new Date()).toISOString();
  const threshold = input.threshold;
  const assessById = new Map<string, RequirementAssessment>();
  for (const a of input.assessments) {
    const prev = assessById.get(a.requirementId);
    if (!prev || CAUTION[a.status] > CAUTION[prev.status]) assessById.set(a.requirementId, a);
  }
  const answerById = new Map(input.answers.map((a) => [a.requirementId, a]));
  const confirmationByKey = new Map(input.confirmations.map((c) => [normalizeConceptKey(c.conceptKey), c]));
  const careerCap = input.totalYearsExperience === null ? null : input.totalYearsExperience + 0.5;

  const items: Working[] = input.requirements.map((req) => {
    const w: Working = {
      req,
      status: 'unknown',
      statusSource: 'none',
      ...profileFor('unknown'),
      baseWeight: 0,
      weight: 0,
      evidenceRefs: [],
      evidenceSummary: 'Not assessed yet.',
      candidateYears: null,
      notes: [],
      question: null,
      answered: false,
    };
    const a = assessById.get(req.id);
    const key = req.conceptKey;
    const terms = input.terms;
    const rule = (status: EngineStatus, note: string): void => {
      Object.assign(w, { status, statusSource: 'rule' }, profileFor(status));
      w.notes.push(note);
    };
    if (a) {
      const refs = a.evidenceRefs.filter((r) => input.validRefs.has(r));
      Object.assign(w, { status: a.status, statusSource: 'ai' }, profileFor(a.status));
      w.evidenceRefs = refs;
      w.evidenceSummary = a.evidenceSummary;
      w.question = a.clarifyingQuestion;
      // Evidence checks, in order. Each can only lower the AI's reading, never raise it.
      if (req.hardPrerequisite && isPersonalGate(req) && !refs.some((r) => r.startsWith('U'))) {
        if (a.status !== 'unknown') rule('unknown', 'Work authorisation, clearances and licences can’t be read from a resume, so this needs your own answer.');
      } else if (a.status === 'demonstrated' && refs.length === 0) {
        rule('inferred', 'No verifiable evidence was cited, so this is treated as unconfirmed.');
      } else if (a.status === 'demonstrated' && terms && req.category === 'technical_skill' && namedTerm(key) && !mentions(terms.all, key)) {
        rule('inferred', 'Your profile never mentions this by name, so it is treated as unconfirmed.');
      } else if (a.status === 'demonstrated' && terms && req.category === 'technical_skill' && terms.listedOnly.has(key) && !mentions(terms.work, key)) {
        rule('partial', 'This is listed in your skills but not described in any role or project.');
      } else if (a.status === 'contradicted' && refs.length === 0 && !req.yearsRequired) {
        rule('unknown', 'Nothing cited in your profile rules this out, so it is treated as open.');
      }
      // Years can reduce credit, never add it: the AI's count, no more than the cited roles span, no more than the whole career.
      if (req.yearsRequired && req.yearsRequired > 0) {
        const cited = citedYears(refs, input.roleSpans);
        let years = a.candidateYears !== null && cited !== null ? Math.min(a.candidateYears, cited + 0.25) : (a.candidateYears ?? cited);
        if (years !== null && careerCap !== null) years = Math.min(years, careerCap);
        w.candidateYears = years === null ? null : round1(years);
        if (w.status === 'demonstrated' || w.status === 'partial' || w.status === 'inferred') {
          if (years !== null && years / req.yearsRequired < YEARS_TOLERANCE) {
            const gap = Math.min(0.85, Math.max(0.15, 1 - years / req.yearsRequired));
            const central = w.status === 'partial' ? Math.max(0.5, gap) : gap;
            Object.assign(w, { status: 'partial', statusSource: 'rule', certainty: 0.8, shortfall: { min: central, central, max: central } });
            w.notes.push(`Evidenced about ${round1(years)} years against ${req.yearsRequired} asked.`);
          } else if (years === null && w.status === 'demonstrated') {
            rule('inferred', 'Evidence of this was found, but not for how long, so the years asked are unconfirmed.');
          }
        }
      }
    }
    // A saved "yes" that never said for how long can't settle a years requirement on its own.
    const savedRaw = GENERIC_CONCEPTS.has(key) ? undefined : confirmationByKey.get(key);
    const yesWithoutYears = Boolean(savedRaw && req.yearsRequired && savedRaw.status === 'confirmed' && savedRaw.years === null);
    // A saved "no" to "2-4 years of DevOps" says nothing about "1+ year of DevOps" or about DevOps itself: the dates settle those.
    // A plain "no" to Azure still means no, on a job asking for three years of it too.
    const noAboutYears = Boolean(savedRaw && savedRaw.status === 'denied' && yearsStated(savedRaw.label) !== null);
    const stored = yesWithoutYears || noAboutYears ? undefined : savedRaw;
    if (yesWithoutYears) {
      if (w.status === 'unknown' || w.status === 'contradicted') rule('inferred', 'You confirmed this before, but not for how long; the years asked here are still open.');
      else w.notes.push('You confirmed this before, but not for how long; the years asked here are still open.');
    }
    // No career is longer than the person's whole career: cap credit on any years requirement they haven't answered.
    if (req.yearsRequired && req.yearsRequired > 0 && careerCap !== null) {
      const ratio = careerCap / req.yearsRequired;
      if (ratio < YEARS_TOLERANCE) {
        const floor = clamp01(1 - ratio);
        if (w.shortfall.min < floor || w.shortfall.central < floor) {
          w.shortfall = { min: Math.max(w.shortfall.min, floor), central: Math.max(w.shortfall.central, floor), max: Math.max(w.shortfall.max, floor) };
          w.notes.push(`Your whole career is about ${round1(careerCap - 0.5)} years, against ${req.yearsRequired} asked.`);
        }
      }
    }
    // An answer given for this job wins over a statement saved earlier.
    const ans = answerById.get(req.id);
    if (ans && ans.answer !== 'skip') {
      w.answered = true;
      const status = ans.answer === 'yes' ? 'confirmed' : ans.answer === 'some' ? 'limited' : 'denied';
      applyUserStatement(w, status, ans.answer === 'no' ? null : ans.years, 'your answer', ans.details);
    } else if (stored) {
      w.answered = true;
      applyUserStatement(w, stored.status, stored.years, 'saved in your profile', stored.details);
    } else if (ans) {
      w.answered = true;
      w.notes.push('You skipped this question.');
    }
    return w;
  });

  weigh(items);
  const totalWeight = items.reduce((s, w) => s + w.weight, 0);
  const pct = (fn: (w: Working) => number): number =>
    totalWeight === 0 ? 0 : (100 * items.reduce((s, w) => s + w.weight * fn(w), 0)) / totalWeight;

  const raw = pct((w) => w.shortfall.central);
  const scoreExact = round1(raw);
  // Round once, from the unrounded value: 30.45 is 30, not 30.5 then 31.
  const score = Math.round(raw);
  const range = { min: Math.round(pct((w) => w.shortfall.min)), max: Math.round(pct((w) => w.shortfall.max)) };
  const coverage = Math.round(pct((w) => w.certainty));

  const scores: RequirementScore[] = items.map((w) => {
    const share = totalWeight === 0 ? 0 : (100 * w.weight) / totalWeight;
    return {
      requirementId: w.req.id,
      text: w.req.text,
      category: w.req.category,
      importance: w.req.importance,
      hardPrerequisite: w.req.hardPrerequisite,
      conceptKey: w.req.conceptKey,
      group: w.req.group,
      emphasis: w.req.emphasis,
      baseWeight: w.baseWeight,
      weight: round1(w.weight * 100) / 100,
      share: round1(share),
      status: w.status,
      statusSource: w.statusSource,
      shortfall: w.shortfall,
      certainty: w.certainty,
      contribution: round1((share * w.shortfall.central)),
      evidenceRefs: w.evidenceRefs,
      evidenceSummary: w.evidenceSummary,
      yearsRequired: w.req.yearsRequired,
      candidateYears: w.candidateYears,
      notes: w.notes,
    };
  });
  const shareOf = new Map(scores.map((s) => [s.requirementId, s.share]));

  /* ----------------------- clarification questions ----------------------- */
  // A mandatory prerequisite the analysis reads as unmet is still the person's to correct.
  const askable = items.filter(
    (w) =>
      !w.answered &&
      w.statusSource !== 'user' &&
      (w.status === 'unknown' || w.status === 'inferred' || w.status === 'partial' || (w.status === 'contradicted' && w.req.hardPrerequisite)),
  );
  const reduceBy = (w: Working): number => ((shareOf.get(w.req.id) ?? 0) * w.shortfall.central);
  const increaseBy = (w: Working): number => ((shareOf.get(w.req.id) ?? 0) * (1 - w.shortfall.central));
  const flips = new Set<string>();
  if (score > threshold) {
    let acc = 0;
    for (const w of [...askable].sort((a, b) => reduceBy(b) - reduceBy(a))) {
      if (reduceBy(w) <= 0) break;
      flips.add(w.req.id);
      acc += reduceBy(w);
      if (Math.round(scoreExact - acc) <= threshold) break;
    }
    if (Math.round(scoreExact - acc) > threshold) flips.clear();
  } else {
    let acc = 0;
    for (const w of [...askable].sort((a, b) => increaseBy(b) - increaseBy(a))) {
      if (increaseBy(w) <= 0) break;
      flips.add(w.req.id);
      acc += increaseBy(w);
      if (Math.round(scoreExact + acc) > threshold) break;
    }
    if (Math.round(scoreExact + acc) <= threshold) flips.clear();
  }
  const clarifications: ClarificationPrompt[] = askable
    .map((w): ClarificationPrompt | null => {
      const impact = round1(Math.max(reduceBy(w), increaseBy(w)));
      let reason: ClarificationPrompt['reason'] | null = null;
      if (w.req.hardPrerequisite) reason = 'hard_prerequisite';
      else if (flips.has(w.req.id)) reason = 'could_change_decision';
      else if (impact >= MATERIAL_IMPACT_POINTS && w.req.importance !== 'bonus') reason = 'high_impact';
      if (!reason) return null;
      return {
        requirementId: w.req.id,
        conceptKey: w.req.conceptKey,
        label: w.req.text,
        question: w.question?.trim() || defaultQuestion(w.req),
        asksYears: w.req.yearsRequired !== null,
        yearsRequired: w.req.yearsRequired,
        impact,
        reason,
      };
    })
    .filter((c): c is ClarificationPrompt => c !== null)
    .sort((a, b) => {
      const rank = { hard_prerequisite: 0, could_change_decision: 1, high_impact: 2 } as const;
      return rank[a.reason] - rank[b.reason] || b.impact - a.impact;
    })
    .slice(0, MAX_CLARIFICATIONS);

  /* ------------------------------- decision ------------------------------ */
  const hard = items.filter((w) => w.req.hardPrerequisite);
  const failedHard = hard.filter((w) => w.status === 'user_denied' || w.status === 'contradicted');
  const pendingHard = clarifications.filter((c) => c.reason === 'hard_prerequisite');
  const unconfirmedHard = hard.filter((w) => w.answered && (w.status === 'unknown' || w.status === 'inferred'));
  const partlyMetHard = hard.filter((w) => w.status === 'user_limited' || w.status === 'partial');
  const band = bandFor(score, threshold);
  let decision: Decision;
  let decisionReason: string;
  if (items.length === 0) {
    decision = 'insufficient_data';
    decisionReason = 'No requirements were found to measure against. Add the role’s requirements or paste the full job description.';
  } else if (failedHard.length > 0) {
    decision = 'blocked_prerequisite';
    decisionReason = `${failedHard.map((w) => `“${w.req.text}”`).join(' and ')} ${failedHard.length > 1 ? 'are mandatory prerequisites' : 'is a mandatory prerequisite'} you don't currently meet, so this role is blocked regardless of the overall score.`;
  } else if (pendingHard.length > 0) {
    decision = 'needs_clarification';
    decisionReason = `The posting treats ${pendingHard.map((c) => `“${c.label}”`).join(' and ')} as mandatory, and your profile doesn't say whether you meet ${pendingHard.length > 1 ? 'them' : 'it'}.`;
  } else if (score <= threshold) {
    const uncertain = coverage < MIN_COVERAGE_TO_DECIDE && range.max > threshold && clarifications.length > 0;
    if (uncertain) {
      decision = 'needs_clarification';
      decisionReason = `The estimate is ${score}%, but much of it rests on requirements your profile doesn't cover. A few answers will settle whether it's within your ${threshold}% limit.`;
    } else {
      decision = 'eligible';
      decisionReason =
        band === 'strong'
          ? 'Strong match: your evidenced experience covers most of what this role asks for.'
          : band === 'stretch'
            ? `A credible stretch: within your ${threshold}% limit, with gaps worth preparing for.`
            : `At your ${threshold}% limit. Proceed with care — make the most of your strongest evidence and prepare for the gaps.`;
      if (unconfirmedHard.length > 0) {
        decisionReason += ` You haven't confirmed ${unconfirmedHard.map((w) => `“${w.req.text}”`).join(' and ')}, which the employer lists as mandatory.`;
      }
      if (partlyMetHard.length > 0) {
        decisionReason += ` ${partlyMetHard.map((w) => `“${w.req.text}”`).join(' and ')} ${partlyMetHard.length > 1 ? 'are' : 'is'} mandatory and only partly met — check the posting's exact wording before you apply.`;
      }
    }
  } else if (range.min <= threshold && clarifications.some((c) => c.reason === 'could_change_decision')) {
    decision = 'needs_clarification';
    decisionReason = `The estimate is ${score}%, above your ${threshold}% limit — but your answers to a few questions could bring it within range.`;
  } else {
    decision = 'out_of_stock';
    decisionReason = `The estimated gap is ${score}%, above your ${threshold}% limit.`;
  }

  const ids = (pred: (w: Working) => boolean): string[] => items.filter(pred).map((w) => w.req.id);
  return {
    methodologyVersion: METHODOLOGY_VERSION,
    threshold,
    score,
    scoreExact,
    range,
    coverage,
    confidence: confidenceFor(coverage),
    band,
    decision,
    decisionReason,
    canGenerate: decision === 'eligible',
    requirements: scores,
    buckets: {
      strengths: ids((w) => w.status === 'demonstrated' || w.status === 'user_confirmed'),
      partial: ids((w) => w.status === 'partial' || w.status === 'user_limited'),
      confirmedGaps: ids((w) => w.status === 'user_denied' || w.status === 'contradicted'),
      unverified: ids((w) => w.status === 'unknown' || w.status === 'inferred'),
      prerequisites: ids((w) => w.req.hardPrerequisite),
    },
    clarifications,
    answeredCount: input.answers.length,
    computedAt: now,
  };
}

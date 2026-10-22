import type { EngineStatus, Shortfall } from '../../shared/gap.ts';
import type { Importance, RequirementCategory } from '../../shared/job.ts';

/**
 * Base importance weights. A mandatory licence and a "nice to have" tool are
 * not equivalent: required items weigh 2-3, preferred ~1, bonus 0.5.
 */
export const BASE_WEIGHTS: Record<Importance, Record<RequirementCategory, number>> = {
  required: {
    mandatory_qualification: 3,
    technical_skill: 3,
    experience: 3,
    certification_education: 2.5,
    domain_knowledge: 2,
    soft_skill: 1.5,
    other: 1.5,
  },
  preferred: {
    mandatory_qualification: 1.25,
    technical_skill: 1.25,
    experience: 1.25,
    certification_education: 1,
    domain_knowledge: 1,
    soft_skill: 0.75,
    other: 0.75,
  },
  bonus: {
    mandatory_qualification: 0.5,
    technical_skill: 0.5,
    experience: 0.5,
    certification_education: 0.5,
    domain_knowledge: 0.5,
    soft_skill: 0.5,
    other: 0.5,
  },
};

/** How strongly the posting stresses a requirement (1-3). */
export const EMPHASIS_MULTIPLIER: Record<number, number> = { 1: 1, 2: 1.15, 3: 1.3 };

/** Overlapping requirements (same `group`) may jointly weigh at most this multiple of the heaviest one. */
export const GROUP_CAP_FACTOR = 1.5;

/**
 * Share caps, so a long list of easy items can't dilute what the role is
 * really about: working style and "other" together carry at most 20% of the
 * score, and preferred and bonus items together at most 40% (the must-haves
 * always carry at least 60%).
 */
export const SOFT_SHARE_CAP = 0.2;
export const OPTIONAL_SHARE_CAP = 0.4;

/**
 * Concept keys too broad to carry a saved answer from one job to another
 * ("experience" in one posting is not "experience" in the next).
 */
export const GENERIC_CONCEPTS = new Set([
  'experience', 'years-of-experience', 'relevant-experience', 'professional-experience', 'work-experience', 'industry-experience',
  'domain-experience', 'domain-knowledge', 'technical-skills', 'skills', 'degree', 'relevant-degree', 'education', 'qualification',
  'qualifications', 'certification', 'certifications', 'other', 'requirements',
]);

/** Evidence years at or above this share of the stated minimum count as meeting it. */
export const YEARS_TOLERANCE = 0.85;

/**
 * Shortfall (0 = fully met, 1 = not met) and certainty for each evidence
 * status. Unknown is deliberately the midpoint with the full 0-1 range: the
 * resume not mentioning something is not evidence the person lacks it.
 */
export const STATUS_PROFILE: Record<EngineStatus, { shortfall: Shortfall; certainty: number }> = {
  demonstrated: { shortfall: { min: 0, central: 0, max: 0 }, certainty: 1 },
  user_confirmed: { shortfall: { min: 0, central: 0, max: 0 }, certainty: 1 },
  partial: { shortfall: { min: 0.5, central: 0.5, max: 0.5 }, certainty: 0.75 },
  user_limited: { shortfall: { min: 0.5, central: 0.5, max: 0.5 }, certainty: 1 },
  inferred: { shortfall: { min: 0, central: 0.25, max: 0.5 }, certainty: 0.5 },
  unknown: { shortfall: { min: 0, central: 0.5, max: 1 }, certainty: 0 },
  contradicted: { shortfall: { min: 1, central: 1, max: 1 }, certainty: 0.9 },
  user_denied: { shortfall: { min: 1, central: 1, max: 1 }, certainty: 1 },
};

export const CONFIDENCE_BANDS = { high: 80, medium: 55 };

/** Below this coverage (low confidence), ask before deciding when answers could change the outcome. */
export const MIN_COVERAGE_TO_DECIDE = CONFIDENCE_BANDS.medium;

/** A clarification is worth asking if it could move the score by at least this many points. */
export const MATERIAL_IMPACT_POINTS = 2.5;
export const MAX_CLARIFICATIONS = 6;

export function baseWeight(importance: Importance, category: RequirementCategory): number {
  return BASE_WEIGHTS[importance][category];
}

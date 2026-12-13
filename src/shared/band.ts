import type { Band } from './gap.ts';

/**
 * The band a gap falls in for a limit: the one rule every surface colours by.
 * Above the limit is outside; within a tenth of it (at least one point) is at
 * the limit; half the limit or less is strong; anything between is a stretch.
 */
export function bandFor(score: number, threshold: number): Band {
  if (score > threshold) return 'outside';
  if (score > threshold - Math.max(1, Math.round(threshold * 0.1))) return 'at_limit';
  if (score <= threshold / 2) return 'strong';
  return 'stretch';
}

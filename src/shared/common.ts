import { z } from 'zod';

/**
 * A date as it appears in a resume or job posting. `text` preserves the
 * original wording so we never "correct" a date the user wrote; year/month are
 * parsed values (null when the source does not state them).
 */
export const DatePartSchema = z.object({
  text: z.string().max(60).describe('The date exactly as written in the source, e.g. "Mar 2021", "2019", "Present".'),
  year: z.number().int().min(1950).max(2100).nullable().describe('Four-digit year, or null if not stated.'),
  month: z.number().int().min(1).max(12).nullable().describe('Month number 1-12, or null if the source gives only a year.'),
});
export type DatePart = z.infer<typeof DatePartSchema>;

export const SeniorityEnum = z.enum(['entry', 'junior', 'mid', 'senior', 'lead', 'principal', 'executive', 'unclear']);
export type Seniority = z.infer<typeof SeniorityEnum>;

/** Short identifier used to cite profile evidence, e.g. E1, E1.2, P3, D1, C2, A1, U4. */
export const EvidenceRefSchema = z.string().min(1).max(16);

export const SkillCategoryEnum = z.enum([
  'language',
  'framework',
  'library',
  'tool',
  'platform',
  'cloud',
  'database',
  'methodology',
  'domain',
  'soft',
  'other',
]);
export type SkillCategory = z.infer<typeof SkillCategoryEnum>;

/** Evidence strength for a skill found in the resume itself. */
export const ProfileEvidenceLevelEnum = z.enum(['demonstrated', 'mentioned', 'inferred']);
export type ProfileEvidenceLevel = z.infer<typeof ProfileEvidenceLevelEnum>;

export const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    action: z.string().nullable().optional(),
    details: z.unknown().optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const MODEL_CHOICES = ['sonnet', 'opus', 'haiku'] as const;
export type ModelChoice = (typeof MODEL_CHOICES)[number];
export const EFFORT_CHOICES = ['low', 'medium', 'high'] as const;
export type EffortChoice = (typeof EFFORT_CHOICES)[number];

export const DEFAULT_GAP_THRESHOLD = 30;
export const MIN_GAP_THRESHOLD = 5;
export const MAX_GAP_THRESHOLD = 60;

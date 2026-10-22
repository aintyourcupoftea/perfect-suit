import { z } from 'zod';
import { EvidenceRefSchema, SeniorityEnum } from './common.ts';

export const RequirementCategoryEnum = z.enum([
  'mandatory_qualification',
  'technical_skill',
  'experience',
  'domain_knowledge',
  'certification_education',
  'soft_skill',
  'other',
]);
export type RequirementCategory = z.infer<typeof RequirementCategoryEnum>;

export const ImportanceEnum = z.enum(['required', 'preferred', 'bonus']);
export type Importance = z.infer<typeof ImportanceEnum>;

export const RequirementSchema = z.object({
  id: z.string().max(16).describe('Identifier "R<n>" in order of appearance.'),
  text: z.string().min(1).max(300).describe('One requirement stated concisely in plain language.'),
  sourceQuote: z
    .string()
    .max(500)
    .describe('The exact words from the posting this requirement comes from (verbatim excerpt, may be partial sentence).'),
  category: RequirementCategoryEnum.describe(
    'mandatory_qualification = legal/eligibility/licence/clearance gates; technical_skill = tools, languages, platforms; experience = type/length of prior work; domain_knowledge = industry or subject knowledge; certification_education = degrees, certificates; soft_skill = interpersonal; other = anything else.',
  ),
  importance: ImportanceEnum.describe(
    'required = must-have/minimum/essential; preferred = nice-to-have/preferred/desirable/plus; bonus = mentioned in passing or "a bonus".',
  ),
  hardPrerequisite: z
    .boolean()
    .describe(
      'True ONLY for non-negotiable gates that cannot be offset by other strengths: professional licences, security clearances, legal work authorisation, a degree the posting explicitly makes mandatory, mandatory certifications. Ordinary skills are never hard prerequisites.',
    ),
  conceptKey: z
    .string()
    .min(1)
    .max(60)
    .describe('Lower-case canonical key for the underlying skill/qualification, hyphen-separated (e.g. "terraform", "python", "people-management").'),
  group: z
    .string()
    .max(60)
    .nullable()
    .describe('Broader concept this belongs to when several requirements overlap, e.g. "aws" for "AWS Lambda" and "AWS S3". Null if none.'),
  yearsRequired: z.number().min(0).max(40).nullable().describe('Minimum years stated for this requirement, or null.'),
  emphasis: z
    .number()
    .int()
    .min(1)
    .max(3)
    .describe('1 = mentioned once; 2 = clearly stressed; 3 = central to the role (in title, repeated, or called critical).'),
});
export type Requirement = z.infer<typeof RequirementSchema>;

export const JobExtractionSchema = z.object({
  company: z.string().max(200).nullable(),
  title: z.string().max(200).nullable(),
  location: z.string().max(200).nullable(),
  workArrangement: z.enum(['onsite', 'hybrid', 'remote', 'unspecified']),
  employmentType: z.string().max(80).nullable(),
  seniority: SeniorityEnum,
  summary: z.string().max(1200).nullable().describe('2-3 sentence neutral summary of the role, using only the posting.'),
  responsibilities: z.array(z.string().max(400)).max(30),
  requirements: z.array(RequirementSchema).max(60),
  applicationInstructions: z.array(z.string().max(400)).max(10).describe('Explicit instructions to applicants (documents to include, questions to answer, deadlines).'),
  compensation: z.string().max(200).nullable(),
  companyFacts: z
    .array(z.string().max(300))
    .max(10)
    .describe('Facts about the company stated in the posting itself (mission, product, size). Nothing from outside knowledge.'),
  extractionWarnings: z
    .array(z.string().max(300))
    .max(10)
    .describe('Problems with the text: looks truncated, not a job posting, expired, multiple jobs, no requirements stated.'),
});
export type JobExtraction = z.infer<typeof JobExtractionSchema>;

/** A requirement after deterministic normalisation (dedup + grouping). */
export interface NormalizedRequirement extends Requirement {
  mergedFrom: string[];
  userEdited: boolean;
}

/** The job as stored on a fitting and shown to the user for review/edit. */
export const JobDetailsSchema = z.object({
  company: z.string().max(200).nullable(),
  title: z.string().max(200).nullable(),
  location: z.string().max(200).nullable(),
  workArrangement: z.enum(['onsite', 'hybrid', 'remote', 'unspecified']),
  employmentType: z.string().max(80).nullable(),
  seniority: SeniorityEnum,
  summary: z.string().max(1200).nullable(),
  responsibilities: z.array(z.string().max(400)).max(30),
  applicationInstructions: z.array(z.string().max(400)).max(10),
  compensation: z.string().max(200).nullable(),
  companyFacts: z.array(z.string().max(300)).max(10),
  extractionWarnings: z.array(z.string().max(300)).max(10),
});
export type JobDetails = z.infer<typeof JobDetailsSchema>;

/* ------------------------------------------------------------------------- */
/* Evidence matching (AI) — assessment only; scoring happens in code.         */
/* ------------------------------------------------------------------------- */

export const MatchStatusEnum = z.enum(['demonstrated', 'partial', 'inferred', 'unknown', 'contradicted']);
export type MatchStatus = z.infer<typeof MatchStatusEnum>;

export const RequirementAssessmentSchema = z.object({
  requirementId: z.string().max(16),
  status: MatchStatusEnum.describe(
    'demonstrated = profile shows clear, specific evidence; partial = some evidence but weaker/shorter/narrower than asked, or only listed without supporting work; inferred = reasonably implied by related work but not stated; unknown = the profile simply does not say (absence is NOT proof of lacking it); contradicted = the profile positively shows it is not met (e.g. requires 8 years, career totals 3; requires a PhD, highest degree is a BSc), or the user denied it.',
  ),
  evidenceRefs: z.array(EvidenceRefSchema).max(10).describe('Citation ids (E1.2, P1, D1, C1, U3...) supporting the assessment. Must exist in the profile.'),
  evidenceSummary: z.string().max(400).describe('One sentence naming the concrete evidence, or what is missing.'),
  candidateYears: z.number().min(0).max(60).nullable().describe('If the requirement states years: evidenced years from role dates. Otherwise null.'),
  clarifyingQuestion: z
    .string()
    .max(300)
    .nullable()
    .describe('For unknown/inferred/partial: one specific question whose answer would settle it. Otherwise null.'),
});
export type RequirementAssessment = z.infer<typeof RequirementAssessmentSchema>;

export const RecommendationSchema = z.object({
  requirementId: z.string().max(16),
  whyItMatters: z.string().max(400),
  action: z.string().max(400).describe('The most practical next step.'),
  practiceProject: z.string().max(500).nullable().describe('A concrete exercise or small project that would build and demonstrate it.'),
  evidenceToProduce: z.string().max(400).describe('What credible evidence the person could show afterwards.'),
  resource: z
    .string()
    .max(200)
    .nullable()
    .describe('Name of a well-known official learning resource (no URLs), or null.'),
  effort: z.enum(['days', 'weeks', 'months']),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

export const MatchResultSchema = z.object({
  assessments: z.array(RequirementAssessmentSchema).max(80),
  recommendations: z.array(RecommendationSchema).max(40).describe('One per requirement that is not demonstrated, most important first.'),
  fitNarrative: z.string().max(900).describe('2-3 honest sentences on how this person fits the role, citing strengths and the main gap.'),
});
export type MatchResult = z.infer<typeof MatchResultSchema>;

import { z } from 'zod';
import {
  DatePartSchema,
  EvidenceRefSchema,
  ProfileEvidenceLevelEnum,
  SeniorityEnum,
  SkillCategoryEnum,
} from './common.ts';

/* ------------------------------------------------------------------------- */
/* Facts: what the resume actually says. Produced by the extraction pass and  */
/* editable by the user. Every list item carries a short citation id.         */
/* ------------------------------------------------------------------------- */

export const HighlightSchema = z.object({
  id: z.string().max(16).describe('Citation id "<experienceId>.<n>", e.g. "E1.3".'),
  text: z
    .string()
    .max(600)
    .describe('The bullet/achievement as written in the resume. Keep the original wording; only fix broken line wraps.'),
  skills: z.array(z.string().max(60)).max(15).describe('Skills, tools or technologies this bullet explicitly demonstrates.'),
  metrics: z
    .array(z.string().max(60))
    .max(8)
    .describe('Numbers/quantities stated in this bullet, copied verbatim (e.g. "40%", "$2M", "12 engineers"). Empty if none.'),
});
export type Highlight = z.infer<typeof HighlightSchema>;

export const ExperienceSchema = z.object({
  id: z.string().max(16).describe('Citation id "E<n>" in resume order: E1, E2, ...'),
  employer: z.string().max(200),
  title: z.string().max(200),
  location: z.string().max(200).nullable(),
  employmentType: z.string().max(60).nullable().describe('e.g. Full-time, Contract, Internship. Null if not stated.'),
  start: DatePartSchema.nullable(),
  end: DatePartSchema.nullable().describe('Null when the role is current or no end date is given.'),
  isCurrent: z.boolean().describe('True only if the resume says Present/Current/Now for this role.'),
  description: z.string().max(1500).nullable().describe('Any role summary paragraph as written. Null if none.'),
  highlights: z.array(HighlightSchema).max(30),
});
export type Experience = z.infer<typeof ExperienceSchema>;

export const ProjectSchema = z.object({
  id: z.string().max(16).describe('Citation id "P<n>".'),
  name: z.string().max(200),
  role: z.string().max(200).nullable(),
  context: z.string().max(200).nullable().describe('Where it was done: employer name, "Personal", "Academic", "Open source", or null.'),
  description: z.string().max(1500).nullable(),
  contributions: z
    .array(z.object({ id: z.string().max(16).describe('Citation id "<projectId>.<n>", e.g. "P2.1".'), text: z.string().max(600) }))
    .max(20)
    .describe("The person's own stated contributions, as written."),
  technologies: z.array(z.string().max(60)).max(30),
  url: z.string().max(300).nullable(),
});
export type Project = z.infer<typeof ProjectSchema>;

export const EducationSchema = z.object({
  id: z.string().max(16).describe('Citation id "D<n>".'),
  institution: z.string().max(200),
  qualification: z.string().max(200).nullable().describe('Degree or award as written, e.g. "BSc", "Master of Science".'),
  field: z.string().max(200).nullable(),
  location: z.string().max(200).nullable().describe('Institution location as written, or null.'),
  start: DatePartSchema.nullable(),
  end: DatePartSchema.nullable(),
  grade: z.string().max(100).nullable(),
  details: z.array(z.string().max(400)).max(10),
});
export type Education = z.infer<typeof EducationSchema>;

export const CertificationSchema = z.object({
  id: z.string().max(16).describe('Citation id "C<n>".'),
  name: z.string().max(200),
  issuer: z.string().max(200).nullable(),
  date: DatePartSchema.nullable(),
  expires: DatePartSchema.nullable(),
});
export type Certification = z.infer<typeof CertificationSchema>;

export const SkillSchema = z.object({
  name: z.string().max(80).describe('Skill name as the resume writes it.'),
  conceptKey: z
    .string()
    .max(60)
    .describe('Lower-case canonical key for de-duplication, hyphen-separated, e.g. "python", "aws", "stakeholder-management".'),
  category: SkillCategoryEnum,
  evidenceLevel: ProfileEvidenceLevelEnum.describe(
    'demonstrated = used in a described role/project/achievement; mentioned = only listed (e.g. a skills section) without supporting work; inferred = strongly implied by described work but never named.',
  ),
  evidenceRefs: z.array(EvidenceRefSchema).max(12).describe('Citation ids that support this skill. Empty for skills only listed in a skills section.'),
  note: z.string().max(300).nullable().describe('For inferred skills, the reasoning. Otherwise null.'),
});
export type Skill = z.infer<typeof SkillSchema>;

export const ProfileFactsSchema = z.object({
  contact: z.object({
    fullName: z.string().max(120).nullable(),
    headline: z.string().max(200).nullable().describe('Professional headline as written under the name, if any.'),
    email: z.string().max(200).nullable(),
    phone: z.string().max(60).nullable(),
    location: z.string().max(200).nullable(),
    links: z.array(z.object({ label: z.string().max(60), url: z.string().max(300) })).max(10),
  }),
  summary: z.string().max(3000).nullable().describe('The professional summary/profile paragraph as written. Null if the resume has none.'),
  experience: z.array(ExperienceSchema).max(40),
  projects: z.array(ProjectSchema).max(30),
  education: z.array(EducationSchema).max(15),
  certifications: z.array(CertificationSchema).max(40),
  skills: z.array(SkillSchema).max(200),
  languages: z.array(z.object({ language: z.string().max(60), proficiency: z.string().max(60).nullable() })).max(20),
  awards: z.array(z.object({ id: z.string().max(16).describe('Citation id "A<n>".'), text: z.string().max(500) })).max(30),
  otherSections: z
    .array(z.object({ heading: z.string().max(100), items: z.array(z.string().max(600)).max(30) }))
    .max(10)
    .describe('Any remaining sections (volunteering, publications, interests...) as written.'),
  extractionNotes: z
    .array(z.string().max(400))
    .max(20)
    .describe('Anything you could not read or place confidently (garbled text, unclear dates, merged columns).'),
});
export type ProfileFacts = z.infer<typeof ProfileFactsSchema>;

/* ------------------------------------------------------------------------- */
/* Insights: the career-strategist read of the facts.                         */
/* ------------------------------------------------------------------------- */

const RefList = z.array(EvidenceRefSchema).max(12);

export const ProfileInsightsSchema = z.object({
  overview: z.string().max(1200).describe('3-4 sentence neutral synthesis of who this professional is, grounded only in the facts.'),
  seniority: SeniorityEnum,
  primaryRoles: z.array(z.string().max(80)).max(6).describe('Role families this person is credibly positioned for today, e.g. "Backend engineer".'),
  industries: z.array(z.object({ name: z.string().max(80), evidenceRefs: RefList })).max(12),
  domainKnowledge: z
    .array(z.object({ name: z.string().max(100), level: ProfileEvidenceLevelEnum, evidenceRefs: RefList }))
    .max(20),
  softSkillEvidence: z
    .array(
      z.object({
        kind: z.enum(['leadership', 'collaboration', 'communication', 'mentoring', 'stakeholder-management', 'ownership', 'problem-solving']),
        summary: z.string().max(400),
        evidenceRefs: RefList,
      }),
    )
    .max(14),
  achievements: z
    .array(z.object({ text: z.string().max(400), evidenceRef: EvidenceRefSchema, quantified: z.boolean() }))
    .max(12)
    .describe('The most compelling demonstrated accomplishments, paraphrased faithfully with their citation.'),
  transferableSkills: z
    .array(z.object({ name: z.string().max(100), rationale: z.string().max(400), evidenceRefs: RefList }))
    .max(12),
  strengths: z.array(z.object({ title: z.string().max(100), detail: z.string().max(500) })).max(8),
  improvementAreas: z
    .array(z.object({ title: z.string().max(100), detail: z.string().max(500) }))
    .max(8)
    .describe('Gaps in skills or evidence a career coach would point out. Not resume formatting.'),
  keywords: z.array(z.string().max(60)).max(40).describe('Keywords that reflect demonstrated expertise.'),
  resumeQuality: z.object({
    summary: z.string().max(800),
    issues: z
      .array(
        z.object({
          severity: z.enum(['high', 'medium', 'low']),
          area: z.enum(['formatting', 'clarity', 'structure', 'content', 'consistency', 'completeness']),
          issue: z.string().max(400),
          suggestion: z.string().max(400),
        }),
      )
      .max(15),
  }),
  ambiguities: z
    .array(
      z.object({
        topic: z.string().max(100),
        detail: z.string().max(400).describe('What is ambiguous, inconsistent or missing.'),
        question: z.string().max(300).describe('A short question the person could answer to resolve it.'),
      }),
    )
    .max(10),
});
export type ProfileInsights = z.infer<typeof ProfileInsightsSchema>;

/* ------------------------------------------------------------------------- */
/* Confirmations: facts the user stated directly (level 5 evidence).         */
/* ------------------------------------------------------------------------- */

export const ConfirmationStatusEnum = z.enum(['confirmed', 'limited', 'denied']);
export type ConfirmationStatus = z.infer<typeof ConfirmationStatusEnum>;

export const ConfirmationSchema = z.object({
  id: z.string().max(16).describe('Citation id "U<n>".'),
  conceptKey: z.string().min(1).max(60),
  label: z.string().min(1).max(120),
  status: ConfirmationStatusEnum,
  years: z.number().min(0).max(60).nullable(),
  details: z.string().max(1200).nullable(),
  source: z.enum(['clarification', 'profile']),
  createdAt: z.string(),
});
export type Confirmation = z.infer<typeof ConfirmationSchema>;

/* ------------------------------------------------------------------------- */
/* Deterministic verification of extracted facts against the source text.    */
/* ------------------------------------------------------------------------- */

export interface VerificationIssue {
  ref: string;
  field: string;
  message: string;
}

export interface ProfileVerification {
  checkedAt: string;
  /** Items whose text could not be located in the uploaded resume. */
  unverified: VerificationIssue[];
  /** Dates that look impossible or inconsistent. */
  dateIssues: VerificationIssue[];
  /** Citation ids referenced but not defined. */
  danglingRefs: VerificationIssue[];
  verifiedRatio: number;
}

export interface ProfileComputed {
  careerStart: string | null;
  totalYearsExperience: number | null;
  currentRole: { title: string; employer: string } | null;
  skillCounts: { demonstrated: number; mentioned: number; inferred: number; confirmed: number; denied: number };
}

/** Body of PATCH /api/profile. Either part may be omitted. */
export const ProfileUpdateSchema = z.object({
  facts: ProfileFactsSchema.optional(),
  confirmations: z.array(ConfirmationSchema).max(300).optional(),
  note: z.string().max(200).optional(),
});
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

import { z } from 'zod';
import { EvidenceRefSchema } from './common.ts';
import type { ScreeningReport } from './screening.ts';

/*
 * What the model is allowed to author. Employers, titles, dates, institutions
 * and contact details are NOT here: the assembler copies them from the stored
 * profile so they cannot be altered or invented.
 */

const SourcedBullet = z.object({
  text: z.string().min(1).max(400).describe('One resume bullet. Plain text, no markdown, no citation ids inside the text.'),
  sourceRefs: z
    .array(EvidenceRefSchema)
    .min(1)
    .max(6)
    .describe('Citation ids of the profile evidence this bullet is based on (E1.2, P1.1, U3...). Every fact in the bullet must come from these.'),
  addresses: z
    .array(z.string().max(16))
    .max(6)
    .default([])
    .describe('Requirement ids (R1, R2...) of the job this bullet gives evidence for. Empty if it supports none directly.'),
  relevance: z
    .number()
    .int()
    .min(1)
    .max(3)
    .default(2)
    .describe('3 = direct evidence for one of the role\'s most important requirements; 2 = supports the application; 1 = useful context, the first to cut if space runs short.'),
});

export const TailoringOutputSchema = z.object({
  resume: z.object({
    headline: z
      .string()
      .max(120)
      .describe('Professional headline for this application, one line (see the length in the brief). Must be truthful to actual titles/seniority; may echo the target role family only if genuinely held.'),
    summary: z.string().min(1).max(900).describe('Professional summary tailored to the role (sentence and word limits are in the brief), grounded only in evidence.'),
    summaryRefs: z.array(EvidenceRefSchema).max(12),
    skillGroups: z
      .array(
        z.object({
          label: z.string().max(40),
          skills: z.array(z.string().max(60)).max(16).describe('Only skills present in the profile or confirmed by the user.'),
        }),
      )
      .min(1)
      .max(5),
    experience: z
      .array(
        z.object({
          ref: z.string().max(16).describe('The experience id, e.g. "E1". Include EVERY experience entry from the profile.'),
          bullets: z.array(SourcedBullet).max(14),
        }),
      )
      .max(40),
    projects: z
      .array(z.object({ ref: z.string().max(16).describe('Project id, e.g. "P2".'), bullets: z.array(SourcedBullet).min(1).max(4) }))
      .max(6)
      .describe('Only projects that strengthen this application. May be empty.'),
    educationRefs: z.array(z.string().max(16)).max(15),
    certificationRefs: z.array(z.string().max(16)).max(40),
    sectionOrder: z
      .array(z.enum(['summary', 'skills', 'experience', 'projects', 'education', 'certifications']))
      .min(3)
      .max(6),
  }),
  coverLetter: z.object({
    salutation: z.string().max(120).describe('Use "Dear Hiring Team," unless the posting names the hiring manager.'),
    paragraphs: z.array(z.string().min(1).max(1500)).min(3).max(5),
    paragraphRefs: z.array(z.array(EvidenceRefSchema).max(12)).max(5).describe('Citation ids used by each paragraph, same order as paragraphs.'),
    closing: z.string().max(60),
  }),
  requirementCoverage: z
    .array(z.object({ requirementId: z.string().max(16), addressedIn: z.enum(['resume', 'cover_letter', 'both', 'not_addressed']), note: z.string().max(300) }))
    .max(80),
});
export type TailoringOutput = z.infer<typeof TailoringOutputSchema>;

/* ------------------------------------------------------------------------- */
/* Independent audit pass.                                                    */
/* ------------------------------------------------------------------------- */

export const AuditOutputSchema = z.object({
  findings: z
    .array(
      z.object({
        location: z.string().max(60).describe('The location key exactly as given in the document listing, e.g. "resume.exp.E1.b2" or "cover.p3".'),
        kind: z.enum(['unsupported_claim', 'embellishment', 'company_claim', 'inconsistency', 'generic_language', 'keyword_stuffing', 'placeholder', 'weak_bullet', 'missing_keyword', 'other']),
        severity: z.enum(['must_fix', 'should_fix']),
        problem: z.string().max(400),
        replacement: z
          .string()
          .max(1500)
          .nullable()
          .describe('Full corrected text for that location that removes the problem using only supported facts, or null to delete the item.'),
      }),
    )
    .max(60),
  overall: z.string().max(800).describe('Short assessment of truthfulness, specificity and fit.'),
});
export type AuditOutput = z.infer<typeof AuditOutputSchema>;

/* ------------------------------------------------------------------------- */
/* Revision pass: close what a blind screener could not see.                  */
/* ------------------------------------------------------------------------- */

export const StrengthenOutputSchema = z.object({
  edits: z
    .array(
      z.object({
        location: z.string().max(60).describe('The location key exactly as given in the document listing, e.g. "resume.exp.E2.b3" or "resume.summary".'),
        replacement: z.string().min(1).max(1500).describe('The full new text for that location.'),
        sourceRefs: z.array(EvidenceRefSchema).max(6).describe('Citation ids this text relies on.'),
        addresses: z.array(z.string().max(16)).max(6).default([]).describe('Requirement ids this text now proves.'),
      }),
    )
    .max(30),
  additions: z
    .array(
      z.object({
        ref: z.string().max(16).describe('The role or project id the work belongs to, e.g. "E2" or "P1".'),
        text: z.string().min(1).max(400).describe('A new resume bullet. Plain text, no citation ids inside it.'),
        sourceRefs: z.array(EvidenceRefSchema).min(1).max(6),
        addresses: z.array(z.string().max(16)).max(6).default([]),
        relevance: z.number().int().min(1).max(3).default(2),
      }),
    )
    .max(14),
  unresolved: z
    .array(z.object({ requirementId: z.string().max(16), reason: z.string().max(300) }))
    .max(40)
    .describe('Holes the evidence cannot close truthfully, with why.'),
});
export type StrengthenOutput = z.infer<typeof StrengthenOutputSchema>;

export type CheckStatus = 'pass' | 'fixed' | 'warning' | 'fail';

export interface ValidationCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
}

export interface ValidationReport {
  passed: boolean;
  checks: ValidationCheck[];
  fixesApplied: Array<{ location: string; kind: string; problem: string; action: 'rewritten' | 'removed' }>;
  warnings: string[];
  auditSummary: string | null;
  requirementCoverage: Array<{ requirementId: string; addressedIn: string; note: string }>;
  /** The blind panel's read of the finished file. Missing on suits made before the panel, or if it could not run. */
  screening?: ScreeningReport | null;
}

/** What one run of tailoring makes: the full suit, or just one of its two documents. */
export const SUIT_CONTENTS = ['both', 'resume', 'cover_letter'] as const;
export const SuitContentsSchema = z.enum(SUIT_CONTENTS);
export type SuitContents = z.infer<typeof SuitContentsSchema>;

/** The document kinds a run of this kind keeps. */
export function keptKinds(contents: SuitContents): Array<'resume' | 'cover_letter'> {
  return contents === 'both' ? ['resume', 'cover_letter'] : [contents];
}

import { z } from 'zod';
import type { Importance, RequirementCategory } from './job.ts';

export const METHODOLOGY_VERSION = 'gap-v3';

/** Evidence years at or above this share of the stated minimum count as meeting it. */
export const YEARS_TOLERANCE = 0.85;

/** Final per-requirement status after AI assessment, rule checks and user answers. */
export type EngineStatus =
  | 'demonstrated'
  | 'partial'
  | 'inferred'
  | 'unknown'
  | 'contradicted'
  | 'user_confirmed'
  | 'user_limited'
  | 'user_denied';

export type Decision = 'eligible' | 'needs_clarification' | 'out_of_stock' | 'blocked_prerequisite' | 'insufficient_data';
export type Band = 'strong' | 'stretch' | 'at_limit' | 'outside';
export type Confidence = 'high' | 'medium' | 'low';

export interface Shortfall {
  min: number;
  central: number;
  max: number;
}

export interface RequirementScore {
  requirementId: string;
  text: string;
  category: RequirementCategory;
  importance: Importance;
  hardPrerequisite: boolean;
  conceptKey: string;
  group: string | null;
  emphasis: number;
  baseWeight: number;
  /** Weight after emphasis and overlap-group capping. */
  weight: number;
  /** Share of the total weight, 0-100. */
  share: number;
  status: EngineStatus;
  statusSource: 'ai' | 'user' | 'rule' | 'none';
  shortfall: Shortfall;
  certainty: number;
  /** Points this requirement adds to the central gap score. */
  contribution: number;
  evidenceRefs: string[];
  evidenceSummary: string;
  yearsRequired: number | null;
  candidateYears: number | null;
  notes: string[];
}

export interface ClarificationPrompt {
  requirementId: string;
  conceptKey: string;
  label: string;
  question: string;
  asksYears: boolean;
  yearsRequired: number | null;
  /** Maximum points the score could move if this were resolved. */
  impact: number;
  reason: 'hard_prerequisite' | 'could_change_decision' | 'high_impact';
}

export interface GapResult {
  methodologyVersion: string;
  threshold: number;
  /** Central estimate, rounded to an integer: the number shown and gated on. */
  score: number;
  scoreExact: number;
  range: { min: number; max: number };
  /** Weighted evidence certainty, 0-100. */
  coverage: number;
  confidence: Confidence;
  band: Band;
  decision: Decision;
  decisionReason: string;
  canGenerate: boolean;
  requirements: RequirementScore[];
  buckets: {
    strengths: string[];
    partial: string[];
    confirmedGaps: string[];
    unverified: string[];
    prerequisites: string[];
  };
  clarifications: ClarificationPrompt[];
  answeredCount: number;
  computedAt: string;
}

/** Answer to a clarification question, submitted from the fit report. */
export const ClarificationAnswerSchema = z.object({
  requirementId: z.string().min(1).max(16),
  answer: z.enum(['yes', 'some', 'no', 'skip']),
  years: z.number().min(0).max(60).nullable().optional(),
  details: z.string().max(1200).nullable().optional(),
});
export type ClarificationAnswer = z.infer<typeof ClarificationAnswerSchema>;

export const ClarificationSubmitSchema = z.object({
  answers: z.array(ClarificationAnswerSchema).min(1).max(30),
});

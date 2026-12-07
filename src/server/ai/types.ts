import type { z } from 'zod';
import type { EffortChoice, ModelChoice } from '../../shared/common.ts';
export type { ModelChoice };

export type AiTask =
  | 'self-test'
  | 'profile.extract'
  | 'profile.insights'
  | 'job.extract'
  | 'job.match'
  | 'suit.generate'
  | 'suit.audit'
  | 'suit.screen'
  | 'suit.strengthen';

export interface StructuredRequest<T> {
  task: AiTask;
  /** Fixed, application-authored instructions. Never contains user data. */
  system: string;
  /** Task input. User and web content goes here, inside clearly delimited blocks. */
  prompt: string;
  schema: z.ZodType<T>;
  model: ModelChoice;
  effort: EffortChoice;
  timeoutMs: number;
  signal?: AbortSignal;
  operationId?: string | null;
}

export interface CallMeta {
  provider: string;
  model: string | null;
  durationMs: number;
  outputTokens: number | null;
  /** Client-side list-price estimate reported by Claude Code; not a bill on subscription plans. */
  costEstimateUsd: number | null;
  attempts: number;
}

export interface StructuredResponse<T> {
  data: T;
  meta: CallMeta;
}

export interface ProviderProblem {
  code: string;
  message: string;
  action: string | null;
}

export interface ProviderStatus {
  provider: string;
  label: string;
  installed: boolean;
  version: string | null;
  binary: string | null;
  loggedIn: boolean;
  authMethod: string | null;
  subscriptionType: string | null;
  /** True when usage is billed per token (API key / Console / cloud provider) rather than a subscription. */
  paidUsage: boolean;
  ready: boolean;
  problems: ProviderProblem[];
  checkedAt: string;
  /** Short name of the service the AI parts go to ("Claude", "OpenAI", "OpenRouter"…). Absent means Claude. */
  service?: string;
  /** The model behind each choice, when it isn't Claude's Sonnet, Opus and Haiku. */
  models?: Record<ModelChoice, string> | null;
}

export interface AiProvider {
  readonly id: string;
  readonly label: string;
  status(opts?: { refresh?: boolean }): Promise<ProviderStatus>;
  generate<T>(req: StructuredRequest<T>): Promise<StructuredResponse<T>>;
  /** Stop all in-flight work (used on shutdown). */
  shutdown(): Promise<void>;
  /**
   * Who receives what is sent, for the privacy notice: a person's acceptance
   * holds only for the service they accepted it for. Absent means Anthropic.
   */
  serviceKey?(): string;
}

/** Observer for diagnostics; receives metadata only, never prompt or output content. */
export type AiCallObserver = (record: {
  task: AiTask;
  operationId: string | null;
  provider: string;
  model: string | null;
  ok: boolean;
  errorCode: string | null;
  durationMs: number;
  inputChars: number;
  outputTokens: number | null;
  costEstimateUsd: number | null;
}) => void;

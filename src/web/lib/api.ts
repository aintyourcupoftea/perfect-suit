export type { ProviderStatus } from '../../server/ai/types.ts';
export type { AppSettings } from '../../server/services/settings.ts';
export type { OperationView, StageView } from '../../server/services/operations.ts';
export type { ActivityItem } from '../../server/services/activity.ts';
export type { ProfileView, ProfileVersionView } from '../../server/profile/service.ts';
export type { FittingView, FittingSummary, StoredMatch } from '../../server/jobs/fittings.ts';
export type { RetrievalResult } from '../../server/jobs/retrieval/service.ts';
export type { ApplicationView, ApplicationSummary, DocumentRevision } from '../../server/applications/service.ts';
export type { SavedFolder, DownloadCandidate } from '../../server/applications/suit-folders.ts';
export type { WorkspaceView } from '../../server/workspaces.ts';
export type { ConnectionView } from '../../server/ai/connection.ts';
export type { BillingView, ConfirmResult, PassState, PassView } from '../../server/hosted/billing.ts';
export type { PlanId, PlanOffer } from '../../shared/plans.ts';
import type { ProviderStatus } from '../../server/ai/types.ts';
import type { PassState } from '../../server/hosted/billing.ts';
import type { PlanOffer } from '../../shared/plans.ts';
import type { OperationView } from '../../server/services/operations.ts';
import type { WorkspaceView } from '../../server/workspaces.ts';

/** Local: the app on this computer. Hosted: a server many people sign in to. */
export type AppMode = 'local' | 'hosted';

/** Who is signed in (hosted), from /api/auth/session; answered without signing in. */
export interface SessionInfo {
  mode: AppMode;
  signup: 'open' | 'invite' | 'closed' | null;
  account: { id: string; email: string } | null;
  /** Sign-in providers set up on this server (hosted only). */
  providers?: Array<{ id: string; name: string }>;
  /** Hosted with passes for sale: the plans and their prices, shown before signing in. */
  pricing?: { plans: PlanOffer[]; contact: string | null; /** AI requests each account may make a day. */ dailyAiCalls: number } | null;
}

export interface SystemStatus {
  version: string;
  mode: AppMode;
  platform: string;
  ai: ProviderStatus;
  privacy: { acknowledged: boolean; acknowledgedAt: string | null; noticeVersion: number };
  /** Local only: where the data lives on this computer. */
  storage: { dataDir: string; profileDir: string } | null;
  /** Hosted only: the signed-in person, their AI allowance today, and their pass. */
  account: {
    email: string;
    aiCallsToday: number;
    dailyAiCalls: number;
    pass: PassState;
    signIn: { password: boolean; connected: Array<{ provider: string; email: string | null }>; available: Array<{ id: string; name: string }> };
  } | null;
  /** The active profile (a "workspace" on the server) and how many there are. */
  workspace: WorkspaceView & { count: number };
  profile: {
    hasProfile: boolean;
    ready: boolean;
    versionId: string | null;
    versionNo: number | null;
    revisionNo: number | null;
    name: string | null;
    headline: string | null;
    status: string | null;
  };
  activeOperations: OperationView[];
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly action: string | null;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, action: string | null, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.action = action;
    this.details = details;
  }
}

/** The profile this window is showing. The server refuses requests made for a profile that is no longer active. */
let seenProfile: string | null = null;

export const currentProfile = (): string | null => seenProfile;

/** Start again from the dashboard: a full reload drops everything cached for the old profile. */
function restart(): void {
  // Typed loosely because this file is also type-checked with the server, which has no DOM.
  (globalThis as unknown as { location: { assign(url: string): void } }).location.assign('/');
}

/**
 * Record the active profile reported by a request sent while this window
 * showed `askedAs`. If another window switched profiles, start again with the
 * new one; an answer that left before this window switched is ignored.
 */
export function rememberProfile(id: string, askedAs: string | null): void {
  if (askedAs !== seenProfile) return;
  if (seenProfile !== null && seenProfile !== id) restart();
  seenProfile = id;
}

let signingOut = false;
function signedOut(): void {
  if (signingOut) return;
  signingOut = true;
  restart();
}

/** Called by this window when it switches profiles itself. */
export function switchedProfile(id: string): void {
  seenProfile = id;
}

const OFFLINE = (): ApiError => new ApiError(0, 'OFFLINE', 'Perfect Suit’s server is not responding.', 'Check your connection (or, on this computer, that Perfect Suit is running), then try again.');

/** Every request carries the app's own header and the profile this window is showing. */
async function send(path: string, init: { method?: string; headers?: Record<string, string>; body?: string | FormData }): Promise<{ res: Response; asked: string | null }> {
  const asked = seenProfile;
  try {
    const res = await fetch(path, {
      ...init,
      headers: { 'X-Perfect-Suit': '1', ...(asked ? { 'X-Perfect-Suit-Profile': asked } : {}), ...init.headers },
      credentials: 'same-origin',
    });
    return { res, asked };
  } catch {
    throw OFFLINE();
  }
}

async function parse<T>(res: Response, asked: string | null): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; action?: string | null; details?: unknown } } | null)?.error;
    // Another window switched profiles; requests this window sent before its own switch just fail quietly.
    if (err?.code === 'PROFILE_CHANGED' && asked === seenProfile) restart();
    // Hosted: the sign-in ended (signed out elsewhere, password changed, expired). Start again at the sign-in page.
    if (res.status === 401 && err?.code === 'UNAUTHENTICATED') signedOut();
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (${res.status}).`, err?.action ?? null, err?.details);
  }
  return body as T;
}

export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const { res, asked } = await send(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return parse<T>(res, asked);
}

export async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file, file.name);
  const { res, asked } = await send(path, { method: 'POST', body: form });
  return parse<T>(res, asked);
}

/** Fetch a file as a Blob (for in-app PDF viewing and copy). */
export async function fetchBlob(path: string): Promise<Blob> {
  const { res, asked } = await send(path, {});
  if (!res.ok) await parse(res, asked);
  return res.blob();
}

/** POST JSON and receive a file (rendered previews). */
export async function postForBlob(path: string, body: unknown): Promise<Blob> {
  const { res, asked } = await send(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) await parse(res, asked);
  return res.blob();
}

export function errorText(err: unknown): { title: string; action: string | null } {
  if (err instanceof ApiError) return { title: err.message, action: err.action };
  return { title: 'Something unexpected happened.', action: 'Try again.' };
}

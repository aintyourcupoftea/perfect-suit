export type { ProviderStatus } from '../../server/ai/types.ts';
export type { AppSettings } from '../../server/services/settings.ts';
export type { OperationView, StageView } from '../../server/services/operations.ts';
export type { ProfileView, ProfileVersionView } from '../../server/profile/service.ts';
export type { FittingView, FittingSummary, StoredMatch } from '../../server/jobs/fittings.ts';
export type { RetrievalResult } from '../../server/jobs/retrieval/service.ts';
export type { ApplicationView, ApplicationSummary, DocumentRevision } from '../../server/applications/service.ts';
import type { ProviderStatus } from '../../server/ai/types.ts';
import type { OperationView } from '../../server/services/operations.ts';

export interface SystemStatus {
  version: string;
  ai: ProviderStatus;
  privacy: { acknowledged: boolean; acknowledgedAt: string | null; noticeVersion: number };
  storage: { dataDir: string };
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

const CLIENT_HEADER = { 'X-Perfect-Suit': '1' };

async function parse<T>(res: Response): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const err = (body as { error?: { code?: string; message?: string; action?: string | null; details?: unknown } } | null)?.error;
    throw new ApiError(res.status, err?.code ?? 'HTTP_ERROR', err?.message ?? `Request failed (${res.status}).`, err?.action ?? null, err?.details);
  }
  return body as T;
}

export async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: { ...CLIENT_HEADER, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Perfect Suit’s local server is not responding.', 'Make sure it is running (npm start), then try again.');
  }
  return parse<T>(res);
}

export async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await fetch(path, { method: 'POST', headers: CLIENT_HEADER, body: form, credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Perfect Suit’s local server is not responding.', 'Make sure it is running (npm start), then try again.');
  }
  return parse<T>(res);
}

/** Fetch a file as a Blob (for in-app PDF viewing and copy). */
export async function fetchBlob(path: string): Promise<Blob> {
  const res = await fetch(path, { headers: CLIENT_HEADER, credentials: 'same-origin' });
  if (!res.ok) await parse(res);
  return res.blob();
}

/** POST JSON and receive a file (rendered previews). */
export async function postForBlob(path: string, body: unknown): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { ...CLIENT_HEADER, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'Perfect Suit’s local server is not responding.', 'Make sure it is running (npm start), then try again.');
  }
  if (!res.ok) await parse(res);
  return res.blob();
}

export function errorText(err: unknown): { title: string; action: string | null } {
  if (err instanceof ApiError) return { title: err.message, action: err.action };
  return { title: 'Something unexpected happened.', action: 'Try again.' };
}

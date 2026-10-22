import { AppError } from '../../errors.ts';
import { tryAdapters } from './adapters.ts';
import { extractFromHtml, looksBlocked, looksExpired, looksLikeLoginWall } from './html.ts';
import { validateJobUrl } from './policy.ts';
import type { SafeFetcher } from './safe-fetch.ts';

export type RetrievalFailure =
  | 'blocked'
  | 'login_required'
  | 'not_found'
  | 'too_little_content'
  | 'not_a_page'
  | 'unreachable'
  | 'timeout'
  | 'too_large'
  | 'http_error';

export type RetrievalResult =
  | {
      ok: true;
      url: string;
      finalUrl: string;
      method: string;
      title: string | null;
      company: string | null;
      location: string | null;
      text: string;
      words: number;
      warnings: string[];
      expired: boolean;
      fetchedAt: string;
    }
  | { ok: false; url: string; reason: RetrievalFailure; message: string; action: string };

const PASTE = 'Open the posting in your browser, copy the full job description, and paste it instead.';

function fail(url: string, reason: RetrievalFailure, message: string, action = PASTE): RetrievalResult {
  return { ok: false, url, reason, message, action };
}

function compose(meta: { title: string | null; company: string | null; location: string | null; employmentType: string | null }, body: string, url: string): string {
  const head = [
    meta.title ? `Job title: ${meta.title}` : null,
    meta.company ? `Company: ${meta.company}` : null,
    meta.location ? `Location: ${meta.location}` : null,
    meta.employmentType ? `Employment type: ${meta.employmentType}` : null,
    `Source: ${url}`,
  ].filter(Boolean);
  return `${head.join('\n')}\n\n${body.trim()}`.slice(0, 60_000);
}

/**
 * Retrieve a job posting from a public URL. Never pretends: anything that
 * is blocked, login-walled, missing or too thin is reported as a failure
 * with a paste-the-text fallback.
 */
export async function retrieveJob(rawUrl: string, fetcher: SafeFetcher, signal?: AbortSignal): Promise<RetrievalResult> {
  const url = validateJobUrl(rawUrl); // throws 400 for invalid/unsafe URLs
  const href = url.toString();
  const fetchedAt = new Date().toISOString();

  const viaApi = await tryAdapters(url, fetcher, signal);
  if (viaApi) {
    const words = viaApi.text.split(/\s+/).length;
    const expired = looksExpired(viaApi.text, null);
    return {
      ok: true,
      url: href,
      finalUrl: href,
      method: viaApi.method,
      title: viaApi.title,
      company: viaApi.company,
      location: viaApi.location,
      text: compose(viaApi, viaApi.text, href),
      words,
      warnings: expired ? [expired] : [],
      expired: expired !== null,
      fetchedAt,
    };
  }

  let res;
  try {
    res = await fetcher.fetchUrl(href, signal);
  } catch (err) {
    if (err instanceof AppError) {
      if (err.code === 'URL_UNSAFE') throw err;
      if (err.code === 'FETCH_TIMEOUT') return fail(href, 'timeout', 'The job page took too long to respond.');
      if (err.code === 'FETCH_TOO_LARGE') return fail(href, 'too_large', err.message);
      if (err.code === 'CANCELLED') throw err;
      return fail(href, 'unreachable', err.message);
    }
    throw err;
  }
  if (looksBlocked(res.status, res.body)) {
    return fail(href, 'blocked', 'This site blocks automated access to its job pages (for example with a CAPTCHA or bot check). Perfect Suit does not bypass these protections.');
  }
  if (res.status === 404 || res.status === 410) return fail(href, 'not_found', 'That job page no longer exists (it may have been filled or removed).');
  if (res.status >= 400) return fail(href, 'http_error', `The site responded with an error (HTTP ${res.status}).`);
  if (!/html|xml|text\/plain/.test(res.contentType)) {
    return fail(href, 'not_a_page', 'That link does not point to a web page (it may be a file download).', 'If it is a PDF or document, open it and paste the text.');
  }
  const extracted = /text\/plain/.test(res.contentType)
    ? { title: null, company: null, location: null, employmentType: null, validThrough: null, text: res.body, source: 'html' as const, pageTitle: null, siteName: null }
    : extractFromHtml(res.body);
  const words = extracted.text.split(/\s+/).filter(Boolean).length;
  if (looksLikeLoginWall(extracted.text)) return fail(href, 'login_required', 'This posting is only visible after signing in. Perfect Suit does not sign in to job sites on your behalf.');
  if (words < 120) {
    return fail(
      href,
      'too_little_content',
      'The page loaded but contained too little of the job description — it is probably assembled by JavaScript or hidden behind a sign-in.',
    );
  }
  const warnings: string[] = [];
  const expired = looksExpired(extracted.text, extracted.validThrough);
  if (expired) warnings.push(expired);
  if (extracted.source === 'html') warnings.push('Read from the page text; please check that the description is complete and contains no unrelated content.');
  if (res.finalUrl !== href) warnings.push(`The link redirected to ${new URL(res.finalUrl).hostname}.`);
  return {
    ok: true,
    url: href,
    finalUrl: res.finalUrl,
    method: extracted.source,
    title: extracted.title,
    company: extracted.company,
    location: extracted.location,
    text: compose(extracted, extracted.text, res.finalUrl),
    words,
    warnings,
    expired: expired !== null,
    fetchedAt,
  };
}

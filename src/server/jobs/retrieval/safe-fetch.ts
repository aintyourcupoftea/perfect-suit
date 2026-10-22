import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import type { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Agent, request, type Dispatcher } from 'undici';
import { AppError } from '../../errors.ts';
import { isPublicAddress, validateJobUrl, type UrlPolicyOptions } from './policy.ts';

export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const TOTAL_TIMEOUT_MS = 20_000;

export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36 PerfectSuit/1.0 (personal job-application assistant)';

type LookupFn = (hostname: string, options: { all: true }, cb: (err: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void) => void;

export interface SafeFetchOptions extends UrlPolicyOptions {
  /** DNS resolver (tests inject one). */
  lookup?: LookupFn;
  /** Address filter (tests may widen it). Defaults to public addresses only. */
  addressAllowed?: (ip: string) => boolean;
  /** Overall budget per fetch, redirects included. */
  timeoutMs?: number;
}

export interface FetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  body: string;
  redirects: number;
}

export class FetchBlockedError extends AppError {}

/**
 * HTTP client for untrusted URLs.
 *  - Every hostname is resolved by our lookup hook; if ANY resolved address is
 *    not public the connection is refused. undici connects to exactly the
 *    address we validated, so DNS rebinding between check and use is impossible.
 *  - Redirects are followed manually and each hop is re-validated.
 *  - Bounded by total time, response size and content type; no cookies, no
 *    proxies, no credentials.
 */
export function createSafeFetcher(opts: SafeFetchOptions = {}) {
  const allowed = opts.addressAllowed ?? isPublicAddress;
  const resolver: LookupFn = opts.lookup ?? (dnsLookup as unknown as LookupFn);

  const guardedLookup = (
    hostname: string,
    options: { all?: boolean } | undefined,
    cb: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ): void => {
    resolver(hostname, { all: true }, (err, addresses) => {
      if (err) return cb(err, '', 0);
      if (!addresses.length) return cb(Object.assign(new Error('No addresses'), { code: 'ENOTFOUND' }), '', 0);
      // Fail closed: one private answer poisons the whole set (defeats mixed-record rebinding).
      const bad = addresses.find((a) => !allowed(a.address));
      if (bad) {
        return cb(Object.assign(new Error('Blocked address'), { code: 'EBLOCKEDADDR' }), '', 0);
      }
      // Node's happy-eyeballs connect asks for every address at once.
      if (options?.all) return cb(null, addresses);
      const first = addresses[0]!;
      cb(null, first.address, first.family);
    });
  };

  // undici's request() never follows redirects on its own; we do it by hand.
  const agent = new Agent({
    connect: { lookup: guardedLookup as never, timeout: 10_000 },
    headersTimeout: 15_000,
    bodyTimeout: 15_000,
  });

  async function fetchUrl(raw: string, signal?: AbortSignal, accept = 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5'): Promise<FetchResult> {
    let url = validateJobUrl(raw, opts);
    const original = url.toString();
    const deadline = AbortSignal.timeout(opts.timeoutMs ?? TOTAL_TIMEOUT_MS);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    for (let hop = 0; ; hop++) {
      let res: Dispatcher.ResponseData;
      try {
        res = await request(url, {
          method: 'GET',
          dispatcher: agent,
          signal: combined,
          headers: {
            'user-agent': USER_AGENT,
            accept,
            'accept-language': 'en-US,en;q=0.9',
            'accept-encoding': 'gzip, deflate, br',
          },
        });
      } catch (err) {
        const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code;
        if (code === 'EBLOCKEDADDR' || /Blocked address/.test(String((err as Error).message))) {
          throw new FetchBlockedError('URL_UNSAFE', 'That link points to a private or local network address, which is not allowed.', { status: 400 });
        }
        if (deadline.aborted) throw new AppError('FETCH_TIMEOUT', 'The job page took too long to respond.', { status: 504 });
        if (signal?.aborted) throw new AppError('CANCELLED', 'Cancelled.', { status: 499 });
        if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') throw new AppError('FETCH_DNS', 'That website could not be found.', { status: 502 });
        throw new AppError('FETCH_NETWORK', 'The job page could not be reached.', { status: 502 });
      }
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        await res.body.dump().catch(() => undefined);
        if (hop >= MAX_REDIRECTS) throw new AppError('FETCH_REDIRECTS', 'The job page redirected too many times.', { status: 502 });
        const location = Array.isArray(res.headers.location) ? res.headers.location[0]! : res.headers.location;
        url = validateJobUrl(new URL(location, url).toString(), opts);
        continue;
      }
      const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
      const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase().trim();
      // undici does not decompress; do it here and cap the DECOMPRESSED size (zip-bomb safe).
      let stream: Readable = res.body;
      if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.body.pipe(createGunzip());
      else if (encoding === 'br') stream = res.body.pipe(createBrotliDecompress());
      else if (encoding === 'deflate') stream = res.body.pipe(createInflate());
      else if (encoding && encoding !== 'identity') {
        res.body.destroy();
        throw new AppError('FETCH_NETWORK', 'The job page used an unsupported encoding.', { status: 502 });
      }
      const chunks: Buffer[] = [];
      let size = 0;
      try {
        for await (const chunk of stream) {
          size += (chunk as Buffer).length;
          if (size > MAX_RESPONSE_BYTES) {
            stream.destroy();
            res.body.destroy();
            throw new AppError('FETCH_TOO_LARGE', 'The job page is unusually large and was not processed.', { status: 413 });
          }
          chunks.push(chunk as Buffer);
        }
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (deadline.aborted) throw new AppError('FETCH_TIMEOUT', 'The job page took too long to respond.', { status: 504 });
        throw new AppError('FETCH_NETWORK', 'The job page could not be read.', { status: 502 });
      }
      const buffer = Buffer.concat(chunks);
      return { url: original, finalUrl: url.toString(), status: res.statusCode, contentType, body: decodeBody(buffer, contentType), redirects: hop };
    }
  }

  return { fetchUrl, close: () => agent.close() };
}

export type SafeFetcher = ReturnType<typeof createSafeFetcher>;

function decodeBody(buffer: Buffer, contentType: string): string {
  let charset = /charset=([^;\s]+)/i.exec(contentType)?.[1]?.replace(/["']/g, '');
  if (!charset) {
    const head = buffer.subarray(0, 2048).toString('latin1');
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1];
  }
  try {
    return new TextDecoder(charset ?? 'utf-8', { fatal: false }).decode(buffer);
  } catch {
    return new TextDecoder('utf-8').decode(buffer);
  }
}

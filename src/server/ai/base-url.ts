import { AppError } from '../errors.ts';

const LOOPBACK = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i;
/** Addresses on a home or office network: a model server on another computer nearby. */
const PRIVATE = /^(10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|[\w-]+\.local)$/i;

export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * The address of an AI service: https, or plain http only on this computer
 * (and, when allowed, a home or office network, or anywhere the operator
 * says, for a private network). No
 * credentials, query or fragment; no trailing slash.
 */
export function checkBaseUrl(raw: string, opts: { allowHttp?: boolean; allowPrivateHttp?: boolean } = {}): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new AppError('INVALID_BASE_URL', 'That isn’t a web address.', { status: 400 });
  }
  const https = url.protocol === 'https:';
  const http = url.protocol === 'http:';
  if (!https && !(http && (opts.allowHttp || LOOPBACK.test(url.hostname) || (opts.allowPrivateHttp && PRIVATE.test(url.hostname))))) {
    throw new AppError('INVALID_BASE_URL', opts.allowPrivateHttp ? 'Use an https:// address (plain http only for this computer or your own network).' : 'Use an https:// address (plain http only for this computer).', { status: 400 });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new AppError('INVALID_BASE_URL', 'Give the address without a user name, password or ?query. The key goes in its own field.', { status: 400 });
  }
  return url.toString().replace(/\/+$/, '');
}

import ipaddr from 'ipaddr.js';
import { isIP } from 'node:net';
import { AppError } from '../../errors.ts';

const MAX_URL_LENGTH = 2048;
export const DEFAULT_PORTS = new Set(['', '80', '443']);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.localdomain', '.test', '.invalid', '.example'];
const BLOCKED_HOSTS = new Set(['localhost', 'metadata.google.internal', 'metadata', 'instance-data', 'kubernetes.default']);

/** Extra ranges blocked on top of ipaddr.js classification (defence in depth). */
const EXTRA_BLOCKED_V4: Array<[string, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];

function v4Blocked(addr: ipaddr.IPv4): boolean {
  if (addr.range() !== 'unicast') return true;
  return EXTRA_BLOCKED_V4.some(([net, bits]) => addr.match(ipaddr.IPv4.parse(net), bits));
}

/**
 * True only for globally routable unicast addresses. Loopback, private,
 * link-local (incl. cloud metadata 169.254.169.254), CGNAT, multicast,
 * documentation and reserved ranges are refused, as are IPv6 forms that
 * embed an IPv4 address (mapped, NAT64, 6to4) when that address is refused.
 */
export function isPublicAddress(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;
  let addr = ipaddr.parse(ip);
  if (addr.kind() === 'ipv6') {
    const v6 = addr as ipaddr.IPv6;
    if (v6.isIPv4MappedAddress()) return !v4Blocked(v6.toIPv4Address());
    const range = v6.range();
    const parts = v6.parts;
    if (range === 'rfc6052' || range === 'rfc6145') {
      // NAT64 64:ff9b::/96 (and friends) embed IPv4 in the last 32 bits.
      const embedded = ipaddr.IPv4.parse(`${parts[6]! >> 8}.${parts[6]! & 255}.${parts[7]! >> 8}.${parts[7]! & 255}`);
      return !v4Blocked(embedded);
    }
    if (range === '6to4') {
      const embedded = ipaddr.IPv4.parse(`${parts[1]! >> 8}.${parts[1]! & 255}.${parts[2]! >> 8}.${parts[2]! & 255}`);
      return !v4Blocked(embedded);
    }
    return range === 'unicast';
  }
  addr = addr as ipaddr.IPv4;
  return !v4Blocked(addr);
}

export interface UrlPolicyOptions {
  allowedPorts?: Set<string>;
}

/** Validate a user-supplied URL before any network activity. */
export function validateJobUrl(raw: string, opts: UrlPolicyOptions = {}): URL {
  const input = raw.trim();
  if (!input || input.length > MAX_URL_LENGTH) throw new AppError('URL_INVALID', 'That doesn’t look like a valid web address.', { status: 400 });
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    throw new AppError('URL_INVALID', 'That doesn’t look like a valid web address.', { status: 400 });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new AppError('URL_UNSAFE', 'Only http and https links are supported.', { status: 400 });
  }
  if (url.username || url.password) {
    throw new AppError('URL_UNSAFE', 'Links with embedded usernames or passwords are not supported.', { status: 400 });
  }
  const ports = opts.allowedPorts ?? DEFAULT_PORTS;
  if (!ports.has(url.port)) {
    throw new AppError('URL_UNSAFE', 'Only links on standard web ports (80 and 443) are supported.', { status: 400 });
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const bareHost = host.startsWith('[') ? host.slice(1, -1) : host;
  if (isIP(bareHost)) {
    if (!isPublicAddress(bareHost)) throw new AppError('URL_UNSAFE', 'Links to private or local network addresses are not allowed.', { status: 400 });
    return url;
  }
  if (!host || BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new AppError('URL_UNSAFE', 'Links to local or internal hosts are not allowed.', { status: 400 });
  }
  if (!host.includes('.')) {
    throw new AppError('URL_UNSAFE', 'Use a full public web address (for example jobs.example.com).', { status: 400 });
  }
  return url;
}

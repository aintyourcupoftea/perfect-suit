import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppError } from '../../src/server/errors.ts';
import { isPublicAddress, validateJobUrl } from '../../src/server/jobs/retrieval/policy.ts';
import { createSafeFetcher } from '../../src/server/jobs/retrieval/safe-fetch.ts';

async function code(p: Promise<unknown> | (() => unknown)): Promise<string> {
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (err) {
    return err instanceof AppError ? err.code : `unexpected:${String(err)}`;
  }
  return 'no-error';
}

describe('address policy', () => {
  it('allows only globally routable unicast addresses', () => {
    for (const ip of ['8.8.8.8', '93.184.216.34', '13.35.202.54', '2606:4700::1111']) expect(isPublicAddress(ip), ip).toBe(true);
    for (const ip of [
      '127.0.0.1', '127.8.8.8', '10.0.0.5', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255',
      '198.18.0.1', '192.0.2.1', '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '64:ff9b::7f00:1', '2002:7f00:1::', 'not-an-ip',
    ]) expect(isPublicAddress(ip), ip).toBe(false);
  });
});

describe('URL policy', () => {
  it('rejects unsafe schemes, credentials, ports and internal hosts', async () => {
    for (const url of [
      'file:///etc/passwd', 'ftp://example.com/job', 'javascript:alert(1)', 'data:text/html,hi', 'gopher://example.com',
      'https://user:pass@example.com/job', 'https://example.com:8443/job', 'http://localhost/', 'http://LOCALHOST:80/', 'http://api.localhost/',
      'http://printer.local/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://intranet/', 'http://169.254.169.254/latest/meta-data/',
      'http://127.0.0.1/', 'http://2130706433/', 'http://0177.0.0.1/', 'http://0x7f.0.0.1/', 'http://[::1]/', 'http://[::ffff:7f00:1]/', 'http://10.1.2.3/',
    ]) {
      const c = await code(() => validateJobUrl(url));
      expect(['URL_UNSAFE', 'URL_INVALID'], url).toContain(c);
    }
  });

  it('accepts public job links and adds https to bare domains', () => {
    expect(validateJobUrl('https://job-boards.greenhouse.io/acme/jobs/123').hostname).toBe('job-boards.greenhouse.io');
    expect(validateJobUrl('careers.example-company.com/jobs/42').protocol).toBe('https:');
  });
});

describe('safe fetcher (local test server, injected DNS)', () => {
  let server: Server;
  let port = 0;
  const host = (name: string): string => `http://${name}:${port}`;
  // Pretend 127.0.0.1 is "public" for the test site only; everything else keeps the real policy.
  const addressAllowed = (ip: string): boolean => ip === '127.0.0.1';
  const lookup = (hostname: string, _o: unknown, cb: (e: NodeJS.ErrnoException | null, a: Array<{ address: string; family: number }>) => void): void => {
    const table: Record<string, string[]> = {
      'jobs.perfect-suit-site.com': ['127.0.0.1'],
      'evil.perfect-suit-site.com': ['10.0.0.5'],
      'rebind.perfect-suit-site.com': ['127.0.0.1', '10.0.0.5'],
    };
    const ips = table[hostname];
    if (!ips) return cb(Object.assign(new Error('nx'), { code: 'ENOTFOUND' }), []);
    cb(null, ips.map((address) => ({ address, family: 4 })));
  };
  let fetcher: ReturnType<typeof createSafeFetcher>;

  beforeAll(async () => {
    server = createServer((req, res) => {
      const url = req.url ?? '/';
      if (url === '/job') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><body><main><h1>Engineer</h1><p>Real posting text.</p></main></body></html>');
      } else if (url === '/to-evil') {
        res.writeHead(302, { location: `${host('evil.perfect-suit-site.com')}/job` });
        res.end();
      } else if (url === '/to-metadata') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
      } else if (url === '/loop') {
        res.writeHead(302, { location: '/loop' });
        res.end();
      } else if (url === '/huge') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('x'.repeat(5 * 1024 * 1024));
      } else if (url === '/bomb') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(gzipSync(Buffer.alloc(30 * 1024 * 1024, 0x61)));
      } else if (url === '/gzip-ok') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(gzipSync(Buffer.from('<p>compressed page</p>')));
      } else if (url === '/slow') {
        // never answers
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
    fetcher = createSafeFetcher({ lookup, addressAllowed, allowedPorts: new Set(['', '80', '443', String(port)]), timeoutMs: 1500 });
  });
  afterAll(async () => {
    await fetcher.close();
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('fetches an allowed page', async () => {
    const res = await fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/job`);
    expect(res.status).toBe(200);
    expect(res.body).toContain('Real posting text');
  });

  it('decompresses gzip responses', async () => {
    const res = await fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/gzip-ok`);
    expect(res.body).toContain('compressed page');
  });

  it('blocks a redirect to a host that resolves to a private address', async () => {
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/to-evil`))).toBe('URL_UNSAFE');
  });

  it('blocks a redirect to the cloud metadata endpoint', async () => {
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/to-metadata`))).toBe('URL_UNSAFE');
  });

  it('fails closed when DNS returns a mix of public and private answers (rebinding)', async () => {
    expect(await code(fetcher.fetchUrl(`${host('rebind.perfect-suit-site.com')}/job`))).toBe('URL_UNSAFE');
  });

  it('stops redirect loops, oversized bodies, decompression bombs and slow servers', async () => {
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/loop`))).toBe('FETCH_REDIRECTS');
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/huge`))).toBe('FETCH_TOO_LARGE');
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/bomb`))).toBe('FETCH_TOO_LARGE');
    expect(await code(fetcher.fetchUrl(`${host('jobs.perfect-suit-site.com')}/slow`))).toBe('FETCH_TIMEOUT');
  });

  it('the default fetcher refuses loopback outright', async () => {
    const strict = createSafeFetcher({ allowedPorts: new Set(['', '80', '443', String(port)]) });
    try {
      expect(await code(strict.fetchUrl(`http://127.0.0.1:${port}/job`))).toBe('URL_UNSAFE');
      expect(await code(strict.fetchUrl(`http://localhost:${port}/job`))).toBe('URL_UNSAFE');
    } finally {
      await strict.close();
    }
  });
});

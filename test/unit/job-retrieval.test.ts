import { describe, expect, it } from 'vitest';
import type { JobExtraction } from '../../src/shared/job.ts';
import { AppError } from '../../src/server/errors.ts';
import { verifyExtraction } from '../../src/server/jobs/fittings.ts';
import { stripRefs } from '../../src/server/text/match.ts';
import { tryAdapters } from '../../src/server/jobs/retrieval/adapters.ts';
import { extractFromHtml, htmlToText, looksBlocked, looksExpired, looksLikeLoginWall } from '../../src/server/jobs/retrieval/html.ts';
import type { FetchResult, SafeFetcher } from '../../src/server/jobs/retrieval/safe-fetch.ts';
import { retrieveJob } from '../../src/server/jobs/retrieval/service.ts';
import { JOB_TEXT } from '../fixtures/build.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

const LONG = Array.from({ length: 40 }, (_, i) => `Responsibility ${i}: build reliable shipment services with Go and Kafka for carrier partners.`).join(' ');

function fakeFetcher(routes: Record<string, Partial<FetchResult> | Error>): SafeFetcher {
  return {
    async fetchUrl(url: string) {
      const hit = routes[url];
      if (hit instanceof Error) throw hit;
      if (!hit) return { url, finalUrl: url, status: 404, contentType: 'text/html', body: 'not found', redirects: 0 };
      return { url, finalUrl: url, status: 200, contentType: 'text/html; charset=utf-8', body: '', redirects: 0, ...hit };
    },
    async close() {},
  } as SafeFetcher;
}

describe('HTML extraction', () => {
  it('prefers schema.org JobPosting data when the page provides it', () => {
    const ld = { '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Staff Engineer', description: `<p>About the role.</p><ul><li>Ship Go services</li></ul><p>${LONG}</p>`, hiringOrganization: { '@type': 'Organization', name: 'Acme Freight' }, jobLocation: { address: { addressLocality: 'Denver', addressRegion: 'CO', addressCountry: 'US' } }, employmentType: 'FULL_TIME', validThrough: '2099-01-01' };
    const html = `<html><head><title>Careers</title><script type="application/ld+json">${JSON.stringify({ '@graph': [ld] })}</script></head><body><nav>Home Jobs About</nav><p>cookie banner</p></body></html>`;
    const r = extractFromHtml(html);
    expect(r).toMatchObject({ source: 'json-ld', title: 'Staff Engineer', company: 'Acme Freight', location: 'Denver, CO, US', employmentType: 'FULL_TIME' });
    expect(r.text).toContain('• Ship Go services');
    expect(r.text).not.toContain('cookie banner');
  });

  it('falls back to the densest content block, skipping navigation and footers', () => {
    const html = `<html><body><nav>${'<a href="#">link</a> '.repeat(60)}</nav><main><h1>Backend Engineer</h1><p>${LONG}</p><h2>Requirements</h2><ul><li>5+ years of Go</li><li>Kafka</li></ul></main><footer>© Acme · Privacy · Terms</footer></body></html>`;
    const r = extractFromHtml(html);
    expect(r.source).toBe('html');
    expect(r.text).toContain('Requirements');
    expect(r.text).toContain('• 5+ years of Go');
    expect(r.text).not.toContain('Privacy');
  });

  it('keeps headings and list structure when converting HTML to text', () => {
    expect(htmlToText('<h3>You have</h3><ul><li>Go</li><li>SQL</li></ul><p>Thanks<br>Team</p>')).toBe('You have\n• Go\n• SQL\nThanks\nTeam');
  });

  it('recognises bot walls, login walls and closed postings', () => {
    expect(looksBlocked(403, '<html>Forbidden</html>')).toBe(true);
    expect(looksBlocked(200, '<html><title>Just a moment...</title><div id="cf-chl-widget"></div></html>')).toBe(true);
    expect(looksBlocked(200, `<html><body><p>${LONG}</p></body></html>`)).toBe(false);
    expect(looksLikeLoginWall('Sign in to view this job and apply.')).toBe(true);
    expect(looksExpired('Great role', '2020-01-01')).toMatch(/closed/);
    expect(looksExpired('We are no longer accepting applications for this position.', null)).toMatch(/no longer open/);
    expect(looksExpired(LONG, '2099-01-01')).toBeNull();
  });
});

describe('ATS adapters', () => {
  it('reads Greenhouse postings through the public job-board API', async () => {
    const content = '&lt;p&gt;We build logistics software.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;Go &amp;amp; Kafka&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;' + LONG + '&lt;/p&gt;';
    const f = fakeFetcher({ 'https://boards-api.greenhouse.io/v1/boards/acme/jobs/123': { contentType: 'application/json', body: JSON.stringify({ title: 'Backend Engineer', company_name: 'Acme', location: { name: 'Remote' }, content }) } });
    const r = await tryAdapters(new URL('https://job-boards.greenhouse.io/acme/jobs/123'), f);
    expect(r).toMatchObject({ method: 'greenhouse-api', title: 'Backend Engineer', company: 'Acme', location: 'Remote' });
    expect(r!.text).toContain('• Go & Kafka');
  });

  it('reads Lever postings, including their requirement lists', async () => {
    const id = '6ed76ce8-4156-4b60-b120-403538bd66cd';
    const f = fakeFetcher({ [`https://api.lever.co/v0/postings/acme/${id}`]: { contentType: 'application/json', body: JSON.stringify({ text: 'Data Engineer', descriptionPlain: LONG, lists: [{ text: 'Requirements', content: '<li>SQL</li><li>Airflow</li>' }], categories: { location: 'NYC', commitment: 'Full-time' } }) } });
    const r = await tryAdapters(new URL(`https://jobs.lever.co/acme/${id}`), f);
    expect(r).toMatchObject({ method: 'lever-api', title: 'Data Engineer', location: 'NYC' });
    expect(r!.text).toContain('Requirements\n• SQL');
  });

  it('maps Workday career URLs to their posting data', async () => {
    const api = 'https://acme.wd5.myworkdayjobs.com/wday/cxs/acme/External/job/Remote/Engineer_R123';
    const f = fakeFetcher({ [api]: { contentType: 'application/json', body: JSON.stringify({ jobPostingInfo: { title: 'Engineer', jobDescription: `<p>${LONG}</p>`, location: 'Remote' }, hiringOrganization: { name: 'Acme Corp' } }) } });
    const r = await tryAdapters(new URL('https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R123'), f);
    expect(r).toMatchObject({ method: 'workday-api', company: 'Acme Corp' });
  });
});

describe('retrieval outcomes', () => {
  it('never pretends: blocked, missing and thin pages become explained failures', async () => {
    const blocked = await retrieveJob('https://jobs.example-co.com/1', fakeFetcher({ 'https://jobs.example-co.com/1': { status: 403, body: 'Access denied' } }));
    expect(blocked).toMatchObject({ ok: false, reason: 'blocked' });
    const gone = await retrieveJob('https://jobs.example-co.com/2', fakeFetcher({}));
    expect(gone).toMatchObject({ ok: false, reason: 'not_found' });
    const thin = await retrieveJob('https://jobs.example-co.com/3', fakeFetcher({ 'https://jobs.example-co.com/3': { body: '<html><body><div id="root"></div><script src="app.js"></script></body></html>' } }));
    expect(thin).toMatchObject({ ok: false, reason: 'too_little_content' });
    if (!thin.ok) expect(thin.action).toMatch(/paste/i);
    const file = await retrieveJob('https://jobs.example-co.com/4', fakeFetcher({ 'https://jobs.example-co.com/4': { contentType: 'application/pdf', body: '%PDF' } }));
    expect(file).toMatchObject({ ok: false, reason: 'not_a_page' });
    const down = await retrieveJob('https://jobs.example-co.com/5', fakeFetcher({ 'https://jobs.example-co.com/5': new AppError('FETCH_TIMEOUT', 'slow', { status: 504 }) }));
    expect(down).toMatchObject({ ok: false, reason: 'timeout' });
  });

  it('returns the posting with a provenance header when it can be read', async () => {
    const html = `<html><body><main><h1>Senior Backend Engineer</h1><p>${LONG}</p></main></body></html>`;
    const r = await retrieveJob('jobs.example-co.com/6', fakeFetcher({ 'https://jobs.example-co.com/6': { body: html } }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).toMatch(/^Job title: |^Source: /m);
      expect(r.text).toContain('Source: https://jobs.example-co.com/6');
      expect(r.words).toBeGreaterThan(120);
    }
  });

  it('rejects unsafe links before any network activity', async () => {
    let called = false;
    const spy = { async fetchUrl() { called = true; throw new Error('should not fetch'); }, async close() {} } as unknown as SafeFetcher;
    await expect(retrieveJob('http://169.254.169.254/latest/meta-data/', spy)).rejects.toMatchObject({ code: 'URL_UNSAFE' });
    expect(called).toBe(false);
  });
});

describe('user-facing prose', () => {
  it('removes citation ids but keeps real parentheticals and terms like "P1 incidents"', () => {
    expect(stripRefs('Kafka microservices (E1.1, E1.2), exactly-once pipelines')).toBe('Kafka microservices, exactly-once pipelines');
    expect(stripRefs('Mentored engineers (see E1.4).')).toBe('Mentored engineers.');
    expect(stripRefs('Cut MTTR for P1 incidents (U2)')).toBe('Cut MTTR for P1 incidents');
    expect(stripRefs('Uses AWS (ECS, Lambda)')).toBe('Uses AWS (ECS, Lambda)');
  });
});

describe('requirement extraction checks', () => {
  it('drops requirements whose quoted source is not in the posting', () => {
    const ex = structuredClone(aiFixture('job-extract')) as JobExtraction;
    ex.requirements.push({ ...ex.requirements[0]!, id: 'R99', text: 'Active TS/SCI security clearance', sourceQuote: 'Must hold an active TS/SCI clearance', conceptKey: 'ts-sci-clearance' });
    const { extraction, dropped } = verifyExtraction(ex, JOB_TEXT);
    expect(dropped).toEqual(['Active TS/SCI security clearance']);
    expect(extraction.requirements.map((r) => r.id)).not.toContain('R99');
    expect(extraction.requirements.length).toBe(ex.requirements.length - 1);
    expect(extraction.extractionWarnings.join(' ')).toMatch(/could not be matched/);
  });
});

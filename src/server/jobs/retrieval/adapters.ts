import { htmlToText } from './html.ts';
import type { SafeFetcher } from './safe-fetch.ts';

/**
 * Many applicant-tracking systems render postings with JavaScript but also
 * publish the same posting through a public, unauthenticated JSON endpoint
 * intended for job boards. Using those endpoints is faster and more reliable
 * than scraping, and needs no headless browser. All requests still go through
 * the SSRF-safe fetcher.
 */
export interface AdapterResult {
  method: string;
  title: string | null;
  company: string | null;
  location: string | null;
  employmentType: string | null;
  text: string;
  apiUrl: string;
}

interface Adapter {
  name: string;
  match(url: URL): string[] | null; // candidate API URLs
  parse(json: unknown, url: URL): Omit<AdapterResult, 'method' | 'apiUrl'> | null;
}

type J = Record<string, unknown>;
const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const obj = (v: unknown): J => (v && typeof v === 'object' ? (v as J) : {});
const decode = (html: string): string => htmlToText(html.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));

const greenhouse: Adapter = {
  name: 'greenhouse',
  match(url) {
    const host = url.hostname;
    const m = /^\/(?:embed\/job_app\?.*)?([\w-]+)\/jobs\/(\d+)/.exec(url.pathname);
    if (/(^|\.)greenhouse\.io$/.test(host) && m) return [`https://boards-api.greenhouse.io/v1/boards/${m[1]}/jobs/${m[2]}`];
    const board = url.searchParams.get('for');
    const jid = url.searchParams.get('token') ?? url.searchParams.get('gh_jid');
    if (/(^|\.)greenhouse\.io$/.test(host) && board && jid) return [`https://boards-api.greenhouse.io/v1/boards/${board}/jobs/${jid}`];
    return null;
  },
  parse(json) {
    const j = obj(json);
    const content = s(j.content);
    if (!content) return null;
    return { title: s(j.title), company: s(j.company_name), location: s(obj(j.location).name), employmentType: null, text: decode(content) };
  },
};

const lever: Adapter = {
  name: 'lever',
  match(url) {
    const m = /^\/([\w-]+)\/([0-9a-f-]{36})/.exec(url.pathname);
    if (!m) return null;
    if (url.hostname === 'jobs.lever.co') return [`https://api.lever.co/v0/postings/${m[1]}/${m[2]}`];
    if (url.hostname === 'jobs.eu.lever.co') return [`https://api.eu.lever.co/v0/postings/${m[1]}/${m[2]}`];
    return null;
  },
  parse(json) {
    const j = obj(json);
    const parts: string[] = [];
    const desc = s(j.descriptionPlain) ?? (s(j.description) ? htmlToText(s(j.description)!) : null);
    if (desc) parts.push(desc);
    for (const list of Array.isArray(j.lists) ? (j.lists as J[]) : []) {
      const heading = s(list.text);
      const content = s(list.content);
      if (content) parts.push(`${heading ?? ''}\n${htmlToText(`<ul>${content}</ul>`)}`.trim());
    }
    const additional = s(j.additionalPlain);
    if (additional) parts.push(additional);
    if (!parts.length) return null;
    const cat = obj(j.categories);
    return { title: s(j.text), company: null, location: s(cat.location), employmentType: s(cat.commitment), text: parts.join('\n\n') };
  },
};

const ashby: Adapter = {
  name: 'ashby',
  match(url) {
    const m = /^\/([^/]+)\/([0-9a-f-]{36})/.exec(url.pathname);
    if (url.hostname === 'jobs.ashbyhq.com' && m) return [`https://api.ashbyhq.com/posting-api/job-board/${m[1]}?includeCompensation=true#${m[2]}`];
    return null;
  },
  parse(json, url) {
    const id = /\/([0-9a-f-]{36})/.exec(url.pathname)?.[1];
    const job = (Array.isArray(obj(json).jobs) ? (obj(json).jobs as J[]) : []).find((x) => x.id === id);
    if (!job) return null;
    const text = s(job.descriptionPlain) ?? (s(job.descriptionHtml) ? htmlToText(s(job.descriptionHtml)!) : null);
    if (!text) return null;
    return { title: s(job.title), company: null, location: s(job.location), employmentType: s(job.employmentType), text };
  },
};

const smartRecruiters: Adapter = {
  name: 'smartrecruiters',
  match(url) {
    const m = /^\/([^/]+)\/(\d+)/.exec(url.pathname);
    if ((url.hostname === 'jobs.smartrecruiters.com' || url.hostname === 'careers.smartrecruiters.com') && m) {
      return [`https://api.smartrecruiters.com/v1/companies/${m[1]}/postings/${m[2]}`];
    }
    return null;
  },
  parse(json) {
    const j = obj(json);
    const sections = obj(obj(j.jobAd).sections);
    const parts = ['companyDescription', 'jobDescription', 'qualifications', 'additionalInformation']
      .map((k) => obj(sections[k]))
      .filter((sec) => s(sec.text))
      .map((sec) => `${s(sec.title) ?? ''}\n${htmlToText(s(sec.text)!)}`.trim());
    if (!parts.length) return null;
    const loc = obj(j.location);
    return {
      title: s(j.name),
      company: s(obj(j.company).name),
      location: [s(loc.city), s(loc.region), s(loc.country)].filter(Boolean).join(', ') || null,
      employmentType: s(obj(j.typeOfEmployment).label),
      text: parts.join('\n\n'),
    };
  },
};

const workable: Adapter = {
  name: 'workable',
  match(url) {
    const m = /^\/([^/]+)\/j\/([0-9A-F]+)/i.exec(url.pathname);
    if (url.hostname === 'apply.workable.com' && m) {
      return [`https://apply.workable.com/api/v2/accounts/${m[1]}/jobs/${m[2]}`, `https://apply.workable.com/api/v1/accounts/${m[1]}/jobs/${m[2]}`];
    }
    return null;
  },
  parse(json) {
    const j = obj(json);
    const parts = ['description', 'requirements', 'benefits'].map((k) => s(j[k])).filter(Boolean).map((h) => htmlToText(h!));
    if (!parts.length) return null;
    const loc = obj(j.location);
    return {
      title: s(j.title),
      company: null,
      location: [s(loc.city), s(loc.region), s(loc.country)].filter(Boolean).join(', ') || null,
      employmentType: s(j.type),
      text: parts.join('\n\n'),
    };
  },
};

const recruitee: Adapter = {
  name: 'recruitee',
  match(url) {
    const m = /^([\w-]+)\.recruitee\.com$/.exec(url.hostname);
    const slug = /^\/o\/([\w-]+)/.exec(url.pathname)?.[1];
    if (m && slug) return [`https://${m[1]}.recruitee.com/api/offers/${slug}`];
    return null;
  },
  parse(json) {
    const offer = obj(obj(json).offer);
    const parts = ['description', 'requirements'].map((k) => s(offer[k])).filter(Boolean).map((h) => htmlToText(h!));
    if (!parts.length) return null;
    return { title: s(offer.title), company: s(offer.company_name), location: s(offer.location), employmentType: s(offer.employment_type_code), text: parts.join('\n\n') };
  },
};

const workday: Adapter = {
  name: 'workday',
  match(url) {
    const host = /^([\w-]+)\.(wd\d+)\.myworkdayjobs\.com$/.exec(url.hostname);
    if (!host) return null;
    const path = url.pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, '');
    const m = /^\/([^/]+)\/job\/(.+)$/.exec(path);
    if (!m) return null;
    return [`https://${url.hostname}/wday/cxs/${host[1]}/${m[1]}/job/${m[2]}`];
  },
  parse(json) {
    const j = obj(json);
    const info = obj(j.jobPostingInfo);
    const html = s(info.jobDescription);
    if (!html) return null;
    return {
      title: s(info.title),
      company: s(obj(j.hiringOrganization).name),
      location: s(info.location),
      employmentType: s(info.timeType),
      text: htmlToText(html),
    };
  },
};

const ADAPTERS: Adapter[] = [greenhouse, lever, ashby, smartRecruiters, workable, recruitee, workday];

/**
 * The job board's own ID for a posting, read from its link: the same places
 * the adapters above find it, plus LinkedIn and Naukri. Long UUIDs (Lever,
 * Ashby) are shortened to their first eight characters, which is plenty to
 * tell two postings apart.
 */
export function postingIdFromUrl(link: string | null): string | null {
  if (!link) return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, '');
  const path = url.pathname;
  const param = (...keys: string[]): string | null => {
    for (const k of keys) {
      const v = url.searchParams.get(k);
      if (v && /^[\w-]{3,40}$/.test(v)) return v;
    }
    return null;
  };
  const uuid = /\/([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(path)?.[1];
  if (/(^|\.)greenhouse\.io$/.test(host)) return /\/jobs\/(\d+)/.exec(path)?.[1] ?? param('token', 'gh_jid');
  if (/(^|\.)lever\.co$/.test(host) || host === 'jobs.ashbyhq.com') return uuid ?? null;
  if (/smartrecruiters\.com$/.test(host)) return /^\/[^/]+\/(\d+)/.exec(path)?.[1] ?? null;
  if (host === 'apply.workable.com') return /\/j\/([0-9A-F]+)/i.exec(path)?.[1] ?? null;
  // Workday ends the path with the requisition: ".../Senior-Engineer_R-104522".
  if (/\.myworkdayjobs\.com$/.test(host)) return /_([A-Za-z]{0,4}-?\d[\w-]*)\/?$/.exec(path)?.[1] ?? null;
  if (/(^|\.)linkedin\.com$/.test(host)) return /\/jobs\/view\/(?:[^/]*-)?(\d{6,})/.exec(path)?.[1] ?? param('currentJobId');
  if (/(^|\.)naukri\.com$/.test(host)) return /-(\d{6,})\/?$/.exec(path)?.[1] ?? null;
  // Company career pages and other boards: a job ID in the query, the usual way they link one posting,
  // else the last ID-like part of a /job/ or /jobs/ path (".../job/JR0310656/Platform-Engineer").
  const fromQuery = param('gh_jid', 'jobId', 'jobid', 'job_id', 'jid', 'reqId', 'requisitionId', 'req_id');
  if (fromQuery) return fromQuery;
  if (uuid) return uuid;
  if (!/\/(jobs?|careers?|positions?|vacanc(y|ies)|openings?)\//i.test(path)) return null;
  const parts = path.split('/').filter((p) => /^[A-Za-z]{0,5}-?\d{4,}[A-Za-z0-9-]*$/.test(p) && /^\D{0,5}-?\d/.test(p));
  return parts.at(-1) ?? null;
}

export async function tryAdapters(url: URL, fetcher: SafeFetcher, signal?: AbortSignal): Promise<AdapterResult | null> {
  for (const adapter of ADAPTERS) {
    const candidates = adapter.match(url);
    if (!candidates) continue;
    for (const apiUrl of candidates) {
      try {
        const res = await fetcher.fetchUrl(apiUrl.split('#')[0]!, signal, 'application/json');
        if (res.status !== 200 || !res.contentType.includes('json')) continue;
        const parsed = adapter.parse(JSON.parse(res.body), url);
        if (parsed && parsed.text.split(/\s+/).length >= 40) return { ...parsed, method: `${adapter.name}-api`, apiUrl: apiUrl.split('#')[0]! };
      } catch {
        /* fall through to the next candidate or to generic HTML */
      }
    }
    return null;
  }
  return null;
}

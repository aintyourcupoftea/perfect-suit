import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export interface ExtractedPosting {
  title: string | null;
  company: string | null;
  location: string | null;
  employmentType: string | null;
  validThrough: string | null;
  text: string;
  source: 'json-ld' | 'html';
}

const BLOCK = new Set(['p', 'div', 'section', 'article', 'header', 'footer', 'main', 'ul', 'ol', 'table', 'tr', 'blockquote', 'br', 'hr', 'dl', 'dt', 'dd', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** Convert an HTML fragment to readable text, keeping headings, lists and paragraphs. */
export function htmlToText(html: string): string {
  const $ = cheerio.load(`<div id="__root">${html}</div>`);
  $('script, style, noscript, svg, iframe, template, button, form, input, select').remove();
  const out: string[] = [];
  let line = '';
  const flush = (): void => {
    const t = line.replace(/\s+/g, ' ').trim();
    if (t) out.push(t);
    line = '';
  };
  const walk = (node: AnyNode): void => {
    if (node.type === 'text') {
      line += (node as { data: string }).data;
      return;
    }
    if (node.type !== 'tag') return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === 'br') {
      flush();
      return;
    }
    const isBlock = BLOCK.has(tag) || tag === 'li';
    if (isBlock) flush();
    if (tag === 'li') line += '• ';
    if (/^h[1-6]$/.test(tag)) {
      flush();
      const t = $(el).text().replace(/\s+/g, ' ').trim();
      if (t) out.push('', t);
      return;
    }
    for (const child of el.children) walk(child);
    if (isBlock) flush();
  };
  walk($('#__root')[0]!);
  flush();
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function decodeEntities(s: string): string {
  return cheerio.load(`<p>${s}</p>`)('p').text();
}

type Json = Record<string, unknown>;

function findJobPostings(value: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(value)) {
    for (const v of value) findJobPostings(v, out);
    return out;
  }
  if (value && typeof value === 'object') {
    const obj = value as Json;
    const type = obj['@type'];
    const types = Array.isArray(type) ? type : [type];
    if (types.some((t) => typeof t === 'string' && t.toLowerCase() === 'jobposting')) out.push(obj);
    if (obj['@graph']) findJobPostings(obj['@graph'], out);
  }
  return out;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function orgName(v: unknown): string | null {
  if (typeof v === 'string') return str(v);
  if (v && typeof v === 'object') return str((v as Json).name);
  return null;
}

function locationOf(v: unknown): string | null {
  const one = (loc: unknown): string | null => {
    if (!loc || typeof loc !== 'object') return str(loc);
    const addr = (loc as Json).address as Json | string | undefined;
    if (typeof addr === 'string') return str(addr);
    if (addr && typeof addr === 'object') {
      const parts = [addr.addressLocality, addr.addressRegion, addr.addressCountry].map((p) => (typeof p === 'object' && p ? str((p as Json).name) : str(p)));
      return parts.filter(Boolean).join(', ') || null;
    }
    return str((loc as Json).name);
  };
  if (Array.isArray(v)) return v.map(one).filter(Boolean).slice(0, 3).join(' · ') || null;
  return one(v);
}

function fromJsonLd($: cheerio.CheerioAPI): ExtractedPosting | null {
  const postings: Json[] = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    const raw = $(el).contents().text();
    try {
      findJobPostings(JSON.parse(raw), postings);
    } catch {
      /* malformed JSON-LD is common; ignore */
    }
  });
  const p = postings[0];
  if (!p) return null;
  const parts: string[] = [];
  const description = str(p.description);
  if (description) parts.push(htmlToText(/<\w+/.test(description) ? description : decodeEntities(description).includes('<') ? decodeEntities(description) : description));
  for (const key of ['responsibilities', 'qualifications', 'skills', 'educationRequirements', 'experienceRequirements']) {
    const v = p[key];
    const text = typeof v === 'string' ? v : Array.isArray(v) ? v.filter((x) => typeof x === 'string').join('\n') : null;
    if (text && !parts.join('\n').includes(text.slice(0, 60))) parts.push(`${key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase())}:\n${htmlToText(text)}`);
  }
  const employment = Array.isArray(p.employmentType) ? p.employmentType.join(', ') : str(p.employmentType);
  return {
    title: str(p.title),
    company: orgName(p.hiringOrganization),
    location: locationOf(p.jobLocation) ?? (str(p.jobLocationType) === 'TELECOMMUTE' ? 'Remote' : null),
    employmentType: employment,
    validThrough: str(p.validThrough),
    text: parts.join('\n\n').trim(),
    source: 'json-ld',
  };
}

/** Pick the densest content container, the way reader modes do. */
function mainContent($: cheerio.CheerioAPI): string {
  $('script, style, noscript, svg, iframe, template, nav, footer, aside, form, button, [role="navigation"], [aria-hidden="true"], [hidden], header').remove();
  const candidates: Array<{ text: string; score: number }> = [];
  const consider = (el: Element, bonus: number): void => {
    const html = $(el).html() ?? '';
    const text = htmlToText(html);
    const words = text.split(/\s+/).length;
    if (words < 40) return;
    const links = $(el).find('a').text().split(/\s+/).length;
    const linkDensity = links / Math.max(1, words);
    candidates.push({ text, score: words * (1 - Math.min(0.9, linkDensity)) * bonus });
  };
  $('main, article, [role="main"]').each((_, el) => consider(el as Element, 1.3));
  $('[id*="job" i], [class*="job-description" i], [class*="posting" i], [id*="description" i], [class*="description" i], [id*="content" i]').each((_, el) =>
    consider(el as Element, 1.15),
  );
  const body = $('body')[0];
  if (body) consider(body as Element, 0.8);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.text ?? '';
}

export function extractFromHtml(html: string): ExtractedPosting & { pageTitle: string | null; siteName: string | null } {
  const $ = cheerio.load(html);
  const pageTitle = str($('meta[property="og:title"]').attr('content')) ?? str($('title').first().text());
  const siteName = str($('meta[property="og:site_name"]').attr('content'));
  const ld = fromJsonLd($);
  if (ld && ld.text.split(/\s+/).length >= 60) return { ...ld, pageTitle, siteName };
  const text = mainContent($);
  return {
    title: ld?.title ?? pageTitle,
    company: ld?.company ?? siteName,
    location: ld?.location ?? null,
    employmentType: ld?.employmentType ?? null,
    validThrough: ld?.validThrough ?? null,
    text: ld?.text && ld.text.length > text.length ? ld.text : text,
    source: ld && ld.text.length > text.length ? 'json-ld' : 'html',
    pageTitle,
    siteName,
  };
}

const BLOCK_MARKERS = [
  /captcha/i,
  /cf-chl|cf_chl|challenge-platform/i,
  /just a moment\.\.\./i,
  /attention required!/i,
  /are you a robot/i,
  /px-captcha|perimeterx/i,
  /datadome/i,
  /access denied/i,
  /request unsuccessful\. incapsula/i,
];

export function looksBlocked(status: number, body: string): boolean {
  if (status === 401 || status === 403 || status === 429 || status === 999) return true;
  const head = body.slice(0, 20_000);
  return BLOCK_MARKERS.some((re) => re.test(head)) && head.replace(/<[^>]+>/g, ' ').split(/\s+/).length < 800;
}

const EXPIRED_MARKERS = [
  /no longer accepting applications/i,
  /(?:this|the) (?:job|position|posting|role) (?:is no longer available|has (?:been )?(?:filled|closed|expired))/i,
  /job (?:has )?expired/i,
  /posting (?:has )?(?:closed|expired)/i,
  /applications? (?:are |is )?(?:now )?closed/i,
];

export function looksExpired(text: string, validThrough: string | null, now = new Date()): string | null {
  if (validThrough) {
    const t = Date.parse(validThrough);
    if (!Number.isNaN(t) && t < now.getTime()) return `The posting says applications closed on ${new Date(t).toLocaleDateString('en-US', { dateStyle: 'medium' })}.`;
  }
  const head = text.slice(0, 4000);
  const m = EXPIRED_MARKERS.find((re) => re.test(head));
  return m ? 'The page says this job is no longer open.' : null;
}

export function looksLikeLoginWall(text: string): boolean {
  const words = text.split(/\s+/).length;
  return words < 250 && /(sign in|log in|login) (to|and) (view|see|continue|apply)|create an account to (view|see)|join to (view|see)/i.test(text);
}

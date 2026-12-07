import { createHash } from 'node:crypto';
import { postingIdFromUrl } from '../jobs/retrieval/adapters.ts';

/*
 * How a suit becomes a folder on disk: <root>/<Company>/<Role>/.
 *
 * Company names, titles and locations come from job postings, which is text
 * from the web: everything that becomes part of a path goes through
 * `folderSegment` first, and the service checks the final path stays inside
 * the root.
 */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
/** Bytes, not characters: 255 is the limit on every common file system, and a path has several segments. */
const MAX_SEGMENT_BYTES = 120;

function capBytes(text: string, max: number): string {
  let out = text;
  while (Buffer.byteLength(out, 'utf8') > max) out = Array.from(out).slice(0, -1).join('');
  return out;
}

/** One safe path segment on macOS, Windows and Linux, or the fallback when nothing usable is left. */
export function folderSegment(text: string | null | undefined, fallback: string): string {
  const cleaned = capBytes(
    (text ?? '')
      .normalize('NFC')
      // "CI/CD" and "(f/m/d)" keep their sense as "CI-CD" and "(f-m-d)".
      .replace(/(?<=\S)[/\\](?=\S)/g, '-')
      .replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/\(\s+/g, '(')
      .replace(/\s+\)/g, ')')
      .trim()
      .replace(/^[.\s-]+/, ''),
    MAX_SEGMENT_BYTES,
  ).replace(/[.\s]+$/, '');
  if (!cleaned) return fallback;
  return WINDOWS_RESERVED.test(cleaned) ? `${cleaned} (company)` : cleaned;
}

const LEGAL_SUFFIX = new Set([
  'inc', 'incorporated', 'ltd', 'limited', 'llc', 'llp', 'lp', 'plc', 'gmbh', 'ag', 'se', 'sa', 'sas', 'srl', 'spa', 'bv', 'nv', 'ab', 'oy', 'as',
  'pvt', 'private', 'pte', 'pty', 'corp', 'corporation', 'co', 'company', 'kg', 'kgaa',
]);

/**
 * A company name reduced to what identifies it, so one company gets one
 * folder however a posting spells it: "Deutsche Börse AG", "Deutsche Boerse"
 * and "deutsche-börse" all give "deutscheboerse".
 */
export function companyKey(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words[0] === 'the' && words.length > 1) words.shift();
  while (words.length > 1 && LEGAL_SUFFIX.has(words[words.length - 1]!)) words.pop();
  return words.join('');
}

/**
 * A job or requisition ID the posting states itself ("Job ID: 4458213",
 * "Req #R-104522", "Requisition number: JR0098"). It must contain a digit, so
 * words that follow a label are never taken for an ID.
 */
export function postingIdFromText(text: string): string | null {
  const re = /\b(?:job|requisition|req|position|vacancy|posting|reference|ref)\s*(?:id|no\.?|number|code|#)?\s*(?:[:#]|\bid\b)\s*#?\s*([A-Za-z0-9][A-Za-z0-9_-]{2,24})/gi;
  for (const m of text.matchAll(re)) {
    const id = m[1]!.replace(/[-_]+$/, '');
    if (/\d/.test(id)) return id;
  }
  return null;
}

/** The URL without tracking parameters, fragment or trailing slash, for telling one posting from another. */
export function normalizedJobUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) {
      if (/^(utm_|ref$|source$|src$|trk|refid$|tracking)/i.test(key)) u.searchParams.delete(key);
    }
    u.hash = '';
    u.searchParams.sort();
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${u.search}`.toLowerCase();
  } catch {
    return null;
  }
}

export interface PostingIdentity {
  /** The ID shown in the folder name: the posting's own requisition ID, else the job board's. */
  displayId: string | null;
  ids: string[];
  url: string | null;
  textHash: string;
  company: string;
}

export function postingIdentity(input: { company: string | null; jobUrl: string | null; jobText: string }): PostingIdentity {
  const textId = postingIdFromText(input.jobText);
  const urlId = postingIdFromUrl(input.jobUrl);
  const text = input.jobText.replace(/\s+/g, ' ').trim().toLowerCase();
  return {
    displayId: textId ?? urlId,
    ids: [textId, urlId].filter((x): x is string => x !== null).map((x) => x.toLowerCase()),
    url: normalizedJobUrl(input.jobUrl),
    textHash: createHash('sha256').update(text).digest('hex'),
    company: input.company ? companyKey(input.company) : '',
  };
}

/**
 * Two suits are for the same posting when the posting text is the same, the
 * link is the same, or the same company gives the same job ID (an ID alone
 * could repeat across companies).
 */
export function samePosting(a: PostingIdentity, b: PostingIdentity): boolean {
  if (a.textHash === b.textHash) return true;
  if (a.url && a.url === b.url) return true;
  return a.company !== '' && a.company === b.company && a.ids.some((id) => b.ids.includes(id));
}

/** The first part of a location ("Bengaluru, Karnataka, India" gives "Bengaluru"), or "Remote". */
function place(location: string | null, workArrangement: string | null): string | null {
  let first = location?.split(/[,;|/]/)[0]?.trim();
  // "India (Pune, Hyderabad)" splits inside its brackets: keep what comes before them.
  if (first && (first.match(/\(/g) ?? []).length > (first.match(/\)/g) ?? []).length) first = first.slice(0, first.lastIndexOf('(')).trim();
  if (first) return first.length > 30 ? `${first.slice(0, 30).trim()}…` : first;
  return workArrangement === 'remote' ? 'Remote' : null;
}

/**
 * "DevOps Engineer - Pune (Job 4458213)", or with the date the suit was made
 * when the posting has no ID: "DevOps Engineer - Remote (2026-12-04)".
 */
export function roleFolderName(input: { title: string | null; location: string | null; workArrangement: string | null; postingId: string | null; createdAt: string }): string {
  // The title gives way first, so the place and the ID always fit.
  const title = input.title?.trim() || 'Untitled role';
  const parts = [title.length > 70 ? `${title.slice(0, 70).trim()}…` : title];
  const where = place(input.location, input.workArrangement);
  if (where && !parts[0]!.toLowerCase().includes(where.toLowerCase())) parts.push(where);
  const tag = input.postingId ? `Job ${input.postingId}` : input.createdAt.slice(0, 10);
  return folderSegment(`${parts.join(' - ')} (${tag})`, 'Untitled role');
}

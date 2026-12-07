import type { AnyDocument, DocSection } from '../../shared/documents.ts';
import { displayName } from '../../shared/names.ts';

export { displayName };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Return a safe link target for a contact item, or null. Only mailto/https/http are produced. */
export function contactLink(item: string): string | null {
  const t = item.trim();
  if (EMAIL.test(t)) return `mailto:${t}`;
  const candidate = /^https?:\/\//i.test(t) ? t : /^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/i.test(t) ? `https://${t}` : null;
  if (!candidate) return null;
  try {
    const u = new URL(candidate);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}

/** How a contact item is printed: links without the protocol, "www." or a trailing slash. The link target stays complete. */
export function displayContact(item: string): string {
  const t = item.trim();
  if (EMAIL.test(t) || !contactLink(t)) return t;
  return t.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

function sectionText(s: DocSection): string[] {
  const out: string[] = [s.title.toUpperCase()];
  if (s.type === 'paragraph') out.push(s.text);
  if (s.type === 'list') out.push(...s.items.map((i) => `• ${i}`));
  if (s.type === 'groups') out.push(...s.groups.filter((g) => g.items.length).map((g) => `${g.label}: ${g.items.join(', ')}`));
  if (s.type === 'entries') {
    for (const e of s.entries) {
      out.push([e.heading, e.dates].filter(Boolean).join(' | '));
      const sub = [e.subheading, e.location].filter(Boolean).join(', ');
      if (sub) out.push(sub);
      out.push(...e.bullets.map((b) => `• ${b}`));
      out.push('');
    }
  }
  out.push('');
  return out;
}

/** Plain-text rendering, used for copy-to-clipboard and for export verification. */
export function renderText(doc: AnyDocument): string {
  const name = displayName(doc.header.name);
  if (doc.kind === 'resume') {
    const lines = [name];
    if (doc.header.headline) lines.push(doc.header.headline);
    if (doc.header.contact.length) lines.push(doc.header.contact.map(displayContact).join(' | '));
    lines.push('');
    for (const s of doc.sections) lines.push(...sectionText(s));
    return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  return [
    name,
    doc.header.contact.map(displayContact).join(' | '),
    '',
    doc.date,
    '',
    ...doc.recipient,
    '',
    doc.salutation,
    '',
    ...doc.paragraphs.flatMap((p) => [p, '']),
    doc.closing,
    '',
    displayName(doc.signature),
  ]
    .join('\n')
    .trim();
}

/** File name for downloads: "Jordan-Reyes-Resume-Acme.pdf" (ASCII-safe). */
export function downloadName(doc: AnyDocument, company: string | null, ext: 'pdf' | 'docx' | 'txt'): string {
  const clean = (s: string): string =>
    s
      // German spelling keeps umlauts apart: "Börse" is "Boerse", never "Borse".
      .replace(/[äöüÄÖÜß]/g, (c) => ({ ä: 'ae', ö: 'oe', ü: 'ue', Ä: 'Ae', Ö: 'Oe', Ü: 'Ue', ß: 'ss' })[c]!)
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
  const parts = [clean(displayName(doc.header.name)) || 'Document', doc.kind === 'resume' ? 'Resume' : 'Cover-Letter'];
  if (company) parts.push(clean(company));
  return `${parts.filter(Boolean).join('-')}.${ext}`;
}

import type { AnyDocument, DocSection } from '../../shared/documents.ts';

/*
 * No em dashes in anything Perfect Suit writes. Recruiters increasingly read
 * them as a sign of machine-written text, so the writer is told not to use
 * them, the editing pass rewrites any it finds, and this is the guarantee:
 * every document is passed through it before it is saved, previewed or
 * rendered.
 *
 * Ranges keep a proper en dash ("2019–2021", "Jan 2020 – Present"). In prose
 * a pair of dashes around an aside becomes parentheses and a single dash a
 * comma; in a headline it becomes " | ". Hyphens are never touched.
 */

/** Em dash, horizontal bar, two- and three-em dashes, and their small and vertical forms. */
const EM = '\u2014\u2015\u2E3A\u2E3B\uFE58\uFE31';
/** An em dash, or a double hyphen used as one ("word--word", "word -- word"; never a "--flag"). */
const DASH = `(?:[${EM}]|(?<=\\w)--(?=\\w)|--(?=\\s))`;

const MONTH = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?';
/** What may follow a range dash: a number, a quarter, a month or an open end. */
const RANGE_END = `(?=(?:\\d|Q[1-4]\\b|${MONTH}(?:\\s|$)|Present\\b|Current\\b|Now\\b|Today\\b|Date\\b))`;
const STARTS_RANGE_END = new RegExp(`^${RANGE_END}`, 'i');
const ENDS_IN_MONTH = new RegExp(`(?:^|\\s)${MONTH}$`, 'i');

/**
 * A spaced en dash between words ("Python \u2013 Go") is an em dash in disguise;
 * one in a range ("2019 \u2013 2021", "Sep \u2013 Dec", "2020 \u2013 Present") is not.
 * The disguised ones are turned into em dashes so one set of rules handles both.
 */
function unmaskEnDashes(text: string): string {
  return text.replace(/(\S)(\s+)\u2013(\s+)/g, (m, left: string, a: string, b: string, offset: number, whole: string) => {
    const before = whole.slice(0, offset + left.length);
    const rest = whole.slice(offset + m.length);
    const range = /\d$/.test(left) || ENDS_IN_MONTH.test(before) || STARTS_RANGE_END.test(rest);
    return range ? m : `${left}${a}\u2014${b}`;
  });
}

/** True when the text holds an em dash or something standing in for one. */
export function hasEmDash(text: string): boolean {
  return new RegExp(DASH).test(unmaskEnDashes(text));
}

export function plainDashes(text: string, opts: { headline?: boolean } = {}): string {
  let t = unmaskEnDashes(text);
  if (!new RegExp(DASH).test(t) && !/^\s*[\u2013-]\s/.test(t)) return text;
  // Ranges: "10\u201415%", "2019 \u2014 2021", "Q1--Q3", "Jan 2020 \u2014 Present".
  t = t.replace(new RegExp(`(\\d)(\\s*)${DASH}(\\s*)${RANGE_END}`, 'gi'), (_m, d: string, a: string, b: string) => `${d}${a || b ? ' \u2013 ' : '\u2013'}`);
  // A dash opening the text, as in a pasted bullet ("\u2014 Built\u2026", "- Built\u2026").
  t = t.replace(new RegExp(`^\\s*(?:${DASH}|[\u2013-](?=\\s))\\s*`), '');
  if (opts.headline) {
    t = t.replace(new RegExp(`\\s*${DASH}\\s*`, 'g'), ' | ');
  } else {
    // A short aside between two dashes reads best in parentheses; single words between dashes are a list.
    t = t.replace(new RegExp(`\\s*${DASH}\\s*([^${EM}.!?;]{1,80}?)\\s*${DASH}\\s*`, 'g'), (_m, inner: string) =>
      /\s/.test(inner.trim()) ? ` (${inner.trim()}) ` : `, ${inner.trim()}, `,
    );
    t = t.replace(new RegExp(`\\s*${DASH}\\s*`, 'g'), ', ');
  }
  return t
    .replace(/\s+([,;:.!?)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .replace(/,\s*,/g, ',')
    .replace(/,([.;:!?])/g, '$1')
    .replace(/([:;(])\s*,\s*/g, '$1 ')
    .replace(/\(\s+/g, '(')
    .replace(/(?:,\s*|\s\|\s*)$/, '')
    .replace(/^\s*,\s*/, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

function cleanSection(s: DocSection): DocSection {
  const p = (x: string): string => plainDashes(x);
  switch (s.type) {
    case 'paragraph':
      return { ...s, title: p(s.title), text: p(s.text) };
    case 'list':
      return { ...s, title: p(s.title), items: s.items.map(p) };
    case 'groups':
      return { ...s, title: p(s.title), groups: s.groups.map((g) => ({ label: p(g.label), items: g.items.map(p) })) };
    case 'entries':
      return {
        ...s,
        title: p(s.title),
        entries: s.entries.map((e) => ({
          ...e,
          heading: p(e.heading),
          subheading: e.subheading === null ? null : p(e.subheading),
          location: e.location === null ? null : p(e.location),
          // Dates are a range by nature: any dash between them is an en dash.
          dates: e.dates === null ? null : e.dates.replace(new RegExp(`\\s*${DASH}\\s*`, 'g'), ' \u2013 '),
          bullets: e.bullets.map(p),
        })),
      };
  }
}

/**
 * Contact items are addresses, not prose: a double hyphen may be part of one
 * ("xn--bcher-kva.example"), so only a literal em dash is replaced there.
 */
const contactItem = (x: string): string => x.replace(new RegExp(`\\s*[${EM}]\\s*`, 'g'), ' ').trim();

/** A copy of the document with every em dash replaced. */
export function withoutEmDashes<T extends AnyDocument>(doc: T): T {
  const p = (x: string): string => plainDashes(x);
  if (doc.kind === 'resume') {
    return {
      ...doc,
      header: { name: p(doc.header.name), headline: doc.header.headline === null ? null : plainDashes(doc.header.headline, { headline: true }), contact: doc.header.contact.map(contactItem) },
      sections: doc.sections.map(cleanSection),
    };
  }
  return {
    ...doc,
    header: { name: p(doc.header.name), contact: doc.header.contact.map(contactItem) },
    date: p(doc.date),
    recipient: doc.recipient.map(p),
    salutation: p(doc.salutation),
    paragraphs: doc.paragraphs.map(p),
    closing: p(doc.closing),
    signature: p(doc.signature),
  };
}

/** How many em dashes (or stand-ins) a document holds. */
export function countEmDashes(doc: AnyDocument): number {
  return (unmaskEnDashes(JSON.stringify(doc)).match(new RegExp(DASH, 'g')) ?? []).length;
}

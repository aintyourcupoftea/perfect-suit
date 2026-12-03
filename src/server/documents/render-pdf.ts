import { readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import type { AnyDocument, CoverLetterDocument, DocEntry, DocSection, ResumeDocument } from '../../shared/documents.ts';
import { contactLink, displayContact, displayName } from './format.ts';
import { atDensity, fontPath, MAX_DENSITY_LEVEL, PAPER, type PaperSize, type TemplateSpec } from './templates.ts';

type Pdf = PDFKit.PDFDocument;
type StructElement = ReturnType<Pdf['struct']>;
/**
 * What each piece of the page is, for software that reads the structure rather than the shapes:
 * screen readers, and the PDF-to-text and AI tools that follow tags.
 * Artifact marks decoration (rules, bullet dots, running heads) that is not content.
 */
type Tag = 'H1' | 'H2' | 'H3' | 'P' | 'LBody' | 'Artifact';
type TextOpts = PDFKit.Mixins.TextOptions;

/**
 * Ligature glyphs (fi, ft, ff…) look identical but some PDF text extractors —
 * including ones used by applicant tracking systems — drop characters from
 * them ("Sofware Engineer"). Every string is therefore set without ligatures.
 */
const NO_LIGATURES = { features: { liga: false, clig: false, dlig: false } } as unknown as TextOpts;

const F = { R: 'body-regular', I: 'body-italic', S: 'body-semibold', B: 'body-bold' } as const;
type FontKey = (typeof F)[keyof typeof F];

/** A last page this empty is pulled back onto the previous one when tightening can do it. */
export const SHORT_LAST_PAGE = 0.35;
const EPS = 0.01;

/* ------------------------------------------------------------------------- */
/* Measuring and line breaking                                                */
/* ------------------------------------------------------------------------- */

const fontFiles = new Map<string, Buffer>();
function fontData(path: string): Buffer {
  let data = fontFiles.get(path);
  if (!data) {
    data = readFileSync(path);
    fontFiles.set(path, data);
  }
  return data;
}

interface Ctx {
  pdf: Pdf;
  spec: TemplateSpec;
  x: number;
  width: number;
  top: number;
  bottom: number;
  widths: Map<string, number>;
}

function setup(spec: TemplateSpec, paper: PaperSize, info?: { title: string; author: string }): Ctx {
  const size = PAPER[paper];
  const pdf = new PDFDocument({
    size: [size.width, size.height],
    margins: spec.margin,
    // Only what a recruiter would expect to see; no tool or pipeline metadata.
    info: info ? { Title: info.title, Author: info.author, Subject: info.title, Creator: info.author, Producer: info.author } : {},
    lang: 'en-US',
    displayTitle: true,
    pdfVersion: '1.7',
    // A tagged PDF: headings, paragraphs and lists in reading order, decoration marked as such.
    tagged: true,
  });
  pdf.registerFont(F.R, fontData(fontPath(spec, 'regular')));
  pdf.registerFont(F.I, fontData(fontPath(spec, 'italic')));
  pdf.registerFont(F.S, fontData(fontPath(spec, 'semibold')));
  pdf.registerFont(F.B, fontData(fontPath(spec, 'bold')));
  return {
    pdf,
    spec,
    x: spec.margin.left,
    width: size.width - spec.margin.left - spec.margin.right,
    top: spec.margin.top,
    bottom: size.height - spec.margin.bottom,
    widths: new Map(),
  };
}

function widthOf(c: Ctx, font: FontKey, size: number, text: string, tracking = 0): number {
  const key = `${font}|${size}|${tracking}|${text}`;
  let w = c.widths.get(key);
  if (w === undefined) {
    w = c.pdf.font(font).fontSize(size).widthOfString(text, { ...NO_LIGATURES, characterSpacing: tracking });
    c.widths.set(key, w);
  }
  return w;
}

const measurers = new Map<string, Ctx>();
/** Width of one line of text set in a template's face, in points. */
export function textWidth(spec: TemplateSpec, size: number, text: string, face: 'regular' | 'italic' | 'semibold' = 'regular'): number {
  let c = measurers.get(spec.id);
  if (!c) {
    c = setup(spec, 'letter');
    measurers.set(spec.id, c);
  }
  return widthOf(c, face === 'regular' ? F.R : face === 'italic' ? F.I : F.S, size, text);
}

function lineHeight(c: Ctx, font: FontKey, size: number): number {
  return c.pdf.font(font).fontSize(size).currentLineHeight(true);
}

interface Seg {
  text: string;
  font: FontKey;
  color: string;
  link?: string | null;
}

interface Piece extends Seg {
  width: number;
}

interface Line {
  pieces: Piece[];
  width: number;
  /**
   * The line ended at a space. It is drawn, invisibly, at the line's end, so software that joins a
   * paragraph's lines (tag-aware readers, screen readers) reads "microservices over", not "microservicesover".
   */
  spaceAfter?: boolean;
}

/**
 * Greedy line breaking at spaces, the way a typesetter would: words are never
 * split unless a single word is wider than the line (long URLs). Returns lines
 * of same-style pieces so each line is painted as real text with real spaces.
 */
function wrap(c: Ctx, segs: Seg[], size: number, width: number, tracking: number): Line[] {
  const words: Array<{ text: string; seg: Seg; space: boolean }> = [];
  let pendingSpace = false;
  for (const seg of segs) {
    for (const part of seg.text.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s+$/.test(part)) {
        pendingSpace = true;
        continue;
      }
      words.push({ text: part, seg, space: pendingSpace && words.length > 0 });
      pendingSpace = false;
    }
  }
  const limit = width - 0.5;
  type Word = (typeof words)[number];
  const rows: Word[][] = [[]];
  const spaced = new Set<Word[]>();
  let rowW = 0;
  for (const word of words) {
    const w = widthOf(c, word.seg.font, size, word.text, tracking);
    const space = word.space ? widthOf(c, word.seg.font, size, ' ', tracking) + tracking : 0;
    let row = rows[rows.length - 1]!;
    if (row.length > 0 && rowW + space + w > limit) {
      if (word.space) spaced.add(row);
      row = [];
      rows.push(row);
    }
    if (row.length > 0) {
      row.push(word);
      rowW += space + w;
      continue;
    }
    if (w <= limit) {
      row.push({ ...word, space: false });
      rowW = w;
      continue;
    }
    // A single word wider than the line: break it by characters.
    let chunk = '';
    for (const ch of word.text) {
      if (chunk && widthOf(c, word.seg.font, size, chunk + ch, tracking) > limit) {
        rows[rows.length - 1]!.push({ text: chunk, seg: word.seg, space: false });
        rows.push([]);
        chunk = '';
      }
      chunk += ch;
    }
    rows[rows.length - 1]!.push({ text: chunk, seg: word.seg, space: false });
    rowW = widthOf(c, word.seg.font, size, chunk, tracking);
  }
  if (rows.length === 1 && rows[0]!.length === 0) return [{ pieces: [], width: 0 }];
  return rows
    .filter((r) => r.length > 0)
    .map((row) => {
      const pieces: Piece[] = [];
      for (const word of row) {
        const prev = pieces[pieces.length - 1];
        if (prev && prev.font === word.seg.font && prev.color === word.seg.color && prev.link === (word.seg.link ?? null)) {
          prev.text += (word.space ? ' ' : '') + word.text;
        } else {
          if (prev && word.space) prev.text += ' ';
          pieces.push({ text: word.text, font: word.seg.font, color: word.seg.color, link: word.seg.link ?? null, width: 0 });
        }
      }
      for (const p of pieces) p.width = widthOf(c, p.font, size, p.text, tracking);
      return { pieces, width: pieces.reduce((s, p) => s + p.width, 0), spaceAfter: spaced.has(row) };
    });
}

/**
 * Break a text into lines, avoiding a runt (one short word alone on the last
 * line) by tightening letter spacing very slightly when that saves the line.
 */
function breakLines(c: Ctx, segs: Seg[], size: number, width: number, tighten: boolean): { lines: Line[]; tracking: number } {
  const lines = wrap(c, segs, size, width, 0);
  if (!tighten || lines.length < 2 || lines[lines.length - 1]!.width > width * 0.3) return { lines, tracking: 0 };
  for (const t of [-0.01 * size, -0.02 * size]) {
    const tighter = wrap(c, segs, size, width, t);
    if (tighter.length < lines.length) return { lines: tighter, tracking: t };
  }
  return { lines, tracking: 0 };
}

function paintLine(c: Ctx, line: Line, x: number, y: number, size: number, tracking: number): void {
  let at = x;
  for (const p of line.pieces) {
    c.pdf.font(p.font).fontSize(size).fillColor(p.color);
    c.pdf.text(p.text, at, y, { ...NO_LIGATURES, lineBreak: false, characterSpacing: tracking, ...(p.link ? { link: p.link } : {}) });
    at += p.width;
  }
  if (line.spaceAfter) c.pdf.text(' ', at, y, { ...NO_LIGATURES, lineBreak: false, characterSpacing: tracking });
}

/* ------------------------------------------------------------------------- */
/* Blocks: the units pagination works with                                    */
/* ------------------------------------------------------------------------- */

interface Row {
  h: number;
  paint(y: number): void;
  /** What the row's text is. Rows of one block share the block's tag unless they say otherwise. */
  tag?: Tag;
  /** Rows with the same key form one element (the lines of one paragraph); defaults to the block. */
  el?: string;
  /** Decoration drawn with the row but not part of its text, such as a bullet's dot. */
  decor?(y: number): void;
}

/** Give rows a tag, as one element. */
function tagged(rows: Row[], tag: Tag, el: string): Row[] {
  for (const r of rows) {
    r.tag = tag;
    r.el = el;
  }
  return rows;
}

/**
 * A run of rows that belongs together. Blocks are never split across pages
 * unless `splittable` (long letter paragraphs), and then only with at least
 * two lines on each side. `keepWithNext` chains a block to the one after it,
 * so a heading never ends a page and an entry starts with its first bullets.
 */
interface Block {
  id: string;
  before: number;
  rows: Row[];
  after: number;
  keepWithNext: boolean;
  /** `keepWithNext` is a preference: pagination may break it rather than leave a large gap at the foot of a page. */
  softKeep?: boolean;
  splittable: boolean;
  /** Painted above this block when it opens a page, so a role that runs over the break is labelled ("… (continued)"). */
  continuation?: Block;
  /** Headings stay tight to what follows them when a page is bottom-aligned; a label is added by pagination, not document content. */
  role?: 'title' | 'entry' | 'label';
  /** One item of a list (a bullet). Consecutive items form one list. */
  listItem?: boolean;
}

function textRows(
  c: Ctx,
  segs: Seg[],
  size: number,
  x: number,
  width: number,
  opts: { lineGap: number; align?: 'left' | 'center'; tighten?: boolean },
): Row[] {
  const { lines, tracking } = breakLines(c, segs, size, width, opts.tighten ?? false);
  const h = Math.max(...segs.map((s) => lineHeight(c, s.font, size))) + opts.lineGap;
  return lines.map((line) => ({
    h,
    paint: (y: number) => paintLine(c, line, opts.align === 'center' ? x + (width - line.width) / 2 : x, y, size, tracking),
  }));
}

/** Split contact items over the fewest lines, as evenly as possible, so no item sits alone. */
function balanceContact(widths: number[], sep: number, max: number): number[][] {
  const n = widths.length;
  const span = (a: number, b: number): number => widths.slice(a, b).reduce((s, w) => s + w, 0) + sep * (b - a - 1);
  let best: { cuts: number[]; worst: number } | null = null;
  const search = (start: number, linesLeft: number, cuts: number[], worst: number): void => {
    if (linesLeft === 1) {
      const w = span(start, n);
      if (w <= max && (!best || Math.max(worst, w) < best.worst)) best = { cuts: [...cuts, n], worst: Math.max(worst, w) };
      return;
    }
    for (let end = start + 1; end <= n - (linesLeft - 1); end++) {
      const w = span(start, end);
      if (w > max) break;
      search(end, linesLeft - 1, [...cuts, end], Math.max(worst, w));
    }
  };
  for (let k = 1; k <= n && !best; k++) search(0, k, [], 0);
  const cuts = (best as { cuts: number[] } | null)?.cuts ?? widths.map((_, i) => i + 1);
  const out: number[][] = [];
  let start = 0;
  for (const end of cuts) {
    out.push(Array.from({ length: end - start }, (_, i) => start + i));
    start = end;
  }
  return out;
}

function headerBlock(c: Ctx, name: string, headline: string | null, contact: string[]): Block {
  const { spec } = c;
  const align = spec.headerAlign;
  const rows: Row[] = [];
  const nameFont = spec.nameStyle.weight === 'bold' ? F.B : F.S;
  const nameText = spec.nameStyle.uppercase ? name.toUpperCase() : name;
  const nameW = widthOf(c, nameFont, spec.size.name, nameText, spec.nameStyle.tracking);
  rows.push({
    h: lineHeight(c, nameFont, spec.size.name) + spec.space.afterName,
    tag: 'H1',
    el: 'name',
    paint: (y) => {
      c.pdf.font(nameFont).fontSize(spec.size.name).fillColor(spec.color.accent);
      const x = align === 'center' ? c.x + (c.width - nameW) / 2 : c.x;
      c.pdf.text(nameText, x, y, { ...NO_LIGATURES, lineBreak: false, characterSpacing: spec.nameStyle.tracking });
    },
  });
  if (headline) {
    // One line: ease the size down a little before letting it wrap.
    let size = spec.size.headline;
    for (const s of [1, 0.96, 0.92, 0.88]) {
      size = Math.round(spec.size.headline * s * 100) / 100;
      if (widthOf(c, F.R, size, headline) <= c.width - 0.5) break;
    }
    if (widthOf(c, F.R, size, headline) > c.width - 0.5) size = spec.size.headline;
    const lines = tagged(textRows(c, [{ text: headline, font: F.R, color: spec.color.text }], size, c.x, c.width, { lineGap: 0, align }), 'P', 'headline');
    lines[lines.length - 1]!.h += 2;
    rows.push(...lines);
  }
  if (contact.length) {
    const items = contact.map((item) => ({ text: displayContact(item), link: contactLink(item) }));
    const sep = '   ·   ';
    const sepW = widthOf(c, F.R, spec.size.contact, sep);
    const widths = items.map((i) => widthOf(c, F.R, spec.size.contact, i.text));
    const groups = balanceContact(widths, sepW, c.width - 0.5);
    for (const [g, group] of groups.entries()) {
      const more = g < groups.length - 1;
      const total = group.reduce((s, i) => s + widths[i]!, 0) + sepW * (group.length - 1);
      rows.push({
        h: lineHeight(c, F.R, spec.size.contact) + 1.5,
        tag: 'P',
        el: 'contact',
        paint: (y) => {
          let x = align === 'center' ? c.x + (c.width - total) / 2 : c.x;
          c.pdf.font(F.R).fontSize(spec.size.contact).fillColor(spec.color.muted);
          group.forEach((i, k) => {
            if (k > 0) {
              c.pdf.text(sep, x, y, { ...NO_LIGATURES, lineBreak: false });
              x += sepW;
            }
            const link = items[i]!.link;
            c.pdf.text(items[i]!.text, x, y, { ...NO_LIGATURES, lineBreak: false, ...(link ? { link } : {}) });
            x += widths[i]!;
            // The next row goes on with more contact details: keep them apart for a reader of the text.
            if (more && k === group.length - 1) c.pdf.text(' ', x, y, { ...NO_LIGATURES, lineBreak: false });
          });
        },
      });
    }
  }
  return { id: 'header', before: 0, rows, after: spec.space.afterHeader, keepWithNext: true, splittable: false };
}

function titleBlock(c: Ctx, id: string, title: string): Block {
  const { spec } = c;
  const text = spec.sectionTitle.uppercase ? title.toUpperCase() : title;
  const rows: Row[] = [
    {
      h: lineHeight(c, F.S, spec.size.section),
      tag: 'H2',
      paint: (y) => {
        c.pdf.font(F.S).fontSize(spec.size.section).fillColor(spec.sectionTitle.accent ? spec.color.accent : spec.color.text);
        c.pdf.text(text, c.x, y, { ...NO_LIGATURES, lineBreak: false, characterSpacing: spec.sectionTitle.tracking });
      },
    },
  ];
  if (spec.sectionTitle.rule) {
    rows.push({
      h: 1.5 + spec.space.afterSectionTitle,
      tag: 'Artifact',
      paint: (y) => {
        c.pdf.moveTo(c.x, y + 1.5).lineTo(c.x + c.width, y + 1.5).lineWidth(0.6).strokeColor(spec.color.rule).stroke();
      },
    });
  }
  return {
    id: `${id}:title`,
    before: spec.space.sectionBefore,
    rows,
    after: spec.sectionTitle.rule ? 0 : Math.max(0, spec.space.afterSectionTitle - 1),
    keepWithNext: true,
    splittable: false,
    role: 'title',
  };
}

function bulletBlock(c: Ctx, id: string, text: string): Block {
  const { spec } = c;
  const textX = c.x + spec.bullet.indent + spec.bullet.textIndent;
  const rows = textRows(c, [{ text, font: F.R, color: spec.color.text }], spec.size.body, textX, c.width - spec.bullet.indent - spec.bullet.textIndent, {
    lineGap: spec.space.lineGap,
    tighten: true,
  });
  const first = rows[0];
  if (first) {
    // The dot is decoration: a list item is a list item without it.
    first.decor = (y) => {
      c.pdf.font(F.R).fontSize(spec.size.body).fillColor(spec.color.muted);
      c.pdf.text(spec.bullet.glyph, c.x + spec.bullet.indent, y, { ...NO_LIGATURES, lineBreak: false });
    };
  }
  return { id, before: 0, rows: tagged(rows, 'LBody', id), after: spec.space.bullet, keepWithNext: false, splittable: false, listItem: true };
}

/**
 * Keep a short list whole; in a longer one, keep the first two and the last
 * two together. Only the first link is firm, so a heading always opens with
 * two bullets; the others give way when keeping them would leave a gap.
 */
function chainBullets(blocks: Block[]): void {
  const n = blocks.length;
  blocks.forEach((b, i) => {
    b.keepWithNext = i < n - 1 && (n <= 3 || i === 0 || i === n - 2);
    b.softKeep = b.keepWithNext && i > 0;
  });
}

function entryBlocks(c: Ctx, sectionId: string, e: DocEntry): Block[] {
  const { spec } = c;
  const gutter = 14;
  // The employer is one of the few things a recruiter's eye goes to first: set it upright in the body colour, the place quieter.
  const subSegs: Seg[] = [];
  if (e.subheading) subSegs.push({ text: e.subheading, font: F.R, color: spec.color.text });
  if (e.location) subSegs.push({ text: e.subheading ? `  ·  ${e.location}` : e.location, font: F.R, color: spec.color.muted });
  const sub = subSegs.map((x) => x.text).join('');
  const datesW = e.dates ? widthOf(c, F.R, spec.size.meta, e.dates) : 0;
  const subW = subSegs.reduce((w, x) => w + widthOf(c, x.font, spec.size.meta, x.text), 0);
  // A heading too long to share its line with the dates hands them to the employer line instead of wrapping.
  const datesOnSub =
    Boolean(e.dates && sub) &&
    widthOf(c, F.S, spec.size.entry, e.heading) > c.width - datesW - gutter &&
    subW + gutter + datesW <= c.width;
  const headWidth = e.dates && !datesOnSub ? c.width - datesW - gutter : c.width;
  const rows = tagged(textRows(c, [{ text: e.heading, font: F.S, color: spec.color.text }], spec.size.entry, c.x, headWidth, { lineGap: spec.space.lineGap }), 'H3', `${sectionId}:${e.id}:heading`);
  const paintDates = (y: number): void => {
    c.pdf.font(F.R).fontSize(spec.size.meta).fillColor(spec.color.muted);
    // Led by a space, set just left of the dates, so a reader of the text gets "Engineer Mar 2021", not "EngineerMar 2021".
    const space = widthOf(c, F.R, spec.size.meta, ' ');
    c.pdf.text(` ${e.dates!}`, c.x + c.width - datesW - space, y, { ...NO_LIGATURES, lineBreak: false });
  };
  if (e.dates && !datesOnSub) {
    const paintHead = rows[0]!.paint;
    rows[0]!.paint = (y) => {
      paintHead(y);
      paintDates(y + (spec.size.entry - spec.size.meta) * 0.55);
    };
  }
  if (sub) {
    const subRows = tagged(
      textRows(c, subSegs, spec.size.meta, c.x, datesOnSub ? c.width - datesW - gutter : c.width, { lineGap: spec.space.lineGap }),
      'P',
      `${sectionId}:${e.id}:sub`,
    );
    if (datesOnSub) {
      const paintSub = subRows[0]!.paint;
      subRows[0]!.paint = (y) => {
        paintSub(y);
        paintDates(y);
      };
    }
    rows.push(...subRows);
  }
  const head: Block = {
    id: `${sectionId}:${e.id}`,
    before: spec.space.entryBefore,
    rows,
    after: spec.space.afterEntryHead,
    keepWithNext: e.bullets.length > 0,
    splittable: false,
    role: 'entry',
  };
  // No dates on the label, so a parser never reads it as a second role.
  const continuation: Block = {
    id: `${sectionId}:${e.id}:continued`,
    before: 0,
    rows: textRows(
      c,
      [
        { text: e.heading, font: F.S, color: spec.color.text },
        { text: ' (continued)', font: F.I, color: spec.color.muted },
      ],
      spec.size.entry,
      c.x,
      c.width,
      { lineGap: spec.space.lineGap },
    ),
    after: spec.space.afterEntryHead,
    keepWithNext: true,
    splittable: false,
    role: 'label',
  };
  const bullets = e.bullets.map((b, i) => ({ ...bulletBlock(c, `${sectionId}:${e.id}:b${i + 1}`, b), continuation }));
  chainBullets(bullets);
  return [head, ...bullets];
}

function sectionBlocks(c: Ctx, s: DocSection): Block[] {
  const { spec } = c;
  const blocks: Block[] = [titleBlock(c, s.id, s.title)];
  switch (s.type) {
    case 'paragraph':
      blocks.push({
        id: `${s.id}:text`,
        before: 0,
        rows: textRows(c, [{ text: s.text, font: F.R, color: spec.color.text }], spec.size.body, c.x, c.width, { lineGap: spec.space.lineGap, tighten: true }),
        after: 0,
        keepWithNext: false,
        splittable: false,
      });
      break;
    case 'groups': {
      const groups = s.groups.filter((g) => g.items.length);
      groups.forEach((g, i) => {
        blocks.push({
          id: `${s.id}:g${i + 1}`,
          before: 0,
          rows: textRows(
            c,
            [
              { text: `${g.label}: `, font: F.S, color: spec.color.text },
              { text: g.items.join(', '), font: F.R, color: spec.color.text },
            ],
            spec.size.body,
            c.x,
            c.width,
            { lineGap: spec.space.lineGap, tighten: true },
          ),
          after: 1.5,
          keepWithNext: i < groups.length - 1,
          splittable: false,
        });
      });
      break;
    }
    case 'list': {
      const items = s.items.map((item, i) => bulletBlock(c, `${s.id}:i${i + 1}`, item));
      chainBullets(items);
      blocks.push(...items);
      break;
    }
    case 'entries':
      for (const e of s.entries) blocks.push(...entryBlocks(c, s.id, e));
      break;
  }
  return blocks;
}

function resumeBlocks(c: Ctx, doc: ResumeDocument): Block[] {
  const blocks = [headerBlock(c, displayName(doc.header.name), doc.header.headline, doc.header.contact)];
  for (const s of doc.sections) blocks.push(...sectionBlocks(c, s));
  // The header stays with the first section's opening; the last block chains to nothing.
  blocks[blocks.length - 1]!.keepWithNext = false;
  return blocks;
}

function letterBlocks(c: Ctx, doc: CoverLetterDocument): Block[] {
  const { spec } = c;
  const size = spec.size.body + 0.5;
  const lineGap = spec.space.lineGap + 1;
  const para = (id: string, text: string, before: number, after: number, splittable = false): Block => ({
    id,
    before,
    rows: textRows(c, [{ text, font: F.R, color: spec.color.text }], size, c.x, c.width, { lineGap, tighten: splittable }),
    after,
    keepWithNext: false,
    splittable,
  });
  const header = headerBlock(c, displayName(doc.header.name), null, doc.header.contact);
  header.keepWithNext = false;
  const blocks: Block[] = [header, para('date', doc.date, 8, spec.space.paragraph + 2)];
  if (doc.recipient.length) {
    // Each address line is its own paragraph, so "Hiring Team" and the company are never read as one.
    const rows = doc.recipient.flatMap((line, i) => tagged(para('recipient', line, 0, 0).rows, 'P', `recipient:${i}`));
    blocks.push({ id: 'recipient', before: 0, rows, after: spec.space.paragraph + 2, keepWithNext: false, splittable: false });
  }
  blocks.push({ ...para('salutation', doc.salutation, 0, spec.space.paragraph), keepWithNext: true });
  doc.paragraphs.forEach((p, i) => blocks.push(para(`p${i + 1}`, p, 0, spec.space.paragraph, true)));
  blocks[blocks.length - 1]!.keepWithNext = true;
  const closing = para('closing', doc.closing, 0, 0);
  const gap: Row = { h: spec.space.paragraph * 2.4, paint: () => undefined, tag: 'Artifact' };
  const signature = para('signature', displayName(doc.signature), 0, 0);
  blocks.push({ id: 'closing', before: 0, rows: [...tagged(closing.rows, 'P', 'closing'), gap, ...tagged(signature.rows, 'P', 'signature')], after: 0, keepWithNext: false, splittable: false });
  return blocks;
}

/* ------------------------------------------------------------------------- */
/* Pagination                                                                 */
/* ------------------------------------------------------------------------- */

interface Placed {
  block: Block;
  from: number;
  to: number;
  y: number;
}

interface Page {
  items: Placed[];
  end: number;
}

const rowsHeight = (b: Block, from: number, to: number): number => b.rows.slice(from, to).reduce((s, r) => s + r.h, 0);

function paginate(c: Ctx, blocks: Block[]): Page[] {
  const pages: Page[] = [{ items: [], end: c.top }];
  const pageHeight = c.bottom - c.top;
  // More empty space than this at the foot of a page is worth breaking a soft link to avoid.
  const maxGap = 3.5 * lineHeight(c, F.R, c.spec.size.body);
  let y = c.top;
  const page = (): Page => pages[pages.length - 1]!;
  const atTop = (): boolean => page().items.length === 0;
  const newPage = (): void => {
    pages.push({ items: [], end: c.top });
    y = c.top;
  };
  const place = (b: Block, from: number, to: number): void => {
    if (from === 0 && atTop() && b.continuation) {
      const label = b.continuation;
      page().items.push({ block: label, from: 0, to: label.rows.length, y });
      y += rowsHeight(label, 0, label.rows.length) + label.after;
    } else if (from === 0 && !atTop()) y += b.before;
    page().items.push({ block: b, from, to, y });
    y += rowsHeight(b, from, to) + (to === b.rows.length ? b.after : 0);
    page().end = y;
  };
  const labelHeight = (b: Block): number => (b.continuation ? rowsHeight(b.continuation, 0, b.continuation.rows.length) + b.continuation.after : 0);
  const chainHeight = (chain: Block[], top: boolean): number =>
    chain.reduce((s, b, k) => s + (k === 0 && top ? labelHeight(b) : b.before) + rowsHeight(b, 0, b.rows.length) + b.after, 0);
  /** Lay one block down alone, across as many pages as it needs (only for blocks taller than a page). */
  const force = (b: Block): void => {
    let from = 0;
    while (from < b.rows.length) {
      let to = from;
      const start = from === 0 ? y + (atTop() ? labelHeight(b) : b.before) : y;
      let h = 0;
      while (to < b.rows.length && start + h + b.rows[to]!.h <= c.bottom + EPS) h += b.rows[to++]!.h;
      if (to === from) {
        if (!atTop()) {
          newPage();
          continue;
        }
        to = from + 1;
      }
      place(b, from, to);
      from = to;
      if (from < b.rows.length) newPage();
    }
  };

  let i = 0;
  while (i < blocks.length) {
    let j = i;
    while (blocks[j]!.keepWithNext && j + 1 < blocks.length) j++;
    const chain = blocks.slice(i, j + 1);
    if (y + chainHeight(chain, atTop()) <= c.bottom + EPS) {
      for (const b of chain) place(b, 0, b.rows.length);
      i = j + 1;
      continue;
    }
    // A long paragraph may break, keeping at least two lines on each side.
    const first = chain[0]!;
    const n = first.rows.length;
    if (first.splittable && n >= 4) {
      const rest = chainHeight(chain.slice(1), false);
      const room = c.bottom - y - (atTop() ? 0 : first.before);
      let k = 0;
      for (let cand = n - 2; cand >= 2; cand--) {
        if (rowsHeight(first, 0, cand) > room + EPS) continue;
        if (rowsHeight(first, cand, n) + first.after + rest <= pageHeight + EPS) {
          k = cand;
          break;
        }
      }
      if (k > 0) {
        place(first, 0, k);
        newPage();
        place(first, k, n);
        for (const b of chain.slice(1)) place(b, 0, b.rows.length);
        i = j + 1;
        continue;
      }
    }
    // Moving the whole chain on would leave a large gap here: break its last soft link that lets the start fit.
    if (!atTop() && c.bottom - y > maxGap) {
      let k = chain.length - 2;
      while (k >= 0 && !(chain[k]!.softKeep && y + chainHeight(chain.slice(0, k + 1), false) <= c.bottom + EPS)) k--;
      if (k >= 0) {
        for (const b of chain.slice(0, k + 1)) place(b, 0, b.rows.length);
        newPage();
        i += k + 1;
        continue;
      }
    }
    if (!atTop() && chainHeight(chain, true) <= pageHeight + EPS) {
      newPage();
      continue;
    }
    // Taller than a whole page: give up on keeping it together, one block at a time.
    if (!atTop() && chainHeight([first], false) > c.bottom - y + EPS && chainHeight([first], true) <= pageHeight + EPS) newPage();
    if (y + chainHeight([first], atTop()) <= c.bottom + EPS) place(first, 0, n);
    else force(first);
    i++;
  }
  return pages;
}

/** Share of a page's slack the space above a block may take: most between sections, least between bullets. */
const STRETCH = { title: 3, entry: 2, other: 1 } as const;

/**
 * Bottom-align every page but the last, as a book is set, so a page that ends
 * early (because the next entry had to stay whole) never leaves a gap at its
 * foot. The slack goes into the space between sections first, then between
 * entries, then between bullets, a few points at most per gap, and never
 * between a heading and what it introduces or inside a block.
 */
function justify(c: Ctx, pages: Page[]): void {
  const perUnit = c.spec.size.body * 0.4;
  for (const page of pages.slice(0, -1)) {
    const slack = c.bottom - page.end;
    if (slack <= EPS) continue;
    const weights = page.items.map((it, i): number => {
      const prev = page.items[i - 1]?.block;
      if (!prev || prev.role || it.from > 0) return 0;
      return it.block.role === 'title' ? STRETCH.title : it.block.role === 'entry' ? STRETCH.entry : STRETCH.other;
    });
    const units = weights.reduce((s, w) => s + w, 0);
    if (!units) continue;
    const each = Math.min(perUnit, slack / units);
    let shift = 0;
    page.items.forEach((it, i) => {
      shift += weights[i]! * each;
      it.y += shift;
    });
    page.end += shift;
  }
}

/* ------------------------------------------------------------------------- */
/* Public API                                                                 */
/* ------------------------------------------------------------------------- */

export interface LayoutResult {
  pages: number;
  /** How full the last page is, 0-1. */
  lastPageFill: number;
  /** Id of the block each page starts with (e.g. "experience:E2", "experience:E1:b4", "p3"). */
  pageStarts: string[];
  /** Density level the document was laid out at (0 = as designed). */
  level: number;
}

export interface PdfResult extends LayoutResult {
  buffer: Buffer;
}

function blocksFor(c: Ctx, doc: AnyDocument): Block[] {
  return doc.kind === 'resume' ? resumeBlocks(c, doc) : letterBlocks(c, doc);
}

function summarize(c: Ctx, pages: Page[], level: number): LayoutResult {
  const last = pages[pages.length - 1]!;
  return {
    pages: pages.length,
    lastPageFill: Math.min(1, Math.max(0, (last.end - c.top) / (c.bottom - c.top))),
    pageStarts: pages.map((p) => p.items.find((i) => i.block.role !== 'label')?.block.id ?? ''),
    level,
  };
}

/** Lay a document out without producing a file (fast; used to choose density and to fit content). */
export function layoutDocument(doc: AnyDocument, spec: TemplateSpec, paper: PaperSize, level = 0): LayoutResult {
  const c = setup(atDensity(spec, level), paper);
  return summarize(c, paginate(c, blocksFor(c, doc)), level);
}

/** On the last page of a document at its page budget, leave this much room so the Word version (which reflows on its own) stays within it too. */
export const PAGE_HEADROOM = 0.985;

/**
 * Pick the lightest density that makes the document behave:
 *  - at or over the page budget → the lightest level within budget, preferring
 *    one with a little room to spare on the last page;
 *  - a short last page → the first level that pulls it back.
 * Content is never removed here; this is safe for documents the person edited.
 */
export function chooseLayout(doc: AnyDocument, spec: TemplateSpec, paper: PaperSize, opts: { maxPages?: number | null; maxLevel?: number } = {}): LayoutResult {
  const maxLevel = Math.min(MAX_DENSITY_LEVEL, opts.maxLevel ?? MAX_DENSITY_LEVEL);
  const layouts: LayoutResult[] = [];
  const at = (level: number): LayoutResult => (layouts[level] ??= layoutDocument(doc, spec, paper, level));
  const base = at(0);
  const budget = opts.maxPages ?? null;
  if (budget !== null && (base.pages > budget || (base.pages === budget && base.lastPageFill > PAGE_HEADROOM))) {
    let within: LayoutResult | null = base.pages <= budget ? base : null;
    for (let level = 1; level <= maxLevel; level++) {
      const l = at(level);
      if (l.pages < budget || (l.pages === budget && l.lastPageFill <= PAGE_HEADROOM)) return l;
      if (!within && l.pages <= budget) within = l;
    }
    if (within) return within;
    return layouts.reduce((best, l) => (l.pages < best.pages ? l : best), base);
  }
  if (base.pages > 1 && base.lastPageFill < SHORT_LAST_PAGE) {
    for (let level = 1; level <= maxLevel; level++) {
      const tighter = at(level);
      if (tighter.pages < base.pages) return tighter;
    }
  }
  return base;
}

function paint(c: Ctx, pages: Page[], runningName: string): void {
  const root = c.pdf.struct('Document');
  c.pdf.addStructure(root);
  let list: StructElement | null = null;
  const closeList = (): void => {
    list?.end();
    list = null;
  };
  const artifact = (type: 'Pagination' | 'Layout', draw: () => void): void => {
    c.pdf.markContent('Artifact', { type });
    draw();
    c.pdf.endMarkedContent();
  };

  pages.forEach((page, index) => {
    if (index > 0) {
      c.pdf.addPage();
      // A quiet running head on continuation pages, inside the top margin. It repeats the name, so it is not content.
      const size = c.spec.size.contact;
      const y = Math.max(14, c.top * 0.45 - size / 2);
      const label = `Page ${index + 1} of ${pages.length}`;
      artifact('Pagination', () => {
        c.pdf.font(F.R).fontSize(size).fillColor(c.spec.color.muted);
        c.pdf.text(runningName, c.x, y, { ...NO_LIGATURES, lineBreak: false });
        c.pdf.text(label, c.x + c.width - widthOf(c, F.R, size, label), y, { ...NO_LIGATURES, lineBreak: false });
      });
    }
    for (const placed of page.items) {
      const { block } = placed;
      const rows = block.rows.slice(placed.from, placed.to);
      let y = placed.y;
      const at = rows.map((r) => {
        const top = y;
        y += r.h;
        return top;
      });
      const draw = (from: number, to: number) => (): void => {
        for (let i = from; i < to; i++) rows[i]!.paint(at[i]!);
      };
      // "… (continued)" repeats a heading for the eye; the role itself was already read.
      if (block.role === 'label') {
        artifact('Pagination', draw(0, rows.length));
        continue;
      }
      rows.forEach((r, i) => r.decor && artifact('Layout', () => r.decor!(at[i]!)));
      if (block.listItem) {
        if (!list) {
          list = c.pdf.struct('L');
          root.add(list);
        }
        const item = c.pdf.struct('LI');
        list.add(item);
        item.add(c.pdf.struct('LBody', {}, [draw(0, rows.length)]));
        item.end();
        continue;
      }
      closeList();
      for (let i = 0; i < rows.length; ) {
        const tag = rows[i]!.tag ?? 'P';
        const el = rows[i]!.el ?? block.id;
        let j = i + 1;
        while (j < rows.length && (rows[j]!.tag ?? 'P') === tag && (rows[j]!.el ?? block.id) === el) j++;
        if (tag === 'Artifact') artifact('Layout', draw(i, j));
        else root.add(c.pdf.struct(tag, {}, [draw(i, j)]));
        i = j;
      }
    }
  });
  closeList();
  root.end();
}

/**
 * Render a document to PDF. Pagination is decided before anything is drawn:
 * bullets and headings are never split, headings stay with what follows, and
 * the density is chosen to respect the page budget and avoid a near-empty last page.
 */
export async function renderPdf(
  doc: AnyDocument,
  spec: TemplateSpec,
  paper: PaperSize,
  opts: { maxPages?: number | null; level?: number } = {},
): Promise<PdfResult> {
  const level = opts.level ?? chooseLayout(doc, spec, paper, { maxPages: opts.maxPages ?? null }).level;
  const name = displayName(doc.header.name);
  const title = doc.kind === 'resume' ? `${name} Resume` : `${name} Cover Letter`;
  const c = setup(atDensity(spec, level), paper, { title, author: name });
  const pages = paginate(c, blocksFor(c, doc));
  const layout = summarize(c, pages, level);
  justify(c, pages);
  const chunks: Buffer[] = [];
  return new Promise((resolve, reject) => {
    c.pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
    c.pdf.on('error', reject);
    c.pdf.on('end', () => resolve({ ...layout, buffer: Buffer.concat(chunks) }));
    try {
      paint(c, pages, name);
      c.pdf.end();
    } catch (err) {
      reject(err);
    }
  });
}

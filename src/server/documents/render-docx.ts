import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Header,
  HeadingLevel,
  LevelFormat,
  LineRuleType,
  Packer,
  PageNumber,
  Paragraph,
  Tab,
  TabStopType,
  TextRun,
  type ParagraphChild,
} from 'docx';
import type { AnyDocument, CoverLetterDocument, DocEntry, DocSection, ResumeDocument } from '../../shared/documents.ts';
import { FONT_LINE_RATIO } from '../../shared/templates.ts';
import { contactLink, displayContact, displayName } from './format.ts';
import { chooseLayout, textWidth } from './render-pdf.ts';
import { atDensity, PAPER, type PaperSize, type TemplateSpec } from './templates.ts';

const tw = (pt: number): number => Math.round(pt * 20); // points -> twips
const hp = (pt: number): number => Math.round(pt * 2); // points -> half-points
const hex = (c: string): string => c.replace('#', '').toUpperCase();

interface Ctx {
  spec: TemplateSpec;
  contentWidth: number; // twips
}

/** The PDF's line pitch for a size, so both files share one vertical rhythm. Word may grow it, never shrink it. */
function pitch(c: Ctx, size: number, gap = c.spec.space.lineGap): { line: number; lineRule: typeof LineRuleType.AT_LEAST } {
  return { line: tw(FONT_LINE_RATIO[c.spec.family] * size + gap), lineRule: LineRuleType.AT_LEAST };
}

function headerParagraphs(c: Ctx, name: string, headline: string | null, contact: string[]): Paragraph[] {
  const { spec } = c;
  const align = spec.headerAlign === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT;
  const out: Paragraph[] = [
    new Paragraph({
      heading: HeadingLevel.TITLE,
      alignment: align,
      keepNext: true,
      spacing: { after: tw(spec.space.afterName), ...pitch(c, spec.size.name, 0) },
      children: [
        new TextRun({
          text: spec.nameStyle.uppercase ? name.toUpperCase() : name,
          bold: true,
          size: hp(spec.size.name),
          color: hex(spec.color.accent),
          font: spec.docxFont,
          characterSpacing: tw(spec.nameStyle.tracking),
        }),
      ],
    }),
  ];
  if (headline) {
    // Same easing as the PDF: a slightly smaller size before the headline wraps.
    const width = c.contentWidth / 20 - 0.5;
    const size = [1, 0.96, 0.92, 0.88].map((s) => Math.round(spec.size.headline * s * 100) / 100).find((s) => textWidth(spec, s, headline) <= width) ?? spec.size.headline;
    out.push(
      new Paragraph({
        alignment: align,
        keepNext: true,
        spacing: { after: tw(2), ...pitch(c, size, 0) },
        children: [new TextRun({ text: headline, size: hp(size), color: hex(spec.color.text), font: spec.docxFont })],
      }),
    );
  }
  if (contact.length) {
    const children: ParagraphChild[] = [];
    contact.forEach((item, i) => {
      if (i > 0) children.push(new TextRun({ text: '   ·   ', size: hp(spec.size.contact), color: hex(spec.color.muted), font: spec.docxFont }));
      const link = contactLink(item);
      const run = new TextRun({ text: displayContact(item), size: hp(spec.size.contact), color: hex(spec.color.muted), font: spec.docxFont });
      children.push(link ? new ExternalHyperlink({ link, children: [run] }) : run);
    });
    out.push(new Paragraph({ alignment: align, spacing: { after: tw(spec.space.afterHeader), ...pitch(c, spec.size.contact, 1.5) }, children }));
  }
  return out;
}

function sectionTitle(c: Ctx, title: string): Paragraph {
  const { spec } = c;
  return new Paragraph({
    heading: HeadingLevel.HEADING_1,
    keepNext: true,
    keepLines: true,
    spacing: { before: tw(spec.space.sectionBefore), after: tw(spec.space.afterSectionTitle) },
    border: spec.sectionTitle.rule ? { bottom: { style: BorderStyle.SINGLE, size: 4, color: hex(spec.color.rule), space: 2 } } : undefined,
    children: [
      new TextRun({
        text: title,
        allCaps: spec.sectionTitle.uppercase,
        bold: true,
        size: hp(spec.size.section),
        color: hex(spec.sectionTitle.accent ? spec.color.accent : spec.color.text),
        font: spec.docxFont,
        characterSpacing: tw(spec.sectionTitle.tracking),
      }),
    ],
  });
}

function bodyRun(c: Ctx, text: string, extra: Partial<{ bold: boolean; italics: boolean; color: string; size: number }> = {}): TextRun {
  return new TextRun({
    text,
    bold: extra.bold,
    italics: extra.italics,
    size: hp(extra.size ?? c.spec.size.body),
    color: hex(extra.color ?? c.spec.color.text),
    font: c.spec.docxFont,
  });
}

/** A bullet is never split across pages; `keepNext` ties it to the one after. */
function bullet(c: Ctx, text: string, keepNext: boolean): Paragraph {
  return new Paragraph({
    numbering: { reference: 'resume-bullets', level: 0 },
    keepNext,
    keepLines: true,
    spacing: { after: tw(c.spec.space.bullet), ...pitch(c, c.spec.size.body) },
    children: [bodyRun(c, text)],
  });
}

/** Same chaining as the PDF: a short list stays whole; a longer one keeps its first two and last two together. */
function bulletList(c: Ctx, items: string[]): Paragraph[] {
  const n = items.length;
  return items.map((b, i) => bullet(c, b, i < n - 1 && (n <= 3 || i === 0 || i === n - 2)));
}

function entry(c: Ctx, e: DocEntry): Paragraph[] {
  const { spec } = c;
  const width = c.contentWidth / 20;
  const sub = [e.subheading, e.location].filter(Boolean).join('  ·  ');
  const datesW = e.dates ? textWidth(spec, spec.size.meta, e.dates) : 0;
  // Same rule as the PDF: a heading too long to share its line hands the dates to the employer line.
  const datesOnSub =
    Boolean(e.dates && sub) && textWidth(spec, spec.size.entry, e.heading, 'semibold') > width - datesW - 14 && textWidth(spec, spec.size.meta, sub) + 14 + datesW <= width;
  const datesRun = (): TextRun => new TextRun({ children: [new Tab(), e.dates!], size: hp(spec.size.meta), color: hex(spec.color.muted), font: spec.docxFont, italics: false });
  const tabStops = [{ type: TabStopType.RIGHT, position: c.contentWidth }];
  const hasBullets = e.bullets.length > 0;
  const out: Paragraph[] = [
    new Paragraph({
      keepNext: Boolean(sub) || hasBullets,
      keepLines: true,
      spacing: { before: tw(spec.space.entryBefore), after: sub ? 0 : tw(spec.space.afterEntryHead), ...pitch(c, spec.size.entry) },
      tabStops,
      children: [bodyRun(c, e.heading, { bold: true, size: spec.size.entry }), ...(e.dates && !datesOnSub ? [datesRun()] : [])],
    }),
  ];
  if (sub) {
    out.push(
      new Paragraph({
        keepNext: hasBullets,
        keepLines: true,
        spacing: { after: tw(spec.space.afterEntryHead), ...pitch(c, spec.size.meta) },
        tabStops,
        // Same as the PDF: the employer upright in the body colour, the place quieter.
        children: [
          ...(e.subheading ? [bodyRun(c, e.subheading, { size: spec.size.meta })] : []),
          ...(e.location ? [bodyRun(c, e.subheading ? `  ·  ${e.location}` : e.location, { color: spec.color.muted, size: spec.size.meta })] : []),
          ...(datesOnSub ? [datesRun()] : []),
        ],
      }),
    );
  }
  out.push(...bulletList(c, e.bullets));
  return out;
}

function section(c: Ctx, s: DocSection): Paragraph[] {
  const out: Paragraph[] = [sectionTitle(c, s.title)];
  switch (s.type) {
    case 'paragraph':
      out.push(new Paragraph({ keepLines: true, spacing: { after: tw(2), ...pitch(c, c.spec.size.body) }, children: [bodyRun(c, s.text)] }));
      break;
    case 'groups': {
      const groups = s.groups.filter((g) => g.items.length);
      groups.forEach((g, i) =>
        out.push(
          new Paragraph({
            keepNext: i < groups.length - 1,
            keepLines: true,
            spacing: { after: tw(1.5), ...pitch(c, c.spec.size.body) },
            children: [bodyRun(c, `${g.label}: `, { bold: true }), bodyRun(c, g.items.join(', '))],
          }),
        ),
      );
      break;
    }
    case 'list':
      out.push(...bulletList(c, s.items));
      break;
    case 'entries':
      for (const e of s.entries) out.push(...entry(c, e));
      break;
  }
  return out;
}

function resumeChildren(c: Ctx, doc: ResumeDocument): Paragraph[] {
  return [...headerParagraphs(c, displayName(doc.header.name), doc.header.headline, doc.header.contact), ...doc.sections.flatMap((s) => section(c, s))];
}

function coverChildren(c: Ctx, doc: CoverLetterDocument): Paragraph[] {
  const { spec } = c;
  const size = spec.size.body + 0.5;
  const para = (text: string, after: number, keep: Partial<{ keepNext: boolean; keepLines: boolean }> = {}): Paragraph =>
    new Paragraph({ widowControl: true, ...keep, spacing: { after: tw(after), ...pitch(c, size, spec.space.lineGap + 1) }, children: [bodyRun(c, text, { size })] });
  const last = doc.paragraphs.length - 1;
  return [
    ...headerParagraphs(c, displayName(doc.header.name), null, doc.header.contact),
    para(doc.date, spec.space.paragraph + 2),
    ...doc.recipient.map((r, i) => para(r, i === doc.recipient.length - 1 ? spec.space.paragraph + 2 : 0)),
    para(doc.salutation, spec.space.paragraph, { keepNext: true }),
    ...doc.paragraphs.map((p, i) => para(p, spec.space.paragraph, { keepNext: i === last })),
    para(doc.closing, spec.space.paragraph * 2.4, { keepNext: true }),
    para(displayName(doc.signature), 0),
  ];
}

/** The same quiet running head as the PDF, on continuation pages only. */
function runningHead(c: Ctx, name: string): Header {
  const { spec } = c;
  const run = (text: string): TextRun => new TextRun({ text, size: hp(spec.size.contact), color: hex(spec.color.muted), font: spec.docxFont });
  return new Header({
    children: [
      new Paragraph({
        tabStops: [{ type: TabStopType.RIGHT, position: c.contentWidth }],
        children: [
          run(name),
          new TextRun({ children: [new Tab(), 'Page ', PageNumber.CURRENT, ' of ', PageNumber.TOTAL_PAGES], size: hp(spec.size.contact), color: hex(spec.color.muted), font: spec.docxFont }),
        ],
      }),
    ],
  });
}

/**
 * Render a Word file at the same density the PDF chose (pass `level`, or a
 * page budget to choose it the same way), so both files carry the same layout.
 */
export async function renderDocx(
  doc: AnyDocument,
  template: TemplateSpec,
  paper: PaperSize,
  opts: { level?: number; maxPages?: number | null } = {},
): Promise<Buffer> {
  const level = opts.level ?? chooseLayout(doc, template, paper, { maxPages: opts.maxPages ?? null }).level;
  const spec = atDensity(template, level);
  const size = PAPER[paper];
  const name = displayName(doc.header.name);
  const c: Ctx = { spec, contentWidth: size.docx.width - tw(spec.margin.left) - tw(spec.margin.right) };
  const children = doc.kind === 'resume' ? resumeChildren(c, doc) : coverChildren(c, doc);
  const document = new Document({
    creator: name,
    lastModifiedBy: name,
    title: doc.kind === 'resume' ? `${name} Resume` : `${name} Cover Letter`,
    description: '',
    styles: {
      default: {
        document: {
          run: { font: spec.docxFont, size: hp(spec.size.body), color: hex(spec.color.text) },
          paragraph: { spacing: { after: 0, line: 252 } },
        },
        title: { run: { font: spec.docxFont, size: hp(spec.size.name), bold: true, color: hex(spec.color.accent) } },
        heading1: {
          run: { font: spec.docxFont, size: hp(spec.size.section), bold: true, color: hex(spec.color.accent) },
          paragraph: { spacing: { before: tw(spec.space.sectionBefore), after: tw(spec.space.afterSectionTitle) } },
        },
      },
    },
    numbering: {
      config: [
        {
          reference: 'resume-bullets',
          levels: [
            {
              level: 0,
              format: LevelFormat.BULLET,
              text: spec.bullet.glyph,
              alignment: AlignmentType.LEFT,
              style: { paragraph: { indent: { left: tw(spec.bullet.indent + spec.bullet.textIndent), hanging: tw(spec.bullet.textIndent) } } },
            },
          ],
        },
      ],
    },
    sections: [
      {
        properties: {
          titlePage: true,
          page: {
            size: { width: size.docx.width, height: size.docx.height },
            margin: {
              top: tw(spec.margin.top),
              bottom: tw(spec.margin.bottom),
              left: tw(spec.margin.left),
              right: tw(spec.margin.right),
              header: tw(Math.max(14, spec.margin.top * 0.45 - spec.size.contact / 2)),
            },
          },
        },
        headers: { default: runningHead(c, name), first: new Header({ children: [] }) },
        children,
      },
    ],
  });
  return Packer.toBuffer(document);
}

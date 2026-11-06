import type { TemplateId } from './documents.ts';

/**
 * Document templates as pure data, shared by the in-app preview and the
 * PDF/DOCX renderers. Change a template here and every surface follows.
 * All sizes are in points.
 */
export interface TemplateTokens {
  id: TemplateId;
  name: string;
  description: string;
  family: 'serif' | 'sans';
  /** Word documents reference installed fonts by name. */
  docxFont: string;
  headerAlign: 'left' | 'center';
  size: { name: number; headline: number; contact: number; section: number; entry: number; body: number; meta: number };
  color: { text: string; muted: string; accent: string; rule: string };
  space: {
    afterName: number;
    afterHeader: number;
    sectionBefore: number;
    afterSectionTitle: number;
    entryBefore: number;
    afterEntryHead: number;
    bullet: number;
    lineGap: number;
    paragraph: number;
  };
  sectionTitle: { uppercase: boolean; tracking: number; rule: boolean; accent: boolean };
  nameStyle: { uppercase: boolean; tracking: number; weight: 'semibold' | 'bold' };
  bullet: { glyph: string; indent: number; textIndent: number };
  margin: { top: number; bottom: number; left: number; right: number };
}

export const TEMPLATE_TOKENS: Record<TemplateId, TemplateTokens> = {
  savile: {
    id: 'savile',
    name: 'Savile',
    description: 'Classic serif, centred header, quiet rules. Reads well in any industry.',
    family: 'serif',
    docxFont: 'Georgia',
    headerAlign: 'center',
    size: { name: 21, headline: 10.5, contact: 9, section: 9.5, entry: 10.5, body: 10, meta: 9.5 },
    color: { text: '#1B1B1F', muted: '#55565C', accent: '#1F2F4D', rule: '#B9BCC4' },
    space: { afterName: 3, afterHeader: 10, sectionBefore: 11, afterSectionTitle: 5, entryBefore: 6, afterEntryHead: 2, bullet: 2, lineGap: 1.4, paragraph: 8 },
    // Wider tracking than about 0.9pt makes PDF parsers read headings as letters: "E D U C AT I O N".
    sectionTitle: { uppercase: true, tracking: 0.6, rule: true, accent: true },
    nameStyle: { uppercase: false, tracking: 0.3, weight: 'semibold' },
    bullet: { glyph: '•', indent: 4, textIndent: 13 },
    margin: { top: 50, bottom: 50, left: 54, right: 54 },
  },
  bespoke: {
    id: 'bespoke',
    name: 'Bespoke',
    description: 'Modern sans-serif, left-aligned, compact. Suits technical and product roles.',
    family: 'sans',
    docxFont: 'Calibri',
    headerAlign: 'left',
    size: { name: 23, headline: 11, contact: 9.5, section: 10.5, entry: 10.75, body: 10.25, meta: 9.75 },
    color: { text: '#18191C', muted: '#5A5D66', accent: '#1F4E5F', rule: '#D4D7DD' },
    space: { afterName: 2, afterHeader: 12, sectionBefore: 12, afterSectionTitle: 4, entryBefore: 6, afterEntryHead: 2, bullet: 2, lineGap: 1.2, paragraph: 8 },
    sectionTitle: { uppercase: false, tracking: 0.2, rule: false, accent: true },
    nameStyle: { uppercase: false, tracking: 0, weight: 'bold' },
    bullet: { glyph: '•', indent: 2, textIndent: 12 },
    margin: { top: 46, bottom: 46, left: 50, right: 50 },
  },
};

/**
 * Line height of each document face as the PDF renderer sets it:
 * (ascent - descent + lineGap) / unitsPerEm from the font files themselves.
 * The template's own lineGap (points) is added on top.
 */
export const FONT_LINE_RATIO: Record<TemplateTokens['family'], number> = { serif: 1.371, sans: 1.424 };

export const PAPER_POINTS = {
  letter: { width: 612, height: 792 },
  a4: { width: 595.28, height: 841.89 },
} as const;

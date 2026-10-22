import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TemplateId } from '../../shared/documents.ts';
import { PAPER_POINTS, TEMPLATE_TOKENS, type TemplateTokens } from '../../shared/templates.ts';

/**
 * Server-side template spec: the shared tokens (also used by the in-app
 * preview) plus the font files the PDF renderer embeds.
 */
export interface FontSet {
  regular: string;
  italic: string;
  semibold: string;
  bold: string;
}

export interface TemplateSpec extends TemplateTokens {
  pdfFonts: FontSet;
}

const here = dirname(fileURLToPath(import.meta.url));

function fontsDir(): string {
  // src/server/documents -> <repo>/assets/fonts
  const candidate = resolve(here, '..', '..', '..', 'assets', 'fonts');
  if (!existsSync(candidate)) throw new Error('Font assets are missing (assets/fonts).');
  return candidate;
}

const FONTS: Record<TemplateTokens['family'], FontSet> = {
  serif: {
    regular: 'SourceSerif4_400Regular.ttf',
    italic: 'SourceSerif4_400Regular_Italic.ttf',
    semibold: 'SourceSerif4_600SemiBold.ttf',
    bold: 'SourceSerif4_700Bold.ttf',
  },
  sans: {
    regular: 'SourceSans3_400Regular.ttf',
    italic: 'SourceSans3_400Regular_Italic.ttf',
    semibold: 'SourceSans3_600SemiBold.ttf',
    bold: 'SourceSans3_700Bold.ttf',
  },
};

export const TEMPLATES: Record<TemplateId, TemplateSpec> = {
  savile: { ...TEMPLATE_TOKENS.savile, pdfFonts: FONTS.serif },
  bespoke: { ...TEMPLATE_TOKENS.bespoke, pdfFonts: FONTS.sans },
};

export function getTemplate(id: TemplateId): TemplateSpec {
  return TEMPLATES[id];
}

export function fontPath(spec: TemplateSpec, weight: keyof FontSet): string {
  return join(fontsDir(), spec.pdfFonts[weight]);
}

export const PAPER = {
  letter: { ...PAPER_POINTS.letter, docx: { width: 12240, height: 15840 } },
  a4: { ...PAPER_POINTS.a4, docx: { width: 11906, height: 16838 } },
} as const;
export type PaperSize = keyof typeof PAPER;

/**
 * Typographic tightening steps, from the template as designed (0) to the
 * densest setting that still reads as a professional document (body text no
 * smaller than 9.5pt, margins no narrower than ~0.55in). Spacing gives way
 * first, then margins, and type size last.
 */
export const DENSITY_LEVELS = [
  { space: 1, size: 1, margin: 1 },
  { space: 0.88, size: 1, margin: 1 },
  { space: 0.78, size: 1, margin: 0.9 },
  { space: 0.72, size: 0.97, margin: 0.85 },
  { space: 0.66, size: 0.95, margin: 0.8 },
] as const;
/** Tightening that keeps type within 3% of its designed size; fitting prefers it to cutting content. */
export const SOFT_DENSITY_LEVEL = 3;
export const MAX_DENSITY_LEVEL = DENSITY_LEVELS.length - 1;

export function atDensity(spec: TemplateSpec, level: number): TemplateSpec {
  const d = DENSITY_LEVELS[Math.min(MAX_DENSITY_LEVEL, Math.max(0, Math.round(level)))]!;
  if (d.space === 1 && d.size === 1 && d.margin === 1) return spec;
  const scale = <T extends Record<string, number>>(o: T, s: number): T =>
    Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * s * 100) / 100])) as T;
  return { ...spec, size: scale(spec.size, d.size), space: scale(spec.space, d.space), margin: scale(spec.margin, d.margin) };
}

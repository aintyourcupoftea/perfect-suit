import type { ResumeDocument } from '../../shared/documents.ts';
import { chooseLayout, textWidth } from '../documents/render-pdf.ts';
import { MAX_DENSITY_LEVEL, PAPER, SOFT_DENSITY_LEVEL, type PaperSize, type TemplateSpec } from '../documents/templates.ts';
import { applyEdits, type Draft } from './assemble.ts';

export type ResumeLength = 'auto' | 'one' | 'two';

/**
 * How many pages the resume may use. The convention recruiters expect: one
 * page early in a career, two at most later on.
 */
export function pageBudget(totalYears: number | null, roles: number, setting: ResumeLength): 1 | 2 {
  if (setting === 'one') return 1;
  if (setting === 'two') return 2;
  if (totalYears === null) return roles <= 3 ? 1 : 2;
  return totalYears < 8 ? 1 : 2;
}

export interface FitOutcome {
  budget: number;
  /** Pages per template after fitting (each at the density it will be rendered with). */
  pages: Record<string, number>;
  fits: boolean;
  removed: Array<{ location: string; text: string }>;
  headline: { from: string; to: string } | null;
  notes: string[];
}

interface Candidate {
  location: string;
  text: string;
  value: number;
  addresses: string[];
}

const HEADLINE_SEPARATORS = [' | ', ' — ', ' – ', ' · '];

/** Shorten a headline that will not sit on one line, dropping whole trailing segments ("A | B | C" → "A | B"). */
function fitHeadline(doc: ResumeDocument, templates: TemplateSpec[], paper: PaperSize): string | null {
  const headline = doc.header.headline;
  if (!headline) return null;
  const fitsAll = (text: string): boolean =>
    templates.every((t) => textWidth(t, t.size.headline * 0.88, text) <= PAPER[paper].width - t.margin.left - t.margin.right - 0.5);
  if (fitsAll(headline)) return null;
  const sep = HEADLINE_SEPARATORS.find((s) => headline.includes(s));
  if (!sep) return null;
  const parts = headline.split(sep);
  while (parts.length > 1) {
    parts.pop();
    const candidate = parts.join(sep).replace(/[,;:\s]+$/, '');
    if (fitsAll(candidate)) return candidate;
  }
  return null;
}

/**
 * Fit a freshly generated resume to its page budget, in this order:
 *   1. light tightening of spacing and margins (type size untouched);
 *   2. leaving out the least important bullets — lowest relevance first, older
 *      roles before newer, later bullets before earlier — while every role
 *      keeps its floor (3 / 2 / 1) and no required, evidenced requirement
 *      loses its only supporting bullet;
 *   3. as a last resort, the denser settings that also ease type size.
 * Runs only at generation time. A document the person edited is never trimmed.
 */
export function fitResume(
  draft: Draft,
  opts: {
    templates: TemplateSpec[];
    paper: PaperSize;
    budget: number;
    /** Requirement ids that must keep at least one supporting bullet. */
    keepEvidenceFor: Set<string>;
  },
): FitOutcome {
  const { templates, paper, budget } = opts;
  const notes: string[] = [];
  const removed: FitOutcome['removed'] = [];
  let headline: FitOutcome['headline'] = null;

  const shorter = fitHeadline(draft.resume, templates, paper);
  if (shorter && draft.resume.header.headline) {
    headline = { from: draft.resume.header.headline, to: shorter };
    draft.resume.header.headline = shorter;
  }

  const within = (maxLevel: number): boolean => templates.every((t) => chooseLayout(draft.resume, t, paper, { maxPages: budget, maxLevel }).pages <= budget);

  const candidates = (): Candidate[] => {
    const coverCount = new Map<string, number>();
    for (const m of Object.values(draft.meta)) for (const r of m.addresses) coverCount.set(r, (coverCount.get(r) ?? 0) + 1);
    const out: Candidate[] = [];
    for (const [sectionId, prefix] of [['experience', 'exp'], ['projects', 'proj']] as const) {
      const sec = draft.resume.sections.find((s) => s.id === sectionId);
      if (sec?.type !== 'entries') continue;
      sec.entries.forEach((e, ei) => {
        const floor = sectionId === 'projects' ? 0 : ei === 0 ? 3 : ei === 1 ? 2 : 1;
        if (e.bullets.length <= floor) return;
        e.bullets.forEach((text, bi) => {
          const location = `resume.${prefix}.${e.id}.b${bi + 1}`;
          const m = draft.meta[location] ?? { relevance: 2, addresses: [] };
          const soleEvidence = m.addresses.some((r) => opts.keepEvidenceFor.has(r) && (coverCount.get(r) ?? 0) <= 1);
          if (soleEvidence) return;
          // Relevance decides first; among equals, projects before roles, older roles before newer, later bullets before earlier.
          out.push({ location, text, addresses: m.addresses, value: m.relevance * 1000 - (sectionId === 'projects' ? 500 : 0) - ei * 10 - bi });
        });
      });
    }
    return out.sort((a, b) => a.value - b.value);
  };

  let fits = within(SOFT_DENSITY_LEVEL);
  while (!fits) {
    const next = candidates()[0];
    if (!next) break;
    applyEdits(draft, [{ location: next.location, replacement: null }]);
    removed.push({ location: next.location, text: next.text });
    fits = within(SOFT_DENSITY_LEVEL);
  }
  if (!fits) fits = within(MAX_DENSITY_LEVEL);

  const pages: Record<string, number> = {};
  for (const t of templates) pages[t.id] = chooseLayout(draft.resume, t, paper, { maxPages: budget }).pages;
  const pageWord = budget === 1 ? 'one page' : 'two pages';
  if (headline) notes.push(`The headline was shortened to fit on one line (it read “${headline.from}”).`);
  if (removed.length) {
    notes.push(
      `To keep your resume to ${pageWord}, ${removed.length} lower-priority bullet${removed.length > 1 ? 's were' : ' was'} left out: ${removed
        .map((r) => `“${r.text}”`)
        .join(' ')} You can add ${removed.length > 1 ? 'them' : 'it'} back with Edit.`,
    );
  }
  const most = Math.max(...Object.values(pages));
  if (most > budget) {
    notes.push(`Your resume runs to ${most} pages, over the ${pageWord} that suit your experience. Consider shortening older roles in My Profile.`);
  }
  return { budget, pages, fits, removed, headline, notes };
}

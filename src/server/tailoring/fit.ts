import type { ResumeDocument } from '../../shared/documents.ts';
import { chooseLayout, textWidth } from '../documents/render-pdf.ts';
import { MAX_DENSITY_LEVEL, PAPER, SOFT_DENSITY_LEVEL, type PaperSize, type TemplateSpec } from '../documents/templates.ts';
import { applyEdits, type Draft } from './assemble.ts';

export type ResumeLength = 'auto' | 'one';

/**
 * A fresh resume keeps a second page only when it is at least half full.
 * Career guidance agrees on that minimum: a page with less on it reads as
 * unfinished, and the advice is to cut back to one full page instead.
 * (The renderer's own SHORT_LAST_PAGE, for a few lines of spill-over, is
 * lower: it only tightens spacing and never removes anything.)
 */
export const MIN_SECOND_PAGE = 0.5;

/**
 * The most pages a tailored resume may use. Within that, the content decides:
 * one full page when the material fits on one, two when it fills a second
 * page well (see `fitResume`).
 */
export function pageBudget(setting: string | null | undefined): 1 | 2 {
  return setting === 'one' ? 1 : 2;
}

export interface FitOutcome {
  /** The most pages allowed. */
  budget: number;
  /** The page count chosen for this content; the files are rendered to it. */
  target: number;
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
 * With a two-page budget the content picks the length: one page when it fits
 * on one, two when the second page is well filled. A second page that would
 * be less than half full is folded back onto one page the same way,
 * as long as the material allows it.
 * Runs only at generation time. A document the person edited is never trimmed.
 */
export function fitResume(
  draft: Draft,
  opts: {
    templates: TemplateSpec[];
    /** The template the files are rendered in; its layout decides between one and two pages. */
    primary?: TemplateSpec;
    paper: PaperSize;
    budget: number;
    /** Requirement ids that must keep at least one supporting bullet. */
    keepEvidenceFor: Set<string>;
  },
): FitOutcome {
  const { templates, paper, budget } = opts;
  const primary = opts.primary ?? templates[0]!;
  const notes: string[] = [];
  let headline: FitOutcome['headline'] = null;

  const shorter = fitHeadline(draft.resume, templates, paper);
  if (shorter && draft.resume.header.headline) {
    headline = { from: draft.resume.header.headline, to: shorter };
    draft.resume.header.headline = shorter;
  }

  const within = (d: Draft, pages: number, maxLevel: number): boolean =>
    templates.every((t) => chooseLayout(d.resume, t, paper, { maxPages: pages, maxLevel }).pages <= pages);

  const candidates = (d: Draft): Candidate[] => {
    const coverCount = new Map<string, number>();
    for (const m of Object.values(d.meta)) for (const r of m.addresses) coverCount.set(r, (coverCount.get(r) ?? 0) + 1);
    const out: Candidate[] = [];
    for (const [sectionId, prefix] of [['experience', 'exp'], ['projects', 'proj']] as const) {
      const sec = d.resume.sections.find((s) => s.id === sectionId);
      if (sec?.type !== 'entries') continue;
      sec.entries.forEach((e, ei) => {
        const floor = sectionId === 'projects' ? 0 : ei === 0 ? 3 : ei === 1 ? 2 : 1;
        if (e.bullets.length <= floor) return;
        e.bullets.forEach((text, bi) => {
          const location = `resume.${prefix}.${e.id}.b${bi + 1}`;
          const m = d.meta[location] ?? { relevance: 2, addresses: [] };
          const soleEvidence = m.addresses.some((r) => opts.keepEvidenceFor.has(r) && (coverCount.get(r) ?? 0) <= 1);
          if (soleEvidence) return;
          // Relevance decides first; among equals, projects before roles, older roles before newer, later bullets before earlier.
          out.push({ location, text, addresses: m.addresses, value: m.relevance * 1000 - (sectionId === 'projects' ? 500 : 0) - ei * 10 - bi });
        });
      });
    }
    return out.sort((a, b) => a.value - b.value);
  };

  /** Leave out the least important bullets until the resume fits `pages`; denser type only as a last resort. */
  const trim = (d: Draft, pages: number): { cut: FitOutcome['removed']; fits: boolean } => {
    const cut: FitOutcome['removed'] = [];
    let fits = within(d, pages, SOFT_DENSITY_LEVEL);
    while (!fits) {
      const next = candidates(d)[0];
      if (!next) break;
      applyEdits(d, [{ location: next.location, replacement: null }]);
      cut.push({ location: next.location, text: next.text });
      fits = within(d, pages, SOFT_DENSITY_LEVEL);
    }
    if (!fits) fits = within(d, pages, MAX_DENSITY_LEVEL);
    return { cut, fits };
  };

  const trimmed = trim(draft, budget);
  const removed = trimmed.cut;
  const fits = trimmed.fits;
  let target = budget;
  let foldedSecondPage = false;
  if (budget > 1 && fits) {
    if (within(draft, 1, SOFT_DENSITY_LEVEL)) target = 1;
    else {
      const two = chooseLayout(draft.resume, primary, paper, { maxPages: budget });
      if (two.pages < 2 || two.lastPageFill < MIN_SECOND_PAGE) {
        // A second page less than half full looks unfinished. Try one full page instead,
        // on a copy, so the draft is untouched if the material will not allow it.
        const trial = structuredClone(draft);
        const one = trim(trial, 1);
        if (one.fits) {
          Object.assign(draft, trial);
          removed.push(...one.cut);
          target = 1;
          foldedSecondPage = one.cut.length > 0;
        }
      }
    }
  }

  const pages: Record<string, number> = {};
  for (const t of templates) pages[t.id] = chooseLayout(draft.resume, t, paper, { maxPages: target }).pages;
  const pageWord = (n: number): string => (n === 1 ? 'one page' : 'two pages');
  if (headline) notes.push(`The headline was shortened to fit on one line (it read “${headline.from}”).`);
  if (removed.length) {
    const list = `${removed.length} lower-priority bullet${removed.length > 1 ? 's were' : ' was'} left out: ${removed.map((r) => `“${r.text}”`).join(' ')}`;
    const why = foldedSecondPage
      ? 'A second page would have been less than half full, so your resume was kept to one full page'
      : `To keep your resume to ${pageWord(target)}`;
    notes.push(`${why}: ${list} You can add ${removed.length > 1 ? 'them' : 'it'} back with Edit.`);
  }
  const most = Math.max(...Object.values(pages));
  if (most > budget) {
    notes.push(
      budget === 1
        ? `Your resume runs to ${most} pages, over the one page you chose in Settings. Consider shortening older roles in My Profile, or allow two pages.`
        : `Your resume runs to ${most} pages, over the two pages a recruiter expects. Consider shortening older roles in My Profile.`,
    );
  }
  return { budget, target, pages, fits, removed, headline, notes };
}

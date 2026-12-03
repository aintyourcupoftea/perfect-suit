import type { ResumeDocument } from '../../shared/documents.ts';
import { chooseLayout, textWidth } from '../documents/render-pdf.ts';
import { MAX_DENSITY_LEVEL, PAPER, SOFT_DENSITY_LEVEL, type PaperSize, type TemplateSpec } from '../documents/templates.ts';
import { measures } from '../text/match.ts';
import { applyEdits, type Draft } from './assemble.ts';

export type ResumeLength = 'auto' | 'one';

/**
 * Screeners read a file's text and care nothing for how a page looks, so
 * nothing is ever cut to make a page look neater: the fitter once dropped a
 * person's only quantified achievement to avoid a half-empty second page. The
 * renderer pulls back a few stray lines by tightening the spacing, which loses
 * nothing. A last page still this short gets a note instead of a cut.
 */
export const MIN_LAST_PAGE = 0.25;

/**
 * The most pages a tailored resume may use. Within that, the evidence decides:
 * as few pages as hold everything worth saying (see `fitResume`).
 */
export function pageBudget(setting: string | null | undefined): 1 | 3 {
  return setting === 'one' ? 1 : 3;
}

/** The lines that win a screen: a measured result, or direct evidence for a heavy requirement. */
export function isProof(text: string, relevance: number): boolean {
  return relevance >= 3 || measures(text).length > 0;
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
  relevance: number;
  proof: boolean;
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
 *      keeps its floor (3 / 2 / 1) and no evidenced requirement loses its only
 *      supporting bullet. Proof (a measured result, relevance 3) goes last;
 *   3. as a last resort, the denser settings that also ease type size.
 * With a budget above one page the evidence picks the length: the fewest pages
 * that hold everything. Nothing is cut for the shape of a page.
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
    /** True when a line is the only described proof of a requirement, whatever the writer tagged it with. */
    soleProof?: (d: Draft, location: string) => boolean;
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
          if (soleEvidence || opts.soleProof?.(d, location)) return;
          // Relevance decides first; among equals, projects before roles, older roles before newer, later bullets before earlier.
          out.push({ location, text, addresses: m.addresses, relevance: m.relevance, proof: isProof(text, m.relevance), value: m.relevance * 1000 - (sectionId === 'projects' ? 500 : 0) - ei * 10 - bi });
        });
      });
    }
    return out.sort((a, b) => a.value - b.value);
  };

  /** Leave out the least important bullets until the resume fits `pages`, proof last; denser type only as a last resort. */
  const removed: FitOutcome['removed'] = [];
  let fits = within(draft, budget, SOFT_DENSITY_LEVEL);
  while (!fits) {
    const all = candidates(draft);
    const next = all.find((c) => !c.proof) ?? all[0];
    if (!next) break;
    applyEdits(draft, [{ location: next.location, replacement: null }]);
    removed.push({ location: next.location, text: next.text });
    fits = within(draft, budget, SOFT_DENSITY_LEVEL);
  }
  if (!fits) fits = within(draft, budget, MAX_DENSITY_LEVEL);

  let target = budget;
  if (budget > 1 && fits) {
    for (let p = 1; p < budget; p++) {
      if (within(draft, p, SOFT_DENSITY_LEVEL)) {
        target = p;
        break;
      }
    }
    const layout = chooseLayout(draft.resume, primary, paper, { maxPages: target });
    if (layout.pages > 1 && layout.lastPageFill < MIN_LAST_PAGE) {
      notes.push('Your last page holds only a few lines. They are kept because each one carries evidence; add proof to fill the page, or cut one with Edit if you prefer.');
    }
  }

  const pages: Record<string, number> = {};
  for (const t of templates) pages[t.id] = chooseLayout(draft.resume, t, paper, { maxPages: target }).pages;
  const pageWord = (n: number): string => (n === 1 ? 'one page' : n === 2 ? 'two pages' : `${n} pages`);
  if (headline) notes.push(`The headline was shortened to fit on one line (it read “${headline.from}”).`);
  if (removed.length) {
    const list = `${removed.length} lower-priority bullet${removed.length > 1 ? 's were' : ' was'} left out: ${removed.map((r) => `“${r.text}”`).join(' ')}`;
    notes.push(`To keep your resume to ${pageWord(target)}: ${list} You can add ${removed.length > 1 ? 'them' : 'it'} back with Edit.`);
  }
  const most = Math.max(...Object.values(pages));
  if (most > budget) {
    notes.push(
      budget === 1
        ? `Your resume runs to ${most} pages, over the one page you chose in Settings. Consider shortening older roles in My Profile, or allow more pages.`
        : `Your resume runs to ${most} pages, over the limit of ${budget}. Consider shortening older roles in My Profile.`,
    );
  }
  return { budget, target, pages, fits, removed, headline, notes };
}

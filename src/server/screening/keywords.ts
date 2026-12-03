import type { NormalizedRequirement } from '../../shared/job.ts';
import { isPersonalGate } from '../gap/normalize.ts';
import { normalizeConceptKey } from '../text/concepts.ts';

/**
 * A keyword screen: the oldest and still common kind of applicant-tracking filter, which looks for
 * the posting's own words in the resume text and nothing else. It is where qualified people are
 * most often rejected, for writing "EKS" where the posting says "Kubernetes", or "React" where it
 * says "React.js" (vocabulary mismatch). It runs in code, at no cost, beside the AI reader.
 *
 * Only tools, platforms and credentials are screened this way. Soft skills, years and legal status
 * aren't keyword-filtered in any useful sense, so they are left to the AI reader and the form.
 */

export interface KeywordHit {
  requirementId: string;
  text: string;
  importance: NormalizedRequirement['importance'];
  /** The posting's own words for it, as written there. */
  term: string;
  found: boolean;
}

const SCREENED = new Set(['technical_skill', 'certification_education']);

/** Trim the punctuation a word picks up in a sentence, keeping what belongs to it ("C++", ".NET", "Node.js"). */
function clean(word: string): string {
  let w = word.replace(/^[("'“‘[]+/, '').replace(/[,;:!?)"'”’\]]+$/, '');
  if (w.endsWith('.') && !w.slice(0, -1).includes('.') && w.length > 2) w = w.slice(0, -1);
  return w;
}

/** The words the posting itself uses for a requirement, found in its quoted source. Null when they can't be found. */
export function postingTerm(r: Pick<NormalizedRequirement, 'conceptKey' | 'sourceQuote' | 'text'>): string | null {
  const key = singular(normalizeConceptKey(r.conceptKey));
  for (const source of [r.sourceQuote, r.text]) {
    const words = (source ?? '').split(/\s+/).filter(Boolean);
    for (let size = 1; size <= 4; size++) {
      for (let i = 0; i + size <= words.length; i++) {
        const span = words.slice(i, i + size);
        // A phrase can't start or end inside a parenthesis: "(Kubernetes" is a word, "Kubernetes (EKS" is not a phrase.
        const term = clean(span.join(' '));
        if (term.length < 1 || /[()]/.test(term)) continue;
        if (singular(normalizeConceptKey(term)) === key) return term;
      }
    }
  }
  return null;
}

/** "relational databases" and "relational database" are one key. */
const singular = (key: string): string => key.split('-').map((p) => (p.length > 3 && p.endsWith('s') && !p.endsWith('ss') ? p.slice(0, -1) : p)).join('-');

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether the exact term appears as a whole word or phrase, ignoring case unless told otherwise.
 * "Go" is not in "good", and "C" is not in "C++". With `exactCase`, "safe rollouts" is not SAFe.
 */
export function literalIn(text: string, term: string, exactCase = false): boolean {
  const body = term.trim().split(/\s+/).map(escape).join('\\s+');
  if (!body) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}+#])`, exactCase ? 'u' : 'iu').test(text);
}

export function keywordScreen(requirements: NormalizedRequirement[], resumeText: string): KeywordHit[] {
  const out: KeywordHit[] = [];
  for (const r of requirements) {
    if (!SCREENED.has(r.category) || r.importance === 'bonus' || isPersonalGate(r)) continue;
    const term = postingTerm(r);
    if (!term) continue;
    out.push({ requirementId: r.id, text: r.text, importance: r.importance, term, found: literalIn(resumeText, term) });
  }
  return out;
}

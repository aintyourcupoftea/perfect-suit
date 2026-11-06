/** Lower-case, strip accents and punctuation (keeping + # for C++/C#), collapse whitespace. */
export function normalizeForMatch(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9+#%$]+/g, ' ')
    .trim();
}

export function tokens(input: string): string[] {
  const n = normalizeForMatch(input);
  return n ? n.split(' ') : [];
}

export class SourceIndex {
  readonly normalized: string;
  private readonly bigrams: Set<string>;
  private readonly words: Set<string>;
  readonly numbers: Set<string>;

  constructor(source: string) {
    this.normalized = ` ${normalizeForMatch(source)} `;
    const t = this.normalized.trim().split(' ');
    this.words = new Set(t);
    this.bigrams = new Set();
    for (let i = 0; i < t.length - 1; i++) this.bigrams.add(`${t[i]} ${t[i + 1]}`);
    this.numbers = new Set(extractNumbers(source).map((n) => n.core));
  }

  /** Whole-phrase containment on word boundaries. */
  containsPhrase(phrase: string): boolean {
    const n = normalizeForMatch(phrase);
    return n.length > 0 && this.normalized.includes(` ${n} `);
  }

  /** Share of the text's word bigrams found in the source (order-aware, tolerant of small edits). */
  bigramCoverage(text: string): number {
    const t = tokens(text);
    if (t.length === 0) return 1;
    if (t.length === 1) return this.words.has(t[0]!) ? 1 : 0;
    let hit = 0;
    for (let i = 0; i < t.length - 1; i++) if (this.bigrams.has(`${t[i]} ${t[i + 1]}`)) hit++;
    return hit / (t.length - 1);
  }

  /** True if the text is essentially present in the source. */
  supports(text: string, threshold = 0.8): boolean {
    return this.containsPhrase(text) || this.bigramCoverage(text) >= threshold;
  }
}

export interface NumberToken {
  raw: string;
  /** Canonical numeric core used for comparison, e.g. "120m", "38%", "2.3m", "1200". */
  core: string;
}

const NUMBER_RE = /(?<![\w.])(?:[$€£]\s?)?~?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?:\s?(?:%|[kmb]\b|bn\b|million\b|billion\b|thousand\b))?|(?<![\w.])(?:[$€£]\s?)?~?\d+(?:\.\d+)?(?:\s?(?:%|[kmb]\b|bn\b|x\b|million\b|billion\b|thousand\b))?/gi;

const SUFFIX: Record<string, string> = { million: 'm', billion: 'b', bn: 'b', thousand: 'k' };

/**
 * Pull quantities out of text so generated documents can be checked for
 * numbers that do not appear in the person's own materials.
 */
export function extractNumbers(text: string): NumberToken[] {
  const out: NumberToken[] = [];
  for (const m of text.matchAll(NUMBER_RE)) {
    const raw = m[0].trim();
    let core = raw.toLowerCase().replace(/[$€£~\s]/g, '').replace(/,/g, '');
    core = core.replace(/(million|billion|thousand|bn)$/, (s) => SUFFIX[s] ?? s);
    if (!/\d/.test(core)) continue;
    out.push({ raw, core });
  }
  return out;
}

const VERSION_NUMBER = /(?<!^)\b[A-Z][A-Za-z+#.-]*\s+\d+(?:\.\d+)?(?!\d|%|\+|,\d|\s?[kKmMbBxX]\b)/g;

/**
 * The quantities in a text that measure something: not a version ("RHEL 9",
 * "PostgreSQL 17"), and not a calendar year ("since 2024").
 */
export function measures(text: string): NumberToken[] {
  return extractNumbers(text.replace(VERSION_NUMBER, ' ')).filter((n) => !/^(?:19|20)\d{2}$/.test(n.core));
}

/** Citation ids are for the machine; the person reads plain prose. */
export function stripRefs(text: string): string {
  return text
    .replace(/\s*\((?:\s*(?:see\s+)?[EPDCAU]\d+(?:\.\d+)?\s*[,;/&]?\s*(?:and\s+)?)+\)/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

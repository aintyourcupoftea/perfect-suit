import { normalizeForMatch } from './match.ts';

/**
 * Canonical concept keys. The AI proposes keys, but deduplication and
 * matching use this deterministic normalisation so "K8s", "kubernetes" and
 * "Kubernetes (k8s)" count once.
 */
const ALIASES: Record<string, string> = {
  js: 'javascript',
  ecmascript: 'javascript',
  ts: 'typescript',
  k8s: 'kubernetes',
  kube: 'kubernetes',
  golang: 'go',
  'go-lang': 'go',
  postgres: 'postgresql',
  psql: 'postgresql',
  'postgre-sql': 'postgresql',
  node: 'nodejs',
  'node-js': 'nodejs',
  reactjs: 'react',
  'react-js': 'react',
  vuejs: 'vue',
  'vue-js': 'vue',
  'amazon-web-services': 'aws',
  'amazon-aws': 'aws',
  gcp: 'google-cloud',
  'google-cloud-platform': 'google-cloud',
  'microsoft-azure': 'azure',
  'ms-azure': 'azure',
  'ci': 'ci-cd',
  cicd: 'ci-cd',
  'continuous-integration': 'ci-cd',
  'ml': 'machine-learning',
  'ai-ml': 'machine-learning',
  'nlp': 'natural-language-processing',
  'tf': 'terraform',
  'iac': 'infrastructure-as-code',
  'rest': 'rest-apis',
  'rest-api': 'rest-apis',
  'restful-apis': 'rest-apis',
  'restful-api': 'rest-apis',
  'gql': 'graphql',
  'py': 'python',
  'python3': 'python',
  'csharp': 'c#',
  'c-sharp': 'c#',
  'cpp': 'c++',
  'dotnet': '.net',
  'net': '.net',
  'mongo': 'mongodb',
  'sql-server': 'mssql',
  'ms-sql': 'mssql',
  'excel': 'microsoft-excel',
  'ms-excel': 'microsoft-excel',
  'pm': 'project-management',
};

export function normalizeConceptKey(input: string): string {
  let key = input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9+#.]+/g, '-')
    .replace(/\.(?=[a-z])/g, (m, offset: number) => (offset === 0 ? m : '-'))
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (key.startsWith('.') && key !== '.net') key = key.slice(1);
  return ALIASES[key] ?? key;
}

/** Keys are considered the same concept if equal after normalisation. */
export function sameConcept(a: string, b: string): boolean {
  return normalizeConceptKey(a) === normalizeConceptKey(b);
}

/** What a body of text mentions: every 1-3 word phrase as a concept key, and every word. */
export interface TermIndex {
  phrases: Set<string>;
  words: Set<string>;
}

export function termIndex(texts: string[]): TermIndex {
  const phrases = new Set<string>();
  const words = new Set<string>();
  for (const text of texts) {
    const w = normalizeForMatch(text).split(' ').filter(Boolean);
    for (const word of w) words.add(word);
    for (let n = 1; n <= 3; n++) {
      for (let i = 0; i + n <= w.length; i++) phrases.add(normalizeConceptKey(w.slice(i, i + n).join(' ')));
    }
  }
  return { phrases, words };
}

/** Words that say what kind of thing a concept is, not which one ("kubernetes-administration" is about Kubernetes). */
const GENERIC_PARTS = new Set(
  'and or of in on the a an to for with using experience experienced knowledge skill skills tool tools tooling system systems development developer engineering engineer management manager design practices principles concepts fundamentals framework frameworks platform platforms technology technologies environment environments solution solutions service services programming language languages proficiency proficient strong working hands modern best advanced basic understanding familiarity expertise ability abilities related relevant equivalent professional production plus'.split(
    ' ',
  ),
);

/** The distinctive words of a concept key, e.g. "aws-lambda" → ["aws", "lambda"]. */
export function conceptParts(key: string): string[] {
  return normalizeConceptKey(key)
    .split('-')
    .filter((p) => p.length >= 2 && !GENERIC_PARTS.has(p));
}

/**
 * True if the texts mention the concept: the whole key as a phrase (aliases
 * included, so "K8s" counts for "kubernetes"), or any of its distinctive words.
 * Deliberately lenient: it is used to catch claims about things a profile
 * never mentions at all, never to second-guess evidence that is there.
 */
export function mentions(index: TermIndex, key: string): boolean {
  const k = normalizeConceptKey(key);
  if (index.phrases.has(k)) return true;
  for (const part of conceptParts(k)) {
    if (index.phrases.has(normalizeConceptKey(part))) return true;
    // Allow inflections: "testing" ↔ "tests", "containerised" ↔ "containerization".
    const stem = part.length <= 4 ? part : part.slice(0, Math.max(4, part.length - 3));
    for (const w of index.words) if (w.startsWith(stem)) return true;
  }
  return false;
}

import type { Importance, JobDetails, NormalizedRequirement } from '../../shared/job.ts';
import type { Confirmation, ProfileFacts } from '../../shared/profile.ts';
import { SOFT_CATEGORIES } from '../../shared/screening.ts';
import { hasEmDash } from '../documents/dashes.ts';
import { isPersonalGate } from '../gap/normalize.ts';
import { renderText } from '../documents/format.ts';
import { citableTexts, definedRefs } from '../profile/verify.ts';
import { sha256 } from '../storage/files.ts';
import { mentions, normalizeConceptKey, termIndex } from '../text/concepts.ts';
import { isEverydayWord, isShortForm, kindsOf, partnerOf } from '../text/implies.ts';
import { keywordScreen, literalIn, type KeywordHit } from '../screening/keywords.ts';
import { extractNumbers, measures, normalizeForMatch, SourceIndex } from '../text/match.ts';
import { applyEdits, listDraft, type Draft, type Edit, type ListingItem } from './assemble.ts';

export interface CheckContext {
  facts: ProfileFacts;
  confirmations: Confirmation[];
  sourceText: string;
  jobText: string;
  job: JobDetails;
  requirements: NormalizedRequirement[];
  /** Durations computed from dates (total career, each role), in years. */
  computedYears: number[];
  /** Requirements the fit analysis found evidence for, with that evidence. */
  evidenced?: EvidencedRequirement[];
}

export interface EvidencedRequirement {
  id: string;
  text: string;
  conceptKey: string;
  importance: Importance;
  /** Share of the role's total weight, 0-100. */
  share: number;
  /** Profile ids that evidence it. */
  refs: string[];
}

export type ProblemKind =
  | 'unsupported_number'
  | 'bad_ref'
  | 'unsupported_skill'
  | 'placeholder'
  | 'metadata'
  | 'cliche'
  | 'stuffing'
  | 'length'
  | 'consistency'
  | 'weak_opener'
  | 'first_person'
  | 'duplicate'
  | 'missing_keyword'
  | 'listed_only'
  | 'self_undermining'
  | 'em_dash'
  | 'ai_tell'
  | 'repeated_opener'
  | 'title_missing'
  | 'no_call_to_action'
  | 'i_heavy';

export interface Problem {
  location: string;
  kind: ProblemKind;
  severity: 'must_fix' | 'should_fix';
  message: string;
}

const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
  eleven: '11', twelve: '12', thirteen: '13', fourteen: '14', fifteen: '15', sixteen: '16', seventeen: '17',
  eighteen: '18', nineteen: '19', twenty: '20', thirty: '30', forty: '40', fifty: '50', sixty: '60',
  seventy: '70', eighty: '80', ninety: '90', hundred: '100', dozen: '12',
};

/** Every quantity the person's own materials contain (resume text, profile facts, confirmations). */
export function supportedNumbers(ctx: CheckContext, includeJob: boolean): Set<string> {
  const texts = [ctx.sourceText, ...citableTexts(ctx.facts, ctx.confirmations).values(), ctx.facts.summary ?? ''];
  for (const e of ctx.facts.experience) texts.push(e.start?.text ?? '', e.end?.text ?? '');
  for (const d of ctx.facts.education) texts.push(d.start?.text ?? '', d.end?.text ?? '');
  for (const c of ctx.facts.certifications) texts.push(c.date?.text ?? '');
  if (includeJob) texts.push(ctx.jobText);
  const set = new Set<string>();
  for (const t of texts) {
    for (const n of extractNumbers(t)) {
      set.add(n.core);
      set.add(n.core.replace(/%$/, ''));
    }
    for (const w of normalizeForMatch(t).split(' ')) if (NUMBER_WORDS[w]) set.add(NUMBER_WORDS[w]!);
  }
  // Durations computed from the person's own dates may be restated ("8+ years",
  // "1.5 years", "1.8 years"), but only rounded down — never up.
  for (const y of ctx.computedYears) {
    if (y < 1) continue;
    set.add(String(Math.floor(y)));
    set.add(String(Math.floor(y * 2) / 2));
    set.add(String(Math.floor(y * 10) / 10));
  }
  return set;
}

const PLACEHOLDER = /\[[^\]]{0,60}\]|\{\{|\}\}|<[^>]{1,40}>|\b(?:TBD|TODO|XXX+|lorem ipsum|insert (?:name|company|role)|your name|company name|hiring manager name)\b/i;
const METADATA = /\b[EPDCAU]\d+\.\d+\b|\[(?:[EPDCAUR]\d+(?:\.\d+)?)(?:\s*,\s*[EPDCAUR]\d+(?:\.\d+)?)*\]|\bsourceRefs?\b|\brequirement R\d+\b|\bas an (?:AI|assistant)\b|\blanguage model\b|\bstructured output\b|\bcitation ids?\b/i;
const CLICHES = [
  'results-driven', 'results driven', 'passionate about', 'dynamic professional', 'synergy', 'go-getter', 'team player',
  'think outside the box', 'proven track record', 'detail-oriented', 'self-starter', 'hard-working', 'hardworking',
  'i am writing to express my interest', 'i am excited to apply', 'i am thrilled', 'perfect fit', 'fast-paced environment',
  'world-class', 'best-in-class', 'cutting-edge', 'rockstar', 'ninja', 'wear many hats',
];
const STOPWORDS = new Set(
  'with that this from have were your their they them into over across more most also such than then using used team teams work worked working build built design designed services service systems system data team'.split(' '),
);

/**
 * Words and turns of phrase that recruiters have learned to read as
 * machine-written filler. Each says less than a plain, specific word would.
 */
const AI_FILLER = [
  'delve', 'delved', 'delving', 'tapestry', 'testament to', 'realm', 'synergy', 'synergies', 'seamless', 'seamlessly', 'pivotal',
  'transformative', 'ever-evolving', 'ever-changing', "in today's", 'in today’s', 'landscape', 'meticulous', 'meticulously', 'unwavering',
  'adept at', 'honed', 'foster', 'fostered', 'fostering', 'elevate', 'elevated', 'elevating', 'showcase', 'showcased', 'showcasing',
  'navigate the', 'navigating the', 'embark', 'invaluable', 'paramount', 'holistic', 'game-changer', 'game changer', 'unique blend',
  'leverage', 'leveraged', 'leveraging', 'utilize', 'utilized', 'utilizing', 'utilise', 'utilised', 'drive innovation', 'driving innovation',
  'operational excellence', 'not only', 'i am confident that', 'look no further', 'resonate', 'resonates', 'align perfectly', 'aligns perfectly',
];
/** Strong verbs that turn into a tell when they keep coming back. Flagged from the second use. */
const OVERUSED = ['spearheaded', 'spearheading', 'orchestrated', 'streamlined', 'championed', 'robust', 'empowered', 'revolutionized', 'facilitated', 'optimized'];
const LEVEL_WORDS = new Set('senior sr junior jr intermediate intmd mid level entry lead principal staff associate assoc head chief'.split(' '));
const TITLE_ABBREVIATIONS: Record<string, string> = { mgr: 'manager', engr: 'engineer', eng: 'engineer', dev: 'developer', admin: 'administrator', mktg: 'marketing', exec: 'executive', dir: 'director', spec: 'specialist', coord: 'coordinator', rep: 'representative' };
const CALL_TO_ACTION = /\b(?:discuss|conversation|talk|speak|interview|meet|meeting|call|chat|hear from you|walk you through|show you|share more)\b/i;

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = (w: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])${escape(w)}(?![\\p{L}\\p{N}])`, 'iu');

/**
 * The words of a posting's job title that a resume can honestly echo:
 * "DevOps Intmd Analyst (C11) - CitiFTP" → ["devops", "analyst"]. Team
 * suffixes, codes and seniority are left out, because the person may not hold
 * that level.
 */
export function titleCoreWords(title: string | null | undefined): string[] {
  if (!title) return [];
  const main = title.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ').split(/\s[-–—|·/]\s|,|:/)[0] ?? '';
  return normalizeForMatch(main)
    .split(' ')
    .map((w) => TITLE_ABBREVIATIONS[w] ?? w)
    .filter((w) => w.length > 1 && !LEVEL_WORDS.has(w) && !/^(?:[ivx]{1,4}|[lc]\d{1,2}|\d+|of|and|the|for|to|in|at|with|remote|hybrid)$/.test(w));
}

/** True when every core word of the title appears in the text (a plural counts). */
export function namesTitle(text: string, core: string[]): boolean {
  if (!core.length) return true;
  const words = new Set(normalizeForMatch(text).split(' ').flatMap((w) => [w, w.replace(/s$/, '')]));
  return core.every((w) => words.has(w) || words.has(w.replace(/s$/, '')));
}

/** Openers that describe duties instead of what was done. */
const WEAK_OPENER = /^(?:responsible for|was responsible|worked on|working on|helped(?: to)?|assisted(?: with| in)?|involved in|participated in|tasked with|duties included|in charge of|handled|did|various)\b/i;
const FIRST_PERSON = /\b(?:I|me|my|myself)\b/;
/** A letter that argues against its own candidate ("I have not worked with…"). */
const SELF_UNDERMINING = /\b(?:I\s+(?:have\s+not|haven[’']t|do\s+not\s+have|don[’']t\s+have|lack|have\s+(?:no|little|limited)|am\s+not\s+(?:yet\s+)?(?:familiar|experienced))|no\s+(?:direct\s+|hands-on\s+)?experience\s+(?:with|in)|(?:below|short\s+of|less\s+than)\s+the\s+[\d–-]+\s*(?:\+\s*)?years?)/i;

function bigrams(text: string): Set<string> {
  const w = normalizeForMatch(text).split(' ').filter((x) => x.length > 2);
  const out = new Set<string>();
  for (let i = 0; i < w.length - 1; i++) out.add(`${w[i]} ${w[i + 1]}`);
  return out;
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / Math.min(a.size, b.size);
}

function wordCount(text: string): number {
  return (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.+#%-]*/gu) ?? []).length;
}

/** Every word of the skill appears on one line of the person's materials ("SLO alerting" ⊂ "SLO-based alerting"). */
function wordsOnOneLine(item: string, lines: string[][]): boolean {
  const words = normalizeForMatch(item).split(' ').filter((w) => w.length > 1);
  return words.length > 0 && lines.some((line) => words.every((w) => line.includes(w)));
}

/** "CI/CD" for "Continuous Integration/Continuous Delivery", "AWS" for "Amazon Web Services". */
export function isAcronymOf(acronym: string, full: string): boolean {
  const letters = acronym.replace(/[^\p{L}]/gu, '').toUpperCase();
  if (letters.length < 2 || letters.length > 8 || /\s/.test(acronym.trim())) return false;
  const initials = full
    .split(/[\s/&-]+/)
    .filter((w) => w && !/^(?:of|and|the|for|to|in|on)$/i.test(w))
    .map((w) => w[0]!.toUpperCase())
    .join('');
  return initials === letters;
}

/** A skill is supported if the record shows it, or shows a specific kind of it (Amazon EKS is Kubernetes). One step only. */
function skillSupported(item: string, ctx: CheckContext, index: SourceIndex, lines: string[][]): boolean {
  if (directSkill(item, ctx, index, lines) || kindsOf(item).some((kind) => kindShown(kind, ctx, true))) return true;
  // "UAT" and "User Acceptance Testing" are one skill written two ways.
  const partner = partnerOf(item);
  return partner !== null && directSkill(partner, ctx, index, lines);
}

/**
 * Whether the person's own record names this tool, as a tool: in their skills, or written as the
 * tool's name is written ("Flux", "SAFe", "Chef"), whole-word; a phrase in any case. Ordinary words never count, so
 * "kept in flux", "safe rollouts" and "harnessed the data" prove nothing. A miss ("Github Actions")
 * is the safe direction. Saved answers count only when `answers` is set.
 */
function kindShown(kind: string, ctx: CheckContext, answers: boolean): boolean {
  const key = normalizeConceptKey(kind);
  if (ctx.facts.skills.some((s) => s.conceptKey === key || normalizeConceptKey(s.name) === key)) return true;
  // Case matters for a single word ("Flux" the tool, "flux" the word); a phrase is unambiguous either way.
  const exactCase = !/\s/.test(kind.trim());
  if (!isEverydayWord(kind) && [ctx.sourceText, ...citableTexts(ctx.facts).values()].some((t) => literalIn(t, kind, exactCase))) return true;
  return answers && ctx.confirmations.some((c) => c.status !== 'denied' && (c.conceptKey === key || normalizeConceptKey(c.label) === key));
}

/** The same test the skills check uses, for one term, built fresh. */
export function skillAllowed(item: string, ctx: CheckContext): boolean {
  const index = new SourceIndex([ctx.sourceText, ...citableTexts(ctx.facts, ctx.confirmations).values()].join('\n'));
  return skillSupported(item, ctx, index, sourceLines(ctx));
}

function directSkill(item: string, ctx: CheckContext, index: SourceIndex, lines: string[][]): boolean {
  // "Site Reliability Engineering (SRE)" names one skill twice: either form being supported is enough.
  const paired = /^(.+?)\s*\(([^()]+)\)$/.exec(item.trim());
  if (paired && (isAcronymOf(paired[2]!, paired[1]!) || isAcronymOf(paired[1]!, paired[2]!))) {
    return directSkill(paired[1]!, ctx, index, lines) || directSkill(paired[2]!, ctx, index, lines);
  }
  const key = normalizeConceptKey(item);
  if (ctx.facts.skills.some((s) => s.conceptKey === key || normalizeConceptKey(s.name) === key)) return true;
  if (ctx.confirmations.some((c) => c.status !== 'denied' && (c.conceptKey === key || normalizeConceptKey(c.label) === key))) return true;
  if (index.containsPhrase(item) || index.containsPhrase(item.replace(/\s*\(.*\)\s*/, ''))) return true;
  // "AWS (ECS, Lambda)" style items: every listed part must be supported.
  const inner = /\((.*)\)/.exec(item)?.[1];
  if (inner && directSkill(item.replace(/\s*\(.*\)\s*/, ''), ctx, index, lines)) {
    return inner.split(',').every((p) => index.containsPhrase(p.trim()) || wordsOnOneLine(p, lines));
  }
  return !inner && wordsOnOneLine(item, lines);
}

function sourceLines(ctx: CheckContext): string[][] {
  const texts = [...ctx.sourceText.split('\n'), ...citableTexts(ctx.facts, ctx.confirmations).values(), ...ctx.facts.skills.map((s) => s.name)];
  return texts.map((t) => normalizeForMatch(t).split(' '));
}

export function findProblems(draft: Draft, ctx: CheckContext): Problem[] {
  const problems: Problem[] = [];
  const refs = definedRefs(ctx.facts, ctx.confirmations);
  const resumeNumbers = supportedNumbers(ctx, false);
  const letterNumbers = supportedNumbers(ctx, true);
  const index = new SourceIndex([ctx.sourceText, ...citableTexts(ctx.facts, ctx.confirmations).values()].join('\n'));
  const lines = sourceLines(ctx);
  // The employer's own vocabulary is fair to echo, in any form ("leverage" in the posting allows "leveraged").
  const inPosting = (w: string): boolean => {
    const stem = /\s/.test(w) ? w : w.replace(/(?:ing|ed|d|s)$/, '');
    return stem.length >= 4 ? new RegExp(`(?<![\\p{L}\\p{N}])${escape(stem)}`, 'iu').test(ctx.jobText) : wordRe(w).test(ctx.jobText);
  };
  const filler = AI_FILLER.filter((w) => !inPosting(w));

  for (const item of listDraft(draft)) {
    const isCover = item.location.startsWith('cover.');
    // Numbers must come from the person's own records (letters may also quote the posting).
    if (!item.location.startsWith('resume.skills')) {
      const allowed = isCover ? letterNumbers : resumeNumbers;
      for (const n of extractNumbers(item.text)) {
        if (!allowed.has(n.core) && !allowed.has(n.core.replace(/%$/, ''))) {
          problems.push({ location: item.location, kind: 'unsupported_number', severity: 'must_fix', message: `“${n.raw}” does not appear in your profile.` });
        }
      }
    }
    const bad = item.refs.filter((r) => !refs.has(r));
    if (bad.length && bad.length === item.refs.length && item.refs.length > 0) {
      problems.push({ location: item.location, kind: 'bad_ref', severity: 'must_fix', message: 'Cites evidence that does not exist in your profile.' });
    }
    if (PLACEHOLDER.test(item.text)) problems.push({ location: item.location, kind: 'placeholder', severity: 'must_fix', message: 'Contains placeholder or template text.' });
    if (METADATA.test(item.text)) problems.push({ location: item.location, kind: 'metadata', severity: 'must_fix', message: 'Contains internal notes or reference ids.' });
    const lower = item.text.toLowerCase();
    for (const c of CLICHES) if (lower.includes(c)) problems.push({ location: item.location, kind: 'cliche', severity: 'should_fix', message: `Generic phrase “${c}”.` });
    if (isCover && SELF_UNDERMINING.test(item.text)) {
      problems.push({ location: item.location, kind: 'self_undermining', severity: 'should_fix', message: 'Volunteers a gap to the employer; lead with adjacent strengths instead.' });
    }
    if (isCover && /\bthe candidate\b/i.test(item.text)) problems.push({ location: item.location, kind: 'metadata', severity: 'must_fix', message: 'Refers to “the candidate” instead of speaking in first person.' });
    if (item.location.includes('.b') && (wordCount(item.text) > 45 || item.text.length > 230)) {
      problems.push({ location: item.location, kind: 'length', severity: 'should_fix', message: 'Bullet runs past two lines; tighten it to one or two.' });
    }
    if (item.location.includes('.b') && WEAK_OPENER.test(item.text.trim())) {
      problems.push({ location: item.location, kind: 'weak_opener', severity: 'should_fix', message: `Starts with “${item.text.trim().split(/\s+/).slice(0, 2).join(' ')}”; lead with what was done.` });
    }
    if (!isCover && item.location !== 'resume.headline' && FIRST_PERSON.test(item.text)) {
      problems.push({ location: item.location, kind: 'first_person', severity: 'should_fix', message: 'Uses “I”/“my”; resumes read better without pronouns.' });
    }
    if (hasEmDash(item.text)) problems.push({ location: item.location, kind: 'em_dash', severity: 'should_fix', message: 'Uses an em dash.' });
    for (const w of filler) {
      if (wordRe(w).test(item.text)) problems.push({ location: item.location, kind: 'ai_tell', severity: 'should_fix', message: `“${w}” reads as machine-written filler.` });
    }
  }

  // Strong verbs become a tell when they repeat.
  const writing = listDraft(draft).filter((i) => !i.location.startsWith('resume.skills') && i.location !== 'cover.salutation');
  for (const w of OVERUSED.filter((v) => !inPosting(v))) {
    const hits = writing.filter((i) => wordRe(w).test(i.text));
    for (const hit of hits.slice(1)) problems.push({ location: hit.location, kind: 'ai_tell', severity: 'should_fix', message: `“${w}” is used ${hits.length} times.` });
  }

  // Bullets that all open the same way read as a template.
  const openers = new Map<string, string[]>();
  for (const i of writing.filter((x) => /^resume\.(exp|proj)\./.test(x.location))) {
    const verb = normalizeForMatch(i.text.trim().split(/\s+/)[0] ?? '');
    if (verb.length < 3) continue;
    openers.set(verb, [...(openers.get(verb) ?? []), i.location]);
  }
  for (const [verb, locs] of openers) {
    const role = (loc: string): string => loc.split('.').slice(0, 3).join('.');
    locs.forEach((loc, n) => {
      const sameRole = locs.slice(0, n).some((l) => role(l) === role(loc));
      if (sameRole || n >= 2) problems.push({ location: loc, kind: 'repeated_opener', severity: 'should_fix', message: `Another bullet also opens with “${verb}”.` });
    });
  }

  // The posting's own title is the term screeners search for first.
  const core = titleCoreWords(ctx.job.title);
  const top = [draft.resume.header.headline ?? '', listDraft(draft).find((i) => i.location === 'resume.summary')?.text ?? ''].join(' ');
  if (core.length && !namesTitle(top, core)) {
    problems.push({
      location: 'resume.summary',
      kind: 'title_missing',
      severity: 'should_fix',
      message: `The posting’s title is “${ctx.job.title}”, but the headline and summary never say “${core.join(' ')}”.`,
    });
  }
  const opening = draft.cover.paragraphs[0] ?? '';
  if (core.length && opening && !namesTitle(opening, core)) {
    problems.push({ location: 'cover.p1', kind: 'title_missing', severity: 'should_fix', message: `The first paragraph never names the role (“${core.join(' ')}”).` });
  }
  const closing = draft.cover.paragraphs[draft.cover.paragraphs.length - 1] ?? '';
  if (closing && !CALL_TO_ACTION.test(closing)) {
    problems.push({
      location: `cover.p${draft.cover.paragraphs.length}`,
      kind: 'no_call_to_action',
      severity: 'should_fix',
      message: 'The last paragraph ends without asking for the conversation.',
    });
  }
  const sentences = draft.cover.paragraphs.flatMap((p) => splitSentences(p).map((s) => s.trim()));
  const iFirst = sentences.filter((s) => /^I(?:\s|’|')/.test(s)).length;
  if (sentences.length >= 6 && iFirst / sentences.length > 0.5) {
    problems.push({ location: 'cover', kind: 'i_heavy', severity: 'should_fix', message: `${iFirst} of ${sentences.length} sentences start with “I”; lead more of them with the employer’s needs or the result.` });
  }

  // The same achievement told twice wastes space a recruiter notices.
  const bulletItems = listDraft(draft).filter((i) => /^resume\.(exp|proj)\./.test(i.location));
  const grams = bulletItems.map((i) => bigrams(i.text));
  for (let a = 0; a < bulletItems.length; a++) {
    for (let b = a + 1; b < bulletItems.length; b++) {
      if (overlap(grams[a]!, grams[b]!) >= 0.6) {
        problems.push({ location: bulletItems[b]!.location, kind: 'duplicate', severity: 'should_fix', message: 'Repeats another bullet; merge them or say something new.' });
      }
    }
  }

  const skills = draft.resume.sections.find((s) => s.id === 'skills');
  if (skills?.type === 'groups') {
    skills.groups.forEach((g, gi) => {
      for (const item of g.items) {
        if (!skillSupported(item, ctx, index, lines)) {
          problems.push({ location: `resume.skills.${gi + 1}`, kind: 'unsupported_skill', severity: 'must_fix', message: `“${item}” is not in your profile or confirmations.` });
        }
      }
    });
  }

  // Keyword stuffing: any requirement term or content word repeated heavily.
  const resumeText = listDraft(draft).filter((i) => i.location.startsWith('resume.')).map((i) => i.text).join(' \n ');
  const norm = ` ${normalizeForMatch(resumeText)} `;
  const seen = new Set<string>();
  for (const r of ctx.requirements) {
    const term = normalizeForMatch(r.conceptKey.replace(/-/g, ' '));
    if (term.length < 2 || seen.has(term)) continue;
    seen.add(term);
    const count = norm.split(` ${term} `).length - 1;
    if (count > 8) problems.push({ location: 'resume', kind: 'stuffing', severity: 'should_fix', message: `“${term}” appears ${count} times.` });
  }
  const freq = new Map<string, number>();
  for (const w of norm.trim().split(' ')) if (w.length >= 5 && !STOPWORDS.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  for (const [w, n] of freq) if (n > 9 && !seen.has(w)) problems.push({ location: 'resume', kind: 'stuffing', severity: 'should_fix', message: `“${w}” appears ${n} times.` });

  const letterWords = draft.cover.paragraphs.reduce((s, p) => s + wordCount(p), 0);
  if (letterWords < 180 || letterWords > 450) {
    problems.push({ location: 'cover', kind: 'length', severity: 'should_fix', message: `Cover letter is ${letterWords} words (aim for roughly 250–380).` });
  }
  const resumeWords = wordCount(resumeText);
  if (resumeWords > 1650) problems.push({ location: 'resume', kind: 'length', severity: 'should_fix', message: `Resume is ${resumeWords} words and may run past three pages.` });

  for (const m of missingKeywords(draft, ctx)) {
    problems.push({ location: 'resume', kind: 'missing_keyword', severity: 'should_fix', message: `Your profile has evidence for “${m.text}”, but the resume never names it.` });
  }
  for (const m of listedOnlyRequirements(draft, ctx)) {
    problems.push({ location: 'resume', kind: 'listed_only', severity: 'should_fix', message: `“${m.text}” is required, but the resume only lists it in Skills. Screeners look for it in described work.` });
  }

  const letter = new SourceIndex(draft.cover.paragraphs.join(' '));
  const companyWords = (ctx.job.company ?? '')
    .split(/\s+/)
    .map((w) => normalizeForMatch(w))
    .filter((w) => w.length >= 3 && !/^(inc|llc|ltd|plc|gmbh|corp|corporation|company|co|group|the)$/.test(w));
  // "Citi" is named by "Citi's" and "CitiFTP" too: match company words as the start of the letter's words.
  const letterTokens = normalizeForMatch(draft.cover.paragraphs.join(' ')).split(' ');
  if (ctx.job.company && !letter.containsPhrase(ctx.job.company) && !companyWords.some((w) => letterTokens.some((lw) => lw.startsWith(w)))) {
    problems.push({ location: 'cover', kind: 'consistency', severity: 'should_fix', message: `The letter never names ${ctx.job.company}.` });
  }
  return problems;
}

/**
 * Requirements the person's profile supports whose terms never appear in the
 * resume. Applicant tracking systems match on the posting's words, so a strength
 * left unnamed is a strength a screener may not see.
 */
export function missingKeywords(draft: Draft, ctx: CheckContext): EvidencedRequirement[] {
  if (!ctx.evidenced?.length) return [];
  // The whole resume as a screener reads it, education and certifications included.
  const index = termIndex([renderText(draft.resume)]);
  return ctx.evidenced.filter((r) => r.importance !== 'bonus' && !mentions(index, r.conceptKey));
}

/**
 * Required items the person meets that the resume names only in Skills. Screeners
 * judge each requirement against the text and point at where they found the proof;
 * a term in a list is a claim, and the same term in a described role is evidence.
 */
export function listedOnlyRequirements(draft: Draft, ctx: CheckContext): EvidencedRequirement[] {
  if (!ctx.evidenced?.length) return [];
  const resume = draft.resume;
  const all = termIndex([renderText(resume)]);
  const shown = termIndex([renderText({ ...resume, header: { ...resume.header, headline: null }, sections: resume.sections.filter((s) => s.id !== 'skills') })]);
  return ctx.evidenced.filter((r) => r.importance === 'required' && mentions(all, r.conceptKey) && !mentions(shown, r.conceptKey));
}

/** The key an answer about one role is saved under, so the writer can make room for it in that role. */
export function roleProofKey(title: string, employer: string | null): string {
  return `proof-role-${sha256([title, employer].filter(Boolean).join(', ')).slice(0, 10)}`;
}

export interface UnusedNumber {
  ref: string;
  text: string;
  numbers: string[];
}

/**
 * Measured results in the person's own record that never reached the page. They
 * are the strongest lines a resume can carry, and nothing about them is a guess.
 */
export function unusedNumbers(draft: Draft, ctx: CheckContext): UnusedNumber[] {
  const printed = new SourceIndex(renderText(draft.resume)).numbers;
  const sources = [
    ...ctx.facts.experience.flatMap((e) => e.highlights.map((h) => ({ ref: h.id, text: h.text }))),
    ...ctx.facts.projects.flatMap((p) => p.contributions.map((c) => ({ ref: c.id, text: c.text }))),
    ...ctx.confirmations.filter((c) => c.status !== 'denied' && c.details).map((c) => ({ ref: c.id, text: c.details! })),
  ];
  const out: UnusedNumber[] = [];
  for (const { ref, text } of sources) {
    const left = measures(text).filter((n) => !printed.has(n.core));
    if (left.length) out.push({ ref, text, numbers: left.map((n) => n.raw) });
  }
  return out;
}

/** Required, evidenced requirements whose evidence the resume neither cites nor names. */
export function unaddressedRequirements(draft: Draft, ctx: CheckContext): EvidencedRequirement[] {
  if (!ctx.evidenced?.length) return [];
  const cited = new Set(Object.entries(draft.provenance).filter(([k]) => k.startsWith('resume.')).flatMap(([, refs]) => refs));
  const parent = (ref: string): string => ref.split('.')[0]!;
  const citedRoles = new Set([...cited].map(parent));
  const missing = new Set(missingKeywords(draft, ctx).map((m) => m.id));
  return ctx.evidenced.filter(
    (r) => r.importance === 'required' && missing.has(r.id) && !r.refs.some((ref) => cited.has(ref) || (ref.includes('.') ? false : citedRoles.has(ref))),
  );
}

export interface FixRecord {
  location: string;
  kind: string;
  problem: string;
  action: 'rewritten' | 'removed';
}

const ABBREVIATION = /(?:^|[\s.(])(?:\p{L}|e\.g|i\.e|etc|vs|approx|incl|dept|no|dr|mr|mrs|ms|mx|prof|inc|ltd|co|corp|jr|sr|st|u\.s|u\.k)$/iu;

/**
 * Split a paragraph into sentences that rejoin to exactly the original text.
 * A boundary is end punctuation followed by space and a capital or digit —
 * never a decimal ("1.5 years"), an initial ("B.E. Computer") or a common
 * abbreviation ("e.g. Kafka").
 */
export function splitSentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of text.matchAll(/[.!?]+["'”’)\]]*(?=\s+["'“‘(\[]?[\p{Lu}\d])/gu)) {
    const end = m.index + m[0].length;
    if (m[0].startsWith('.') && ABBREVIATION.test(text.slice(start, m.index))) continue;
    out.push(text.slice(start, end));
    start = end;
  }
  out.push(text.slice(start));
  return out.filter((s) => s.length > 0);
}

const WORK_LINE = /^resume\.(exp|proj)\.[A-Z]\d+\.b\d+$/;

/**
 * Requirements the person has that this one line is the only described-work proof of, and
 * that replacing it with `next` (null: removing it) would take off the page. Screeners judge
 * each must-have against the file and look for it in described work, so losing that line
 * costs a requirement however much better the new wording reads.
 */
export function soleProofsLost(draft: Draft, ctx: CheckContext, location: string, next: string | null): EvidencedRequirement[] {
  return lostFrom(workLines(draft), ctx, location, next);
}

function workLines(draft: Draft): Map<string, string> {
  return new Map(listDraft(draft).filter((i) => WORK_LINE.test(i.location)).map((i) => [i.location, i.text]));
}

function lostFrom(lines: Map<string, string>, ctx: CheckContext, location: string, next: string | null): EvidencedRequirement[] {
  const current = lines.get(location);
  if (current === undefined || !ctx.evidenced?.length) return [];
  const before = termIndex([current]);
  const after = termIndex([next ?? '']);
  const elsewhere = termIndex([...lines].filter(([loc]) => loc !== location).map(([, text]) => text));
  return ctx.evidenced.filter((r) => r.importance !== 'bonus' && names(before, r.conceptKey) && !names(after, r.conceptKey) && !names(elsewhere, r.conceptKey));
}

/** Whether a text names a concept. A key of a few letters ("go", "c", "r") must be a whole word: "good" is not Go. */
function names(index: ReturnType<typeof termIndex>, key: string): boolean {
  const k = normalizeConceptKey(key);
  return k.replace(/-/g, '').length <= 3 ? index.phrases.has(k) : mentions(index, k);
}

/**
 * The person's own words for a line that has to go: the cited highlight or contribution that
 * still proves what the line alone proved, when it passes every must-fix check by itself and
 * isn't already on the page. Null when there is none.
 */
function ownWordsFor(draft: Draft, ctx: CheckContext, item: ListingItem, lost: EvidencedRequirement[]): string | null {
  if (!lost.length) return null;
  const texts = citableTexts(ctx.facts, ctx.confirmations);
  const onPage = listDraft(draft).filter((i) => WORK_LINE.test(i.location) && i.location !== item.location).map((i) => bigrams(i.text));
  const candidates = item.refs
    // Only a highlight or contribution is a bullet's worth of the person's words; a role line or an answer is not.
    .filter((r) => /^[EP]\d+\.\d+$/.test(r))
    .map((r) => texts.get(r))
    .filter((t): t is string => !!t && t.trim().length >= 12)
    .map((t) => ({ text: t.trim(), covers: lost.filter((r) => names(termIndex([t]), r.conceptKey)).length }))
    .filter((c) => c.covers > 0 && !onPage.some((g) => overlap(g, bigrams(c.text)) >= 0.6))
    .sort((a, b) => b.covers - a.covers);
  for (const c of candidates) {
    const trial = structuredClone(draft);
    applyEdits(trial, [{ location: item.location, replacement: c.text }]);
    if (!findProblems(trial, ctx).some((p) => p.severity === 'must_fix' && p.location === item.location)) return c.text;
  }
  return null;
}

function stripSentences(text: string, predicate: (sentence: string) => boolean): string {
  return splitSentences(text)
    .filter((s) => !predicate(s))
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Deterministic last line of defence: anything that still fails a must-fix
 * check after the audit is removed (never "repaired" by guessing).
 */
export function enforce(draft: Draft, ctx: CheckContext): FixRecord[] {
  const fixes: FixRecord[] = [];
  const problems = findProblems(draft, ctx).filter((p) => p.severity === 'must_fix');
  if (!problems.length) return fixes;
  const index = new SourceIndex([ctx.sourceText, ...citableTexts(ctx.facts, ctx.confirmations).values()].join('\n'));
  const lines = sourceLines(ctx);
  const edits: Edit[] = [];
  const byLocation = new Map<string, Problem[]>();
  for (const p of problems) byLocation.set(p.location, [...(byLocation.get(p.location) ?? []), p]);
  const items = new Map(listDraft(draft).map((i) => [i.location, i]));
  // Lines as they will read after this pass, so two removals can't each count on the other for proof.
  const pending = workLines(draft);

  for (const [location, list] of byLocation) {
    const item = items.get(location);
    if (location.startsWith('resume.skills.')) {
      const g = draft.resume.sections.find((s) => s.id === 'skills');
      const group = g?.type === 'groups' ? g.groups[Number(location.split('.')[2]) - 1] : undefined;
      if (group) {
        const kept = group.items.filter((s) => skillSupported(s, ctx, index, lines));
        for (const removed of group.items.filter((s) => !kept.includes(s))) {
          fixes.push({ location, kind: 'unsupported_skill', problem: `“${removed}” is not in your profile`, action: 'removed' });
        }
        edits.push({ location, replacement: kept.length ? `${group.label}: ${kept.join(', ')}` : null });
      }
      continue;
    }
    if (!item) continue;
    const isParagraph = location === 'resume.summary' || /^cover\.p\d+$/.test(location);
    if (isParagraph) {
      const allowed = supportedNumbers(ctx, location.startsWith('cover.'));
      const stripped = stripSentences(item.text, (s) =>
        PLACEHOLDER.test(s) || METADATA.test(s) || /\bthe candidate\b/i.test(s) || extractNumbers(s).some((n) => !allowed.has(n.core) && !allowed.has(n.core.replace(/%$/, ''))),
      );
      const replacement = stripped.length >= 40 ? stripped : null;
      edits.push({ location, replacement });
      for (const p of list) fixes.push({ location, kind: p.kind, problem: p.message, action: replacement ? 'rewritten' : 'removed' });
    } else {
      // A line that was the only proof of a requirement goes back to the person's own words, not off the page.
      const own = list.some((p) => p.kind === 'bad_ref') ? null : ownWordsFor(draft, ctx, item, lostFrom(pending, ctx, location, null));
      if (pending.has(location)) pending.set(location, own ?? '');
      edits.push({ location, replacement: own });
      for (const p of list) fixes.push({ location, kind: p.kind, problem: p.message, action: own ? 'rewritten' : 'removed' });
    }
  }
  applyEdits(draft, edits);
  return fixes;
}

/**
 * Enforce until nothing must-fix is left. Removing a line can renumber the ones after it and
 * a stripped paragraph can still fall short, so one pass is not always the end of it. Stops
 * when a pass changes nothing; what is still wrong then is returned rather than thrown here.
 */
export function enforceUntilClean(draft: Draft, ctx: CheckContext, maxRounds = 4): { fixes: FixRecord[]; stuck: Problem[] } {
  const fixes: FixRecord[] = [];
  for (let round = 0; round < maxRounds; round++) {
    const before = JSON.stringify([draft.resume, draft.cover]);
    const done = enforce(draft, ctx);
    fixes.push(...done);
    if (!done.length || JSON.stringify([draft.resume, draft.cover]) === before) break;
  }
  return { fixes, stuck: findProblems(draft, ctx).filter((p) => p.severity === 'must_fix') };
}

/** Audit findings about truth always apply; the rest are about wording. */
const TRUTH_KINDS = new Set(['unsupported_claim', 'embellishment', 'company_claim', 'inconsistency', 'placeholder']);
const isTruth = (f: { kind: string; severity: string }): boolean => TRUTH_KINDS.has(f.kind) || (f.kind === 'other' && f.severity === 'must_fix');

/**
 * Keep the fact-checker's wording edits from taking a requirement's only proof off the page.
 * A finding about truth always applies: an unsupported line is never kept for the sake of a
 * keyword. When it deletes the only proof of something the person really has, the line becomes
 * the person's own cited words instead, if those pass every check. Edits are judged in turn
 * against the lines as the earlier ones leave them.
 */
export function guardAuditEdits<T extends { location: string; kind: string; severity: string; replacement: string | null }>(
  draft: Draft,
  ctx: CheckContext,
  findings: T[],
): { kept: T[]; refused: Array<{ finding: T; protects: string[] }>; restored: string[] } {
  const accepted = new Map<T, T>();
  const refused: Array<{ finding: T; protects: string[] }> = [];
  const restored: string[] = [];
  // The lines as they will read once the kept edits land, so two edits can't each count on the other's line.
  const lines = workLines(draft);
  const items = new Map(listDraft(draft).map((i) => [i.location, i]));
  const truthFirst = [...findings].sort((a, b) => Number(isTruth(b)) - Number(isTruth(a)));
  for (const f of truthFirst) {
    const lost = lostFrom(lines, ctx, f.location, f.replacement);
    if (lost.length && !isTruth(f)) {
      refused.push({ finding: f, protects: lost.map((r) => r.text) });
      continue;
    }
    let final = f;
    // A line struck as untrue that was the only proof of something real goes back to the person's own words.
    const item = items.get(f.location);
    if (lost.length && f.replacement === null && item) {
      const own = ownWordsFor(draft, ctx, item, lost);
      if (own) {
        final = { ...f, replacement: own };
        restored.push(f.location);
      }
    }
    accepted.set(f, final);
    if (lines.has(f.location)) lines.set(f.location, final.replacement ?? '');
  }
  return { kept: findings.flatMap((f) => (accepted.has(f) ? [accepted.get(f)!] : [])), refused, restored };
}

/* ------------------------------------------------------------------------- */
/* The posting's own words, where the person's record supports them.          */
/* ------------------------------------------------------------------------- */

export interface WordingGap extends KeywordHit {
  /** A work line that already shows it under another name, and that name ("Amazon EKS" for Kubernetes). */
  shownAs: { location: string; kind: string } | null;
}

/**
 * Requirements the person has (the fit analysis found evidence) whose exact posting words a keyword
 * filter would not find on the page. These are false flags waiting to happen: true, and invisible.
 */
export function wordingGaps(draft: Draft, ctx: CheckContext): WordingGap[] {
  const evidenced = new Set((ctx.evidenced ?? []).filter((r) => r.importance !== 'bonus').map((r) => r.id));
  if (!evidenced.size) return [];
  const hits = keywordScreen(ctx.requirements, renderText(draft.resume)).filter((h) => !h.found && evidenced.has(h.requirementId));
  const items = listDraft(draft).filter((i) => i.location.startsWith('resume.'));
  const work = items.filter((i) => WORK_LINE.test(i.location));
  return hits.map((h) => {
    let shownAs: WordingGap['shownAs'] = null;
    // The same thing in its other form ("user acceptance testing" for "UAT"): already claimed, just not in these words.
    const partner = partnerOf(h.term);
    const pairLine = partner ? (work.find((w) => literalIn(w.text, partner)) ?? items.find((w) => literalIn(w.text, partner))) : undefined;
    if (partner && pairLine) return { ...h, shownAs: { location: pairLine.location, kind: partner } };
    for (const kind of kindsOf(h.term)) {
      if (!kindShown(kind, ctx, false)) continue;
      const line = work.find((w) => literalIn(w.text, kind, true));
      if (line) {
        shownAs = { location: line.location, kind };
        break;
      }
    }
    return { ...h, shownAs };
  });
}

/**
 * Put the posting's own word for a skill the person has into the skills list, when the skills check
 * itself accepts it, so a keyword filter finds it. It goes in the group that holds its specific kind
 * (Kubernetes beside Amazon EKS), or the first group. Runs before enforcement, so anything the check
 * would refuse is removed rather than failing the suit. Returns what was added and why.
 */
export function addPostingTerms(draft: Draft, ctx: CheckContext): Array<{ term: string; via: string | null }> {
  const skills = draft.resume.sections.find((s) => s.id === 'skills');
  if (skills?.type !== 'groups' || !skills.groups.length) return [];
  const added: Array<{ term: string; via: string | null }> = [];
  for (const gap of wordingGaps(draft, ctx)) {
    const r = ctx.requirements.find((x) => x.id === gap.requirementId);
    if (r?.category !== 'technical_skill') continue;
    // Both forms of an acronym in one item, so a filter finds either: "User Acceptance Testing (UAT)".
    const partner = partnerOf(gap.term);
    const [short, full] = partner ? (isShortForm(gap.term) ? [gap.term, partner] : [partner, gap.term]) : [gap.term, gap.term];
    const paired = partner && isAcronymOf(short, full) ? `${full} (${short})` : gap.term;
    const listedAs = partner ? skills.groups.flatMap((g) => g.items.map((item, i) => ({ g, i, item }))).find((x) => normalizeConceptKey(x.item) === normalizeConceptKey(partner)) : undefined;
    if (listedAs && paired !== gap.term) {
      listedAs.g.items[listedAs.i] = paired;
      added.push({ term: gap.term, via: partner });
      continue;
    }
    if (!skillAllowed(gap.term, ctx)) continue;
    // Nobody reads this addition in context, so a saved answer alone never supports it: the person's own record must.
    const own = kindShown(gap.term, ctx, false);
    const via = own ? null : partner !== null && kindShown(partner, ctx, false) ? partner : (kindsOf(gap.term).find((k) => kindShown(k, ctx, false)) ?? null);
    if (!own && !via) continue;
    const kinds = kindsOf(gap.term).map((k) => normalizeConceptKey(k));
    const group = skills.groups.find((g) => g.items.some((i) => kinds.includes(normalizeConceptKey(i)))) ?? skills.groups[0]!;
    if (group.items.some((i) => literalIn(i, gap.term))) continue;
    group.items.push(paired);
    added.push({ term: gap.term, via });
  }
  return added;
}

/**
 * What a skim of the page should meet: requirements the person has that a page can prove, the
 * panel's own definition. Legal status belongs on the application form, and working style can't
 * be shown by a list, so neither steers what leads the page.
 */
function skimmable(ctx: CheckContext): EvidencedRequirement[] {
  const byId = new Map(ctx.requirements.map((r) => [r.id, r]));
  return (ctx.evidenced ?? []).filter((e) => {
    const r = byId.get(e.id);
    return !r || (!isPersonalGate(r) && !SOFT_CATEGORIES.has(r.category));
  });
}

/**
 * How much of what the posting asks for a line carries: the weight share of each requirement the
 * person has that it names, a nice-to-have counting half. Used to put the heaviest lines where a
 * skim lands first. Zero for a line that names none.
 */
export function mustHaveWeight(ctx: CheckContext): (text: string) => number {
  const reqs = skimmable(ctx).filter((r) => r.importance !== 'bonus');
  return (text) => {
    const index = termIndex([text]);
    return reqs.reduce((n, r) => (names(index, r.conceptKey) ? n + r.share * (r.importance === 'required' ? 1 : 0.5) : n), 0);
  };
}

/**
 * The heaviest must-haves the person has that the headline and summary never name. A recruiter's
 * first seconds go to the top of the page; these are what that skim should meet first.
 */
export function topThirdGaps(draft: Draft, ctx: CheckContext, top = 3): EvidencedRequirement[] {
  const summary = listDraft(draft).find((i) => i.location === 'resume.summary')?.text ?? '';
  if (!summary) return [];
  const index = termIndex([draft.resume.header.headline ?? '', summary]);
  const heaviest = skimmable(ctx).filter((r) => r.importance === 'required').sort((a, b) => b.share - a.share).slice(0, top);
  return heaviest.filter((r) => !names(index, r.conceptKey));
}

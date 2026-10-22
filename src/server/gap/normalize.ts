import type { Importance, NormalizedRequirement, Requirement } from '../../shared/job.ts';
import { normalizeConceptKey } from '../text/concepts.ts';
import { baseWeight } from './weights.ts';

const IMPORTANCE_RANK: Record<Importance, number> = { required: 3, preferred: 2, bonus: 1 };

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, twenty: 20,
};

/**
 * Minimum years a requirement states ("5+ years", "3-5 years", "at least five
 * years"), so a year count the extraction missed still limits credit.
 */
export function yearsStated(text: string): number | null {
  const m = /\b(\d{1,2}(?:\.\d)?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty)\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*\d{1,2}\s*\+?\s*)?(?:years?|yrs?)\b(?!\s+old)/i.exec(text);
  if (!m) return null;
  const raw = m[1]!.toLowerCase();
  const n = NUMBER_WORDS[raw] ?? Number(raw);
  return Number.isFinite(n) && n > 0 && n <= 40 ? n : null;
}

const PERSONAL_GATE = [
  /\b(?:work(?:ing)?\s+(?:authori[sz]ation|permit|visa|rights?)|authori[sz]ed\s+to\s+work|right\s+to\s+work|eligib(?:le|ility)\s+to\s+work|legally\s+(?:able|eligible)\s+to\s+work|visa\s+sponsorship|without\s+(?:visa\s+)?sponsorship|citizenship\s+(?:is\s+)?required|proof\s+of\s+citizenship|\bmust\s+be\s+an?\s+(?:\w+\s+)?citizen\b|\b(?:u\.?s\.?|eu|uk|british|canadian|australian)\s+citizen(?:ship)?\b)/i,
  /\b(?:security|government|federal|active|secret|top\s+secret|ts\/sci|sc|dv|nv1|nv2|public\s+trust)\s+clearance\b|\bclearance\s+(?:is\s+)?(?:required|eligible|eligibility|level)\b|\bts\/sci\b|\bclearable\b/i,
  /\b(?:valid|active|current|professional|state|unrestricted|driver'?s|driving)\s+(?:licen[cs]e|licensure)\b|\blicensed\s+(?:professional|engineer|nurse|attorney|pharmacist|physician|teacher|electrician|accountant|psychologist|therapist|counsel(?:l)?or)\b|\bbar\s+admission\b|\badmitted\s+to\s+the\s+bar\b/i,
  /\b(?:background|criminal\s+record)\s+(?:check|screening)|\bdrug\s+(?:test|screen)/i,
];

/**
 * Gates about the person's legal or official status — work authorisation,
 * clearances, licences, background checks. A resume can't establish these
 * either way, so only the person's own answer settles them.
 */
export function isPersonalGate(req: Pick<Requirement, 'text' | 'sourceQuote' | 'conceptKey'>): boolean {
  const text = `${req.text} ${req.sourceQuote} ${req.conceptKey.replace(/-/g, ' ')}`;
  return PERSONAL_GATE.some((re) => re.test(text));
}

/**
 * Deterministic corrections to what the extraction produced:
 *  - a year count stated in the quote but missed is recovered;
 *  - personal-status gates (authorisation, clearance, licence) are hard prerequisites when required;
 *  - only required items can be hard prerequisites ("a clearance is a plus" is not a gate).
 */
function correct(r: Requirement): Requirement {
  // Not for alternatives ("a degree or 4 years of equivalent experience"): one route is enough there.
  const alternative = /\bor\b|\bequivalent\b/i.test(`${r.text} ${r.sourceQuote}`);
  const yearsRequired = r.yearsRequired ?? (alternative || r.category === 'certification_education' ? null : (yearsStated(r.sourceQuote) ?? yearsStated(r.text)));
  let { hardPrerequisite, category } = r;
  if (r.importance !== 'required') hardPrerequisite = false;
  else if (!hardPrerequisite && isPersonalGate(r)) {
    hardPrerequisite = true;
    category = 'mandatory_qualification';
  }
  return { ...r, yearsRequired, hardPrerequisite, category };
}

/**
 * Merge requirements that name the same underlying concept, so a skill the
 * posting repeats in three places is weighed once (with a small emphasis
 * bump) instead of three times.
 */
export function normalizeRequirements(raw: Requirement[]): NormalizedRequirement[] {
  const byKey = new Map<string, NormalizedRequirement>();
  const order: string[] = [];
  for (const original of raw) {
    const r = correct(original);
    const key = normalizeConceptKey(r.conceptKey || r.text);
    const group = r.group ? normalizeConceptKey(r.group) : null;
    const item: NormalizedRequirement = {
      ...r,
      conceptKey: key || `req-${r.id.toLowerCase()}`,
      group: group && group !== key ? group : null,
      mergedFrom: [],
      userEdited: false,
    };
    const existing = byKey.get(item.conceptKey);
    if (!existing) {
      byKey.set(item.conceptKey, item);
      order.push(item.conceptKey);
      continue;
    }
    // Keep the wording of whichever mention carries more weight.
    const keepNew = baseWeight(item.importance, item.category) > baseWeight(existing.importance, existing.category);
    const primary = keepNew ? item : existing;
    const merged: NormalizedRequirement = {
      ...primary,
      id: existing.id,
      importance: IMPORTANCE_RANK[item.importance] > IMPORTANCE_RANK[existing.importance] ? item.importance : existing.importance,
      hardPrerequisite: existing.hardPrerequisite || item.hardPrerequisite,
      yearsRequired: maxNullable(existing.yearsRequired, item.yearsRequired),
      emphasis: Math.min(3, Math.max(existing.emphasis, item.emphasis) + 1),
      group: existing.group ?? item.group,
      mergedFrom: [...existing.mergedFrom, item.id],
      userEdited: false,
    };
    byKey.set(item.conceptKey, merged);
  }
  return order.map((k) => byKey.get(k)!);
}

function maxNullable(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

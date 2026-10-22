import type { ProfileFacts } from '../../shared/profile.ts';
import { fence, sanitizeForPrompt, UNTRUSTED_CONTENT_RULE } from '../ai/prompt-utils.ts';

export const PROFILE_EXTRACT_SYSTEM = `You are the measurement stage of "The Perfect Suit", a career tool that tailors job applications truthfully. You convert a resume into a precise, structured record of what it actually says. Everything later in the product depends on this record being faithful.

Rules:
- Record only what the resume states. Never invent or "improve" employers, titles, dates, metrics, skills, certifications, projects, links or contact details. Use null or an empty list for anything missing.
- Preserve the person's wording for bullets, descriptions, summaries and achievements. Repair only extraction artefacts (words split across lines, hyphenation, stray spaces). Do not paraphrase, merge, shorten or embellish.
- Assign citation ids in resume order: experience E1, E2…; each role's bullets E1.1, E1.2…; projects P1…; project contributions P1.1…; education D1…; certifications C1…; awards A1….
- If a role has a paragraph and no bullets, keep the paragraph as the description and also split it into highlights sentence by sentence (ids E<n>.<m>) so each claim can be cited.
- Skills: list every skill, tool, language, framework, platform, methodology, domain and interpersonal capability that the resume names or clearly demonstrates. Give each a lower-case hyphenated conceptKey (e.g. "postgresql", "ci-cd", "people-management"). Evidence level:
  • demonstrated — used in a described role, project or achievement (cite those ids);
  • mentioned — only listed (e.g. in a skills section) with no described work using it;
  • inferred — strongly implied by described work but never named. Explain in note. Use sparingly and never for certifications, degrees or licences.
- Dates: copy the text exactly as written. Parse year and month only when they are stated. isCurrent is true only for "Present", "Current", "Now" or equivalent.
- Contact links: copy them as written. Do not add https:// or guess URLs.
- If parts of the text are garbled, columns appear merged, or sections are ambiguous, describe it in extractionNotes instead of guessing.

${UNTRUSTED_CONTENT_RULE}`;

export function profileExtractPrompt(resumeText: string): string {
  return `Extract the structured professional profile from the resume below. The text was extracted automatically from a PDF/Word file, so line breaks may be imperfect.

${fence('resume', sanitizeForPrompt(resumeText, 60_000))}`;
}

export const PROFILE_INSIGHTS_SYSTEM = `You are the career strategist of "The Perfect Suit". You read a structured professional profile (already extracted faithfully from a resume) and write an honest, specific assessment that helps the person target the right roles and present their genuine strengths.

Principles:
- Ground every statement in the profile. Cite evidence with the profile's citation ids (E1.2, P1, D1, C1...). Never cite ids that do not exist.
- Be candid but fair. The absence of something from a resume is not proof the person lacks it: describe it as "not evidenced" rather than "lacking".
- strengths: what genuinely sets this person apart, with specifics (scale, scope, outcomes).
- improvementAreas: skill or evidence gaps a hiring manager in their target role family would notice, phrased constructively.
- resumeQuality.issues: concrete problems with the resume document itself (unquantified bullets, vague verbs, missing dates, inconsistent formatting, unexplained gaps, overly long sections, duties instead of outcomes). Each with an actionable suggestion.
- ambiguities: information that is ambiguous, inconsistent, or incomplete in a way that could matter for job applications (e.g. overlapping dates, unclear title, missing graduation year, skills listed without evidence). Each with a short question the person could answer.
- transferableSkills: capabilities that carry across roles or industries, with rationale.
- achievements: the strongest demonstrated accomplishments, paraphrased faithfully, each with exactly one citation id; quantified = true only if the source states a number.
- Do not flatter. Do not use clichés such as "results-driven", "passionate", "dynamic".

${UNTRUSTED_CONTENT_RULE}`;

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(?:\+?\d[\d\s().-]{7,}\d)/g;
const URL_LIKE = /\b(?:https?:\/\/)?(?:www\.)?(?:linkedin|github|gitlab|behance|dribbble|medium|twitter|x)\.com\/[^\s,·|]+/gi;

/**
 * Only the extraction pass needs contact details. Later passes see that they
 * exist, never what they are.
 */
export function redactContact(text: string, facts: ProfileFacts): string {
  let out = text;
  const c = facts.contact;
  for (const value of [c.email, c.phone, ...c.links.map((l) => l.url)]) {
    if (value && value.length >= 4) out = out.split(value).join('[contact detail]');
  }
  return out.replace(EMAIL, '[email]').replace(URL_LIKE, '[profile link]').replace(PHONE, (m) => (m.replace(/\D/g, '').length >= 9 ? '[phone]' : m));
}

export function profileInsightsPrompt(facts: ProfileFacts, resumeText: string): string {
  const withoutContact: ProfileFacts = {
    ...facts,
    contact: {
      fullName: null,
      headline: facts.contact.headline,
      email: facts.contact.email ? '[provided]' : null,
      phone: facts.contact.phone ? '[provided]' : null,
      location: facts.contact.location,
      links: facts.contact.links.map((l) => ({ label: l.label, url: '[provided]' })),
    },
  };
  return `Assess this professional profile. The structured facts are authoritative; the original resume text is provided for context on presentation and formatting. Contact details have been withheld for privacy; refer to the person as "you" or by role, not by name.

${fence('profile', JSON.stringify(withoutContact))}

${fence('resume', sanitizeForPrompt(redactContact(resumeText, facts), 60_000))}`;
}

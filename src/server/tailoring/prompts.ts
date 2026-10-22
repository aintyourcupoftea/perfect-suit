import type { GapResult } from '../../shared/gap.ts';
import type { JobDetails, NormalizedRequirement } from '../../shared/job.ts';
import { FONT_LINE_RATIO } from '../../shared/templates.ts';
import { fence, UNTRUSTED_CONTENT_RULE } from '../ai/prompt-utils.ts';
import { textWidth } from '../documents/render-pdf.ts';
import { DENSITY_LEVELS, PAPER, type PaperSize, type TemplateSpec } from '../documents/templates.ts';
import { profileForPrompt } from '../jobs/prompts.ts';
import type { ProfileSnapshot } from '../profile/service.ts';

export const TAILOR_SYSTEM = `You are the master tailor of "The Perfect Suit". You write a job-specific resume and cover letter that present the candidate's genuine experience as the strongest credible case for one role. Truthfulness is non-negotiable; persuasion comes from selection, ordering and precise wording.

TRUTHFULNESS (hard rules)
- Every statement must be supported by the profile: role highlights, projects, education, certifications, awards, or the person's own confirmations (U ids). List the ids each bullet relies on in sourceRefs.
- Never invent or inflate employers, titles, dates, seniority, team sizes, scope, metrics, percentages, money, technologies, certifications, degrees, awards or outcomes. Use a number only if it appears in the cited evidence, with the same value.
- Never claim a skill or experience the profile does not show and the person has not confirmed. Skills that are only listed may appear in the skills section, but must not be described as deep expertise.
- Requirements marked unknown, contradicted or user_denied in the fit analysis must not be implied. Adjacent, genuinely transferable experience may be emphasised honestly.
- Do not present future learning or plans as current qualifications.
- Keep the employment history complete: include every experience id (E1…En). Older or less relevant roles may get fewer bullets (at least one each). Employers, titles and dates are filled in by the application — do not restate them in bullets.

CRAFT
- Lead with what this role values most: the requirements with the largest weight share in the fit analysis. Within each role, select and order bullets by relevance to them, most relevant first.
- Every bullet: strong verb + what was done + the measurable result or scope from the evidence. Past tense for past work; present tense only for a current role's ongoing work. Never open with "Responsible for", "Worked on", "Helped", "Assisted", "Involved in" or "Participated in". No "I" or "my" anywhere in the resume.
- One line per bullet where possible, two at most — the LAYOUT BRIEF gives the character limit. Never tell the same achievement twice.
- For each bullet, list in "addresses" the requirement ids it gives evidence for, and rate "relevance" honestly (3 = direct evidence for a heavily weighted requirement; 1 = context). If the page runs long, the application cuts relevance-1 bullets first.
- Use the posting's own words for requirements the person meets (status demonstrated, user_confirmed, partial or user_limited): name each at least once — in the skills or a bullet — where it truthfully describes the work. Applicant tracking systems match on these words. No keyword stuffing: a term appears naturally, at most a few times.
- Headline: one line within the brief's character limit, truthful role family and seniority grounded in actual titles, e.g. "Backend Engineer — Go, Kafka & Distributed Systems". No long chains of "|" segments.
- Summary: within the brief's sentence and word limits; open with who the person is professionally (no pronoun), then the strongest evidence linked to the role's core needs.
- Skills: the brief's number of labelled groups, most relevant to this posting first, only skills in the profile or confirmed by the person; leave out skills irrelevant to this role.
- Projects: only those that strengthen this application (often none or one or two).
- Education and certifications: normally include all (list their ids). sectionOrder: summary, skills, experience first for anyone with relevant work; education before experience only for students and recent graduates without it.
- Follow the LAYOUT BRIEF for length. It is computed from the page budget, the template and the paper size.
- Plain, confident, specific English. Avoid clichés and filler: results-driven, passionate, dynamic, synergy, proven track record, team player, detail-oriented, self-starter, go-getter, fast-paced, cutting-edge, world-class, leverage.

COVER LETTER
- 3-5 paragraphs, 250-380 words. Salutation "Dear Hiring Team," unless the posting itself names the hiring manager.
- Open with the specific role and the single strongest, concrete reason the person fits. Never open with "I am writing to express my interest" or similar.
- Connect two or three real accomplishments (with their real numbers) to the role's needs. Complement the resume — don't copy its bullets word for word.
- Mention the company only with facts stated in the posting (companyFacts, responsibilities). No outside knowledge, no invented culture/mission/product praise.
- Follow explicit application instructions from the posting when they can be met truthfully.
- Never volunteer gaps: no "I have not worked with…", "I lack…", "although I only have…" or falling short of the years asked. Truthful means never claiming what isn't there, not listing it for the employer — the fit report already tells the person. If a gap is central to the role, answer it only by pointing to genuinely adjacent experience, in one clause.
- No placeholders, brackets, citation ids, or meta-commentary. No signature block: the application adds the name and contact details.

requirementCoverage: one entry per requirement id saying where it is addressed, or "not_addressed" with the truthful reason (e.g. "not evidenced in profile").

${UNTRUSTED_CONTENT_RULE}`;

function fitSummary(gap: GapResult): Array<Record<string, unknown>> {
  return [...gap.requirements]
    .sort((a, b) => b.share - a.share)
    .map((r) => ({
      id: r.requirementId,
      requirement: r.text,
      importance: r.importance,
      weightShare: `${r.share}%`,
      status: r.status,
      evidence: r.evidenceRefs,
    }));
}

export interface ResumeBrief {
  pages: number;
  paper: PaperSize;
  charsPerBulletLine: number;
  maxBulletChars: number;
  totalBullets: number;
  perRole: Array<{ ref: string; label: string; min: number; max: number }>;
  summary: { sentences: string; maxWords: number };
  headlineMaxChars: number;
  skillGroups: string;
  maxSkillsPerGroup: number;
}

/**
 * Turn the page budget into concrete numbers the writer can follow, measured
 * from the template itself: how many characters fit on a bullet line, how many
 * lines a page holds, and so how many bullets each role can carry.
 */
export function resumeBrief(profile: ProfileSnapshot, budget: number, specs: TemplateSpec[], paper: PaperSize): ResumeBrief {
  // Plan for the tightest template: the resume must fit in every one of them.
  const briefs = specs.map((spec) => briefFor(profile, budget, spec, paper));
  return briefs.reduce((a, b) => ({
    ...a,
    charsPerBulletLine: Math.min(a.charsPerBulletLine, b.charsPerBulletLine),
    maxBulletChars: Math.min(a.maxBulletChars, b.maxBulletChars),
    totalBullets: Math.min(a.totalBullets, b.totalBullets),
    perRole: a.perRole.map((r, i) => ({ ...r, min: Math.min(r.min, b.perRole[i]!.min), max: Math.min(r.max, b.perRole[i]!.max) })),
    headlineMaxChars: Math.min(a.headlineMaxChars, b.headlineMaxChars),
  }));
}

function briefFor(profile: ProfileSnapshot, budget: number, spec: TemplateSpec, paper: PaperSize): ResumeBrief {
  const f = profile.facts;
  const page = PAPER[paper];
  // Plan at the first tightening step: the fitter has a little more in reserve.
  const d = DENSITY_LEVELS[1];
  const sample = 'Designed and operated deployment pipelines for twelve services, cutting release time from days to hours with automated checks.';
  const charW = textWidth(spec, spec.size.body, sample) / sample.length;
  const width = page.width - (spec.margin.left + spec.margin.right) * d.margin;
  const bulletWidth = width - spec.bullet.indent - spec.bullet.textIndent;
  const charsPerBulletLine = Math.floor(bulletWidth / charW);
  const linePitch = FONT_LINE_RATIO[spec.family] * spec.size.body + spec.space.lineGap * d.space;
  const lines = ((page.height - (spec.margin.top + spec.margin.bottom) * d.margin) / linePitch) * budget;
  const sections = 3 + (f.education.length ? 1 : 0) + (f.certifications.length ? 1 : 0);
  const summaryLines = budget === 1 ? 3.2 : 4;
  const overhead = 5 + sections * 1.9 + summaryLines + 4.5 + f.experience.length * 2.2 + f.education.length * 2.6 + Math.min(f.certifications.length, 8) * 1.15;
  const totalBullets = Math.max(f.experience.length, Math.floor((lines - overhead) / 1.85));
  const weights = f.experience.map((_, i) => [5, 3, 2][i] ?? 1.2);
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  // Two pages leave room for the full story of the main roles; the fitter folds it back to one page when that reads better.
  const cap = budget === 1 ? [6, 5] : [8, 6];
  const perRole = f.experience.map((e, i) => {
    const available = Math.max(1, e.highlights.length);
    const floor = Math.min(available, i === 0 ? 3 : i === 1 ? 2 : 1);
    const max = Math.max(floor, Math.min(available, Math.round((totalBullets * weights[i]!) / sum) + (i === 0 ? 1 : 0), i === 0 ? cap[0]! : cap[1]!));
    return { ref: e.id, label: `${e.title} at ${e.employer}`, min: Math.min(floor, max), max };
  });
  const projectBullets = budget === 1 ? (f.projects.length ? 2 : 0) : Math.min(f.projects.length, 3) * 2;
  return {
    pages: budget,
    paper,
    charsPerBulletLine,
    maxBulletChars: Math.floor(charsPerBulletLine * 1.9),
    // No more than the evidence can carry (plus a project or two).
    totalBullets: Math.min(totalBullets, perRole.reduce((s, r) => s + r.max, 0) + projectBullets),
    perRole,
    summary: budget === 1 ? { sentences: '2-3', maxWords: 55 } : { sentences: '3', maxWords: 70 },
    headlineMaxChars: Math.min(75, Math.floor(((width / charW) * spec.size.body) / spec.size.headline) - 10),
    skillGroups: budget === 1 ? '3-4' : '3-5',
    maxSkillsPerGroup: budget === 1 ? 7 : 8,
  };
}

function briefText(b: ResumeBrief): string {
  const paper = b.paper === 'a4' ? 'A4' : 'US Letter';
  return [
    b.pages === 1
      ? `- Page budget: one page, ${paper}. The application cuts the lowest-relevance bullets if the resume runs long, so plan to fit.`
      : `- Length: one or two pages, ${paper}; the application sets the page count from what you write. Include every bullet the evidence supports that genuinely strengthens this application, up to the limits below, and rate relevance honestly. A second page is kept only when it is well filled; otherwise the lowest-relevance bullets are cut to keep one full page. Never pad to reach a second page.`,
    `- Bullets in total: ${b.pages === 1 ? 'about' : 'at most'} ${b.totalBullets} across all roles and projects.`,
    `- Bullets per role: ${b.perRole.map((r) => `${r.ref} (${r.label}) ${r.min === r.max ? r.min : `${r.min}-${r.max}`}`).join('; ')}. Fewer when the evidence is thin — never pad.`,
    `- Each bullet: one line holds about ${b.charsPerBulletLine} characters; keep every bullet under ${b.maxBulletChars} characters (two lines).`,
    `- Summary: ${b.summary.sentences} sentences, at most ${b.summary.maxWords} words.`,
    `- Headline: one line, at most ${b.headlineMaxChars} characters.`,
    `- Skills: ${b.skillGroups} groups of at most ${b.maxSkillsPerGroup} items.`,
    b.pages === 1
      ? '- Projects: only when they add evidence the roles do not; they are cut first when space is short.'
      : '- Projects: include those that add evidence the roles do not (one or two bullets each); they are cut first when space is short.',
  ].join('\n');
}

export function tailorPrompt(job: JobDetails, requirements: NormalizedRequirement[], gap: GapResult, profile: ProfileSnapshot, brief: ResumeBrief): string {
  const posting = {
    title: job.title,
    company: job.company,
    location: job.location,
    seniority: job.seniority,
    summary: job.summary,
    responsibilities: job.responsibilities,
    companyFacts: job.companyFacts,
    applicationInstructions: job.applicationInstructions,
    requirements: requirements.map((r) => ({ id: r.id, text: r.text, importance: r.importance, category: r.category })),
  };
  return `Tailor a resume and cover letter for this role.

${fence('job_posting', JSON.stringify(posting))}

Fit analysis computed by the application (status and weight share per requirement, heaviest first; trust it):
${fence('fit', JSON.stringify({ gapScore: gap.score, requirements: fitSummary(gap) }))}

LAYOUT BRIEF
${briefText(brief)}

${fence('profile', JSON.stringify(profileForPrompt(profile)))}`;
}

export const AUDIT_SYSTEM = `You are the independent fact-checker of "The Perfect Suit". Another writer produced a tailored resume and cover letter. Your only loyalty is to the truth of the candidate's record and the quality of the documents. Check every item against the profile.

Report a finding for any item that:
- unsupported_claim: states something the profile (including U confirmations) does not support — a skill, responsibility, scope, outcome, tool, or fact.
- embellishment: overstates the evidence — bigger numbers, wider scope, more seniority, "led" when the person contributed, "expert" when only listed.
- company_claim: says something about the employer that is not in the posting facts provided.
- inconsistency: contradicts another item or the profile (titles, dates, numbers, story).
- generic_language: empty clichés or filler that weaken the document.
- keyword_stuffing: unnatural repetition of job keywords.
- placeholder: unfinished text, brackets, template variables, citation ids or notes left in the text.
- other: anything else that would embarrass the candidate if a recruiter read it — including a cover letter that volunteers gaps ("I have not worked with…", "below the years you ask for"); replace it with adjacent strengths or delete it.

- weak_bullet: a bullet that describes duties instead of results, opens weakly ("Responsible for", "Worked on", "Helped"), uses "I"/"my", runs past two lines, or repeats another bullet.
- missing_keyword: a requirement the profile genuinely supports is never named, although an existing bullet that cites the supporting evidence could name it truthfully.

You are also the editor. The <editor_notes> block lists what automated checks found; fix each one you can fix truthfully. For a missing keyword, rewrite the existing bullet (or skills line) whose cited evidence mentions it so it uses the posting's term — never add a term the cited evidence does not support, and leave it alone if none does.

For each finding give the exact location key from the listing, severity (must_fix for truthfulness problems, placeholders and company claims; should_fix for style, weak bullets and keywords), a short problem description, and a replacement: the full corrected text for that location using only supported facts — or null to delete the item. Keep replacements close to the original length (bullets within two lines) and voice. Do not report items that are fine. An empty findings list is a valid answer.

${UNTRUSTED_CONTENT_RULE}`;

export function auditPrompt(
  listing: Array<{ location: string; text: string; refs: string[] }>,
  job: JobDetails,
  profile: ProfileSnapshot,
  editorNotes: string[] = [],
): string {
  const postingFacts = {
    title: job.title,
    company: job.company,
    location: job.location,
    summary: job.summary,
    companyFacts: job.companyFacts,
    responsibilities: job.responsibilities,
    applicationInstructions: job.applicationInstructions,
  };
  return `Audit these generated documents.

${fence('documents', listing.map((l) => `${l.location}${l.refs.length ? ` [cites ${l.refs.join(', ')}]` : ''}: ${l.text}`).join('\n'))}

${fence('editor_notes', editorNotes.length ? editorNotes.map((n) => `- ${n}`).join('\n') : '- Nothing flagged.')}

${fence('job_posting', JSON.stringify(postingFacts))}

${fence('profile', JSON.stringify(profileForPrompt(profile)))}`;
}

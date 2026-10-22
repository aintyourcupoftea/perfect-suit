import type { DatePart } from '../../shared/common.ts';
import type { JobDetails, NormalizedRequirement } from '../../shared/job.ts';
import type { ProfileSnapshot } from '../profile/service.ts';
import { fence, sanitizeForPrompt, UNTRUSTED_CONTENT_RULE } from '../ai/prompt-utils.ts';

export const JOB_EXTRACT_SYSTEM = `You are the requirements analyst of "The Perfect Suit", a tool that helps people apply truthfully to jobs that fit them. You read one job posting and produce a precise, structured account of what the employer asks for, so the candidate's fit can be measured fairly.

Rules:
- Use only the posting. Never add requirements that are typical for the role but not stated, and never use outside knowledge about the company.
- One requirement per distinct skill, qualification or experience. Split compound lists ("Python, Go and PostgreSQL") into separate items. Keep genuine alternatives ("Python or Go") together as one item.
- importance: "required" for must-have / minimum / required / essential / "you have" / "you will need"; "preferred" for nice-to-have / preferred / desirable / a plus; "bonus" for passing mentions. If the posting does not label items, items under Requirements / Qualifications / What you need are required and items under Nice to have / Bonus are preferred.
- Responsibilities describe the work; list them in responsibilities. Turn a responsibility into a requirement only when it clearly implies a skill expected from day one.
- hardPrerequisite is true ONLY for non-negotiable gates: professional licences, security clearances, legal work authorisation, a degree or certification the posting explicitly makes mandatory. Ordinary skills are never hard prerequisites, even if "required".
- sourceQuote must be copied verbatim from the posting (an exact excerpt).
- conceptKey: lower-case, hyphenated canonical key for the underlying skill ("terraform", "python", "people-management", "us-work-authorization"). Requirements about the same thing must share a key. Use group for overlapping items (e.g. "aws" for AWS Lambda, AWS S3).
- yearsRequired only when a number of years is stated for that item.
- emphasis: 3 if the item is central (in the title, repeated, or called critical), 2 if clearly stressed, otherwise 1.
- companyFacts: only facts the posting itself states about the company.
- If the text is not a job posting, appears truncated, lists several different jobs, or looks like an error/login/cookie page, say so in extractionWarnings.

${UNTRUSTED_CONTENT_RULE}`;

export function jobExtractPrompt(jobText: string, hints: { url: string | null; company: string | null; title: string | null }): string {
  const hintLines = [
    hints.url ? `Source URL: ${hints.url}` : null,
    hints.company ? `Company (provided by the user): ${hints.company}` : null,
    hints.title ? `Job title (provided by the user): ${hints.title}` : null,
  ].filter(Boolean);
  return `Extract the structured job requirements from the posting below.${hintLines.length ? `\n\n${hintLines.join('\n')}` : ''}

${fence('job_posting', sanitizeForPrompt(jobText, 60_000))}`;
}

export const MATCH_SYSTEM = `You are the fitting assessor of "The Perfect Suit". For each job requirement you judge, honestly and specifically, what the candidate's profile evidences. You classify evidence; the application computes every score itself, so never output percentages or overall ratings.

Status definitions:
- demonstrated: the profile shows clear, specific evidence. Cite it.
- partial: some evidence, but weaker, narrower, shorter or older than asked, or the skill is only listed without described use.
- inferred: reasonably implied by related described work, but never stated.
- unknown: the profile does not say. Absence from a resume is NOT evidence that the person lacks it.
- contradicted: the profile positively shows the requirement is not met (e.g. the whole career is far shorter than the years required; the highest degree is below a required level), or the person explicitly denied it (a "denied" confirmation).

Rules:
- Cite only ids that exist in the profile (E1, E1.2, P1, P1.1, D1, C1, A1, U1…). Prefer the most specific id (a bullet over a whole role).
- Confirmations (U ids) are statements the person made directly: "confirmed" counts as demonstrated, "limited" as partial, "denied" as contradicted.
- Transferable experience can support partial or inferred, not demonstrated, unless the requirement is itself generic.
- For requirements with yearsRequired, set candidateYears from the durations of the roles where that skill/experience is evidenced (durations are provided; overlapping roles count once). Otherwise null.
- clarifyingQuestion: for unknown, inferred and partial items, one short, specific question the person can answer from their own experience, e.g. "Have you written production Terraform? If so, where and for what?". Null for demonstrated and contradicted items.
- recommendations: one for each requirement that is not demonstrated, ordered by importance to this role. Give the most practical action, a concrete practice project, the evidence it would produce, a well-known official learning resource by name (no URLs), and a realistic effort. Never suggest misrepresenting experience.
- fitNarrative: 2-3 honest, specific sentences addressed to the person as "you", naming the strongest evidence and the main gap.
- Write every prose field (evidenceSummary, clarifyingQuestion, recommendations, fitNarrative) for the person to read: plain language, second person, and never citation ids — those belong only in evidenceRefs.

${UNTRUSTED_CONTENT_RULE}`;

function fmtDate(d: DatePart | null): string {
  return d ? d.text : '?';
}

function years(start: DatePart | null, end: DatePart | null, isCurrent: boolean, now: Date): number | null {
  if (!start || start.year === null) return null;
  const s = start.year * 12 + ((start.month ?? 7) - 1);
  const e = isCurrent || !end ? (isCurrent ? now.getUTCFullYear() * 12 + now.getUTCMonth() : null) : end.year === null ? null : end.year * 12 + ((end.month ?? 7) - 1);
  if (e === null || e < s) return null;
  return Math.round(((e - s + 1) / 12) * 10) / 10;
}

/**
 * The profile as the model sees it for matching and tailoring: facts with
 * citation ids and computed role durations, user confirmations, and a few
 * analysis notes. Contact details are deliberately excluded.
 */
export function profileForPrompt(p: ProfileSnapshot, now = new Date()): Record<string, unknown> {
  const f = p.facts;
  return {
    headline: f.contact.headline,
    summary: f.summary,
    totalYearsExperience: p.computed.totalYearsExperience,
    experience: f.experience.map((e) => ({
      id: e.id,
      title: e.title,
      employer: e.employer,
      location: e.location,
      dates: `${fmtDate(e.start)} – ${e.isCurrent ? 'Present' : fmtDate(e.end)}`,
      durationYears: years(e.start, e.end, e.isCurrent, now),
      employmentType: e.employmentType,
      description: e.description,
      highlights: e.highlights.map((h) => ({ id: h.id, text: h.text })),
    })),
    projects: f.projects.map((pr) => ({
      id: pr.id,
      name: pr.name,
      role: pr.role,
      context: pr.context,
      description: pr.description,
      technologies: pr.technologies,
      contributions: pr.contributions,
    })),
    education: f.education.map((d) => ({
      id: d.id,
      qualification: d.qualification,
      field: d.field,
      institution: d.institution,
      dates: `${fmtDate(d.start)} – ${fmtDate(d.end)}`,
      details: d.details,
    })),
    certifications: f.certifications.map((c) => ({ id: c.id, name: c.name, issuer: c.issuer, date: c.date?.text ?? null })),
    awards: f.awards,
    languages: f.languages,
    skills: f.skills.map((s) => ({ name: s.name, evidenceLevel: s.evidenceLevel, evidenceRefs: s.evidenceRefs })),
    otherSections: f.otherSections,
    confirmations: p.confirmations.map((c) => ({ id: c.id, topic: c.label, status: c.status, years: c.years, details: c.details })),
    domainKnowledge: p.insights?.domainKnowledge ?? [],
    transferableSkills: p.insights?.transferableSkills ?? [],
  };
}

export function matchPrompt(job: JobDetails, requirements: NormalizedRequirement[], profile: ProfileSnapshot): string {
  const posting = {
    title: job.title,
    company: job.company,
    seniority: job.seniority,
    summary: job.summary,
    responsibilities: job.responsibilities.slice(0, 15),
    requirements: requirements.map((r) => ({
      id: r.id,
      text: r.text,
      category: r.category,
      importance: r.importance,
      hardPrerequisite: r.hardPrerequisite,
      yearsRequired: r.yearsRequired,
    })),
  };
  return `Assess every requirement below against the candidate profile. Return exactly one assessment per requirement id.

${fence('job_posting', JSON.stringify(posting))}

${fence('profile', JSON.stringify(profileForPrompt(profile)))}`;
}

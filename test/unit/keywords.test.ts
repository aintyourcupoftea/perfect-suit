import { describe, expect, it } from 'vitest';
import type { JobDetails, NormalizedRequirement } from '../../src/shared/job.ts';
import type { ProfileFacts } from '../../src/shared/profile.ts';
import { TailoringOutputSchema } from '../../src/shared/tailoring.ts';
import { keywordScreen, literalIn, postingTerm } from '../../src/server/screening/keywords.ts';
import { assembleDraft } from '../../src/server/tailoring/assemble.ts';
import { addPostingTerms, findProblems, skillAllowed, wordingGaps, type CheckContext } from '../../src/server/tailoring/checks.ts';
import { editorNotes } from '../../src/server/tailoring/service.ts';
import { kindsOf } from '../../src/server/text/implies.ts';
import { renderText } from '../../src/server/documents/format.ts';
import { RESUME_TEXT, JOB_TEXT } from '../fixtures/build.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

const facts = aiFixture('profile-extract') as ProfileFacts;
const jobFixture = aiFixture('job-extract') as JobDetails & { requirements: NormalizedRequirement[] };
const job: JobDetails = { ...jobFixture };
const requirements = jobFixture.requirements.map((r) => ({ ...r, mergedFrom: [], userEdited: false }));
const req = (id: string): NormalizedRequirement => requirements.find((r) => r.id === id)!;
const opts = { now: new Date('2026-10-21T12:00:00Z'), paper: 'letter' as const };
const draftOf = () => assembleDraft(TailoringOutputSchema.parse(structuredClone(aiFixture('suit-generate'))), facts, job, JOB_TEXT, opts);
const kubernetes = { id: 'R5', text: 'Kubernetes in production', conceptKey: 'kubernetes', importance: 'required' as const, share: 9, refs: ['E2.3'] };
const base: CheckContext = { facts, confirmations: [], sourceText: RESUME_TEXT, jobText: JOB_TEXT, job, requirements, computedYears: [9.8, 5.6, 2.7, 1.4] };

/** The same person, had their record said "Amazon EKS" wherever it says "Kubernetes". */
function onEks(): CheckContext {
  const f = structuredClone(facts);
  f.skills = f.skills.map((s) => (s.name === 'Kubernetes' ? { ...s, name: 'Amazon EKS', conceptKey: 'amazon-eks' } : s));
  return { ...base, facts: f, sourceText: RESUME_TEXT.replace(/Kubernetes/g, 'Amazon EKS'), evidenced: [kubernetes] };
}

describe('what one skill proves about another', () => {
  it('counts a specific kind as proof of the general skill, in that direction only', () => {
    expect(kindsOf('Kubernetes')).toContain('Amazon EKS');
    expect(kindsOf('K8s')).toContain('GKE');
    expect(kindsOf('infrastructure as code')).toContain('CloudFormation');
    expect(kindsOf('CI/CD')).toContain('Jenkins');
    // Never sideways, never backwards.
    expect(kindsOf('Kubernetes')).not.toContain('ECS');
    expect(kindsOf('Terraform')).toEqual([]);
    expect(kindsOf('Harness')).toEqual([]);
    expect(kindsOf('Amazon EKS')).toEqual([]);
  });

  it('lets the skills list name Kubernetes for someone who ran EKS, and not for someone who ran only ECS', () => {
    expect(skillAllowed('Kubernetes', onEks())).toBe(true);
    const ecsOnly = onEks();
    ecsOnly.facts.skills = ecsOnly.facts.skills.filter((s) => s.name !== 'Amazon EKS');
    ecsOnly.sourceText = RESUME_TEXT.replace(/Kubernetes, /g, '');
    expect(skillAllowed('Kubernetes', ecsOnly)).toBe(false);
    // CloudFormation is infrastructure as code. It is not Terraform.
    expect(skillAllowed('Infrastructure as Code', base)).toBe(true);
    expect(skillAllowed('Terraform', base)).toBe(false);
  });
});

describe('ordinary words are not tools', () => {
  /** A record whose plain English happens to spell tool names in lower case. */
  const wordy = (line: string): CheckContext => {
    const f = structuredClone(facts);
    f.skills = f.skills.filter((s) => !['GitHub Actions', 'Kubernetes', 'Docker', 'CloudFormation'].includes(s.name));
    f.experience = [{ ...f.experience[0]!, description: null, highlights: [{ ...f.experience[0]!.highlights[0]!, text: line }] }];
    f.projects = [];
    return { ...base, facts: f, sourceText: line, evidenced: [] };
  };

  it('does not take “safe rollouts” as SAFe, “harnessed” as Harness, or “in flux” as Flux', () => {
    expect(skillAllowed('Agile', wordy('Shipped safe rollouts to every region.'))).toBe(false);
    expect(skillAllowed('CI/CD', wordy('Harness the data from every service in flux.'))).toBe(false);
    expect(skillAllowed('GitOps', wordy('Kept the schema in flux while teams moved.'))).toBe(false);
    // Written as the tool is written, it counts.
    expect(skillAllowed('GitOps', wordy('Moved every cluster to Argo CD.'))).toBe(true);
    // A tool name that is also a word counts only from the skills list: a sentence may start with it.
    expect(skillAllowed('GitOps', wordy('Flux was the state of the schema all quarter.'))).toBe(false);
  });

  it('never points the editor at a line where the word is only English', () => {
    const ctx = { ...wordy('Kept releases in flux for a quarter.'), evidenced: [{ id: 'R9', text: 'GitOps', conceptKey: 'gitops', importance: 'required' as const, share: 5, refs: ['E1.1'] }] };
    const reqs = [...requirements, { ...req('R5'), id: 'R99', conceptKey: 'gitops', sourceQuote: 'Experience with GitOps.', text: 'GitOps' }];
    ctx.requirements = reqs;
    ctx.evidenced = [{ id: 'R99', text: 'GitOps', conceptKey: 'gitops', importance: 'required', share: 5, refs: ['E1.1'] }];
    const draft = draftOf();
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[0]!.bullets[0] = 'Kept releases in flux for a quarter.';
    expect(wordingGaps(draft, ctx).find((g) => g.requirementId === 'R99')?.shownAs ?? null).toBeNull();
    expect(addPostingTerms(draft, ctx)).toEqual([]);
  });

  it('never adds a term on the strength of a saved answer alone', () => {
    const f = structuredClone(facts);
    const ctx: CheckContext = {
      ...base,
      facts: f,
      confirmations: [{ id: 'U1', conceptKey: 'harness', label: 'Harness', status: 'confirmed', years: null, details: 'Only in trial.' } as CheckContext['confirmations'][number]],
      requirements: [...requirements, { ...req('R5'), id: 'R98', conceptKey: 'harness', sourceQuote: 'Hands-on Harness experience.', text: 'Harness' }],
      evidenced: [{ id: 'R98', text: 'Harness', conceptKey: 'harness', importance: 'required', share: 5, refs: ['U1'] }],
    };
    expect(addPostingTerms(draftOf(), ctx)).toEqual([]);
  });
});

describe('the keyword filter', () => {
  it('reads the posting’s own words for each requirement from its quote', () => {
    expect(postingTerm(req('R5'))).toBe('Kubernetes');
    expect(postingTerm(req('R6'))).toBe('Terraform');
    expect(postingTerm(req('R4'))).toBe('relational database');
    expect(postingTerm({ conceptKey: 'ci-cd', sourceQuote: 'Own our CI/CD pipelines.', text: 'CI/CD' })).toBe('CI/CD');
    expect(postingTerm({ conceptKey: 'nodejs', sourceQuote: 'Back-end work in Node.js.', text: 'Node.js' })).toBe('Node.js');
  });

  it('matches whole words exactly, as such filters do', () => {
    expect(literalIn('Built services in Go and Kafka', 'Go')).toBe(true);
    expect(literalIn('Set good goals', 'Go')).toBe(false);
    expect(literalIn('Wrote C++ and C# services', 'C')).toBe(false);
    expect(literalIn('Wrote C++ services', 'C++')).toBe(true);
    expect(literalIn('Moved to .NET 8', '.NET')).toBe(true);
    expect(literalIn('Built UIs in React', 'React.js')).toBe(false);
    expect(literalIn('Owned the ci/cd pipelines', 'CI/CD')).toBe(true);
    expect(literalIn('Ran Amazon EKS clusters', 'Kubernetes')).toBe(false);
  });

  it('screens tools and credentials only, never soft skills, years or legal status', () => {
    const ids = keywordScreen(requirements, 'anything').map((h) => h.requirementId);
    expect(ids).toContain('R5');
    expect(ids).not.toContain('R8');
    expect(ids).not.toContain('R12');
    expect(ids).not.toContain('R1');
  });
});

describe('closing false flags in the posting’s own words', () => {
  it('finds a skill the person has that the page only shows under another name, and says where', () => {
    const ctx = onEks();
    const draft = draftOf();
    const bullet = draft.resume.sections.find((s) => s.id === 'experience');
    if (bullet?.type !== 'entries') throw new Error('fixture');
    bullet.entries[1]!.bullets[0] = 'Deployed services to Amazon EKS with GitHub Actions, reducing release time from 2 days to 3 hours.';
    const gaps = wordingGaps(draft, ctx);
    expect(gaps).toEqual([expect.objectContaining({ requirementId: 'R5', term: 'Kubernetes', shownAs: { location: 'resume.exp.E2.b1', kind: 'Amazon EKS' } })]);
    expect(editorNotes(draft, ctx).join('\n')).toMatch(/resume\.exp\.E2\.b1 shows Amazon EKS, which is Kubernetes/);
  });

  it('adds the posting’s word to the skills list when the check accepts it, and passes that check', () => {
    const ctx = onEks();
    const draft = draftOf();
    expect(renderText(draft.resume)).not.toMatch(/Kubernetes/);
    expect(addPostingTerms(draft, ctx)).toEqual([{ term: 'Kubernetes', via: 'Amazon EKS' }]);
    expect(renderText(draft.resume)).toMatch(/Kubernetes/);
    expect(findProblems(draft, ctx).filter((p) => p.severity === 'must_fix')).toEqual([]);
    // Once is enough.
    expect(addPostingTerms(draft, ctx)).toEqual([]);
  });

  it('adds nothing the person doesn’t have, however much the posting wants it', () => {
    const ctx: CheckContext = { ...base, evidenced: [{ id: 'R6', text: 'Terraform', conceptKey: 'terraform', importance: 'required', share: 9, refs: ['E2.3'] }] };
    const draft = draftOf();
    expect(addPostingTerms(draft, ctx)).toEqual([]);
    expect(renderText(draft.resume)).not.toMatch(/Terraform/);
    // Nor anything the fit analysis found no evidence for.
    const unproven: CheckContext = { ...onEks(), evidenced: [] };
    expect(addPostingTerms(draftOf(), unproven)).toEqual([]);
  });
});

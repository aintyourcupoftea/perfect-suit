import { describe, expect, it } from 'vitest';
import type { JobDetails, NormalizedRequirement } from '../../src/shared/job.ts';
import type { ProfileFacts } from '../../src/shared/profile.ts';
import { TailoringOutputSchema } from '../../src/shared/tailoring.ts';
import { TEMPLATES } from '../../src/server/documents/templates.ts';
import { renderText } from '../../src/server/documents/format.ts';
import { screenPrompt } from '../../src/server/screening/panel.ts';
import { assembleDraft } from '../../src/server/tailoring/assemble.ts';
import { addPostingTerms, findProblems, skillAllowed, wordingGaps, type CheckContext } from '../../src/server/tailoring/checks.ts';
import { resumeBrief, tailorPrompt } from '../../src/server/tailoring/prompts.ts';
import { roleFamily } from '../../src/server/tailoring/roles.ts';
import { kindsOf, partnerOf } from '../../src/server/text/implies.ts';
import { RESUME_TEXT, JOB_TEXT } from '../fixtures/build.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

const facts = aiFixture('profile-extract') as ProfileFacts;
const jobFixture = aiFixture('job-extract') as JobDetails & { requirements: NormalizedRequirement[] };
const job: JobDetails = { ...jobFixture };
const requirements = jobFixture.requirements.map((r) => ({ ...r, mergedFrom: [], userEdited: false }));
const snapshot = { facts, confirmations: [], computed: { totalYearsExperience: 9 }, sourceText: RESUME_TEXT, insights: null } as unknown as Parameters<typeof tailorPrompt>[3];
const brief = resumeBrief(snapshot as unknown as Parameters<typeof resumeBrief>[0], 3, [TEMPLATES.savile], 'letter');
const gap = { score: 10, requirements: [] } as unknown as Parameters<typeof tailorPrompt>[2];
const titled = (title: string): JobDetails => ({ ...job, title });

describe('role families', () => {
  it('knows a testing role and a DevOps role by their titles', () => {
    for (const t of ['QA Engineer', 'Manual Tester', 'Functional Test Analyst', 'Software Development Engineer in Test (SDET)', 'Quality Assurance Analyst', 'Senior Test Engineer']) {
      expect(roleFamily({ title: t }), t).toBe('qa');
    }
    for (const t of ['DevOps Engineer', 'Site Reliability Engineer', 'Cloud Engineer', 'Platform Engineer II', 'Build & Release Engineer', 'DevSecOps Lead']) {
      expect(roleFamily({ title: t }), t).toBe('devops');
    }
    expect(roleFamily(job, requirements)).toBeNull();
    expect(roleFamily({ title: 'Penetration Testing Engineer' })).toBeNull();
    expect(roleFamily({ title: 'Data Platform Engineer' })).toBeNull();
  });

  it('goes by the requirements when the title is vague, only when they clearly lean one way', () => {
    const qa = ['Write and execute test cases', 'Regression testing each sprint', 'Log defects in Jira', 'Support UAT'].map((text) => ({ text, sourceQuote: text }));
    expect(roleFamily({ title: 'Engineer II' }, qa)).toBe('qa');
    const mixed = [...qa.slice(0, 2), ...['Terraform modules', 'Kubernetes clusters'].map((text) => ({ text, sourceQuote: text }))];
    expect(roleFamily({ title: 'Engineer II' }, mixed)).toBeNull();
  });

  it('briefs the writer and the screener for the family, and says nothing extra for other roles', () => {
    const qa = tailorPrompt(titled('Manual QA Tester'), requirements, gap, snapshot, brief);
    expect(qa).toContain('ROLE FAMILY: testing and quality assurance');
    expect(qa).toMatch(/do not lead with automation the record does not show/);
    expect(tailorPrompt(titled('DevOps Engineer'), requirements, gap, snapshot, brief)).toContain('ROLE FAMILY: DevOps');
    expect(tailorPrompt(job, requirements, gap, snapshot, brief)).not.toContain('ROLE FAMILY');
    expect(screenPrompt(titled('QA Analyst'), requirements, 'text')).toMatch(/test cases written or run/);
    expect(screenPrompt(job, requirements, 'text')).not.toMatch(/This is a/);
  });
});

describe('testing and DevOps vocabulary', () => {
  it('maps the tools of the trade to what postings ask for, one way only', () => {
    expect(kindsOf('test management')).toContain('TestRail');
    expect(kindsOf('API testing')).toContain('Postman');
    expect(kindsOf('performance testing')).toContain('JMeter');
    expect(kindsOf('cloud networking')).toContain('Shared VPC');
    expect(kindsOf('secrets management')).toContain('HashiCorp Vault');
    // Jira tracks issues; it is not itself proof of a defect process, or of test management.
    expect(kindsOf('test management')).not.toContain('Jira');
    expect(kindsOf('defect tracking')).not.toContain('Jira');
    expect(kindsOf('Selenium')).toEqual([]);
    expect(partnerOf('UAT')).toBe('User Acceptance Testing');
    expect(partnerOf('user acceptance testing')).toBe('UAT');
    // Pairs whose two forms are one concept key still know which is which.
    expect(partnerOf('IaC')).toBe('Infrastructure as Code');
    expect(partnerOf('Infrastructure as Code')).toBe('IaC');
    expect(partnerOf('AWS')).toBe('Amazon Web Services');
    expect(partnerOf('Google Cloud Platform')).toBe('GCP');
  });

  it('lets someone who used Postman list API testing, and nobody else', () => {
    const f = structuredClone(facts);
    f.skills.push({ ...f.skills[0]!, name: 'Postman', conceptKey: 'postman' });
    const ctx: CheckContext = { facts: f, confirmations: [], sourceText: RESUME_TEXT, jobText: JOB_TEXT, job, requirements, computedYears: [] };
    expect(skillAllowed('API testing', ctx)).toBe(true);
    expect(skillAllowed('API testing', { ...ctx, facts })).toBe(false);
  });
});

describe('acronyms a filter searches for', () => {
  const uat = { ...requirements.find((r) => r.id === 'R5')!, id: 'R50', conceptKey: 'uat', sourceQuote: 'Coordinate UAT with business users.', text: 'UAT', category: 'technical_skill' as const };
  const ctxFor = (): CheckContext => ({
    facts,
    confirmations: [],
    sourceText: `${RESUME_TEXT}\nRan user acceptance testing with clinic staff.`,
    jobText: JOB_TEXT,
    job,
    requirements: [...requirements, uat],
    computedYears: [],
    evidenced: [{ id: 'R50', text: 'UAT', conceptKey: 'uat', importance: 'required', share: 5, refs: ['E3.1'] }],
  });

  it('points at the line that says it the long way, and writes both forms into the skills list', () => {
    const draft = assembleDraft(TailoringOutputSchema.parse(structuredClone(aiFixture('suit-generate'))), facts, job, JOB_TEXT, { now: new Date('2026-10-21T12:00:00Z'), paper: 'letter' });
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[2]!.bullets.push('Ran user acceptance testing with clinic staff before each release.');
    const ctx = ctxFor();
    expect(wordingGaps(draft, ctx).find((g) => g.requirementId === 'R50')?.shownAs?.kind).toBe('User Acceptance Testing');
    expect(addPostingTerms(draft, ctx)).toEqual([{ term: 'UAT', via: 'User Acceptance Testing' }]);
    expect(renderText(draft.resume)).toContain('User Acceptance Testing (UAT)');
    expect(findProblems(draft, ctx).filter((p) => p.severity === 'must_fix')).toEqual([]);
  });
});

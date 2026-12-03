import { describe, expect, it } from 'vitest';
import type { JobDetails, NormalizedRequirement } from '../../src/shared/job.ts';
import type { ProfileFacts } from '../../src/shared/profile.ts';
import { TailoringOutputSchema, type TailoringOutput } from '../../src/shared/tailoring.ts';
import { applyEdits, assembleDraft, finishDraft, listDraft, orderBullets, orderSkills } from '../../src/server/tailoring/assemble.ts';
import { enforce, enforceUntilClean, findProblems, guardAuditEdits, isAcronymOf, mustHaveWeight, soleProofsLost, topThirdGaps, listedOnlyRequirements, missingKeywords, roleProofKey, splitSentences, titleCoreWords, unusedNumbers, type CheckContext } from '../../src/server/tailoring/checks.ts';
import { editorNotes } from '../../src/server/tailoring/service.ts';
import { applyStrengthening, strengthenPrompt } from '../../src/server/tailoring/strengthen.ts';
import { resumeBrief } from '../../src/server/tailoring/prompts.ts';
import { TEMPLATES } from '../../src/server/documents/templates.ts';
import { RESUME_TEXT, JOB_TEXT } from '../fixtures/build.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

const facts = aiFixture('profile-extract') as ProfileFacts;
const jobFixture = aiFixture('job-extract') as JobDetails & { requirements: NormalizedRequirement[] };
const job: JobDetails = { ...jobFixture };
const requirements = jobFixture.requirements.map((r) => ({ ...r, mergedFrom: [], userEdited: false }));
const output = (): TailoringOutput => TailoringOutputSchema.parse(structuredClone(aiFixture('suit-generate')));
const opts = { now: new Date('2026-10-21T12:00:00Z'), paper: 'letter' as const };
const ctx: CheckContext = { facts, confirmations: [], sourceText: RESUME_TEXT, jobText: JOB_TEXT, job, requirements, computedYears: [9.8, 5.6, 2.7, 1.4] };

describe('assembling documents', () => {
  it('copies employers, titles and dates from the profile, never from the model', () => {
    const out = output();
    // A model trying to inflate a title or change a date has no field to do it in.
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('no experience');
    expect(exp.entries.map((e) => [e.heading, e.subheading, e.dates])).toEqual(
      facts.experience.map((e) => [e.title, e.employer, `${e.start!.text} – ${e.isCurrent ? 'Present' : e.end!.text}`]),
    );
    expect(draft.resume.header.contact).toContain('jordan.reyes@example.com');
  });

  it('keeps the employment history complete when the model omits a role', () => {
    const out = output();
    out.resume.experience = out.resume.experience.filter((e) => e.ref !== 'E3');
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('no experience');
    expect(exp.entries).toHaveLength(facts.experience.length);
    expect(exp.entries[2]!.bullets[0]).toBe(facts.experience[2]!.highlights[0]!.text);
    expect(draft.assemblyNotes.join(' ')).toMatch(/original bullets were used/);
  });

  it('greets a named person only if the posting names them', () => {
    const out = output();
    out.coverLetter.salutation = 'Dear Ms. Priya Raman,';
    expect(assembleDraft(out, facts, job, JOB_TEXT, opts).cover.salutation).toBe('Dear Hiring Team,');
    expect(assembleDraft(out, facts, job, `${JOB_TEXT}\nHiring manager: Priya Raman`, opts).cover.salutation).toBe('Dear Ms. Priya Raman,');
  });

  it('drops project references that do not exist in the profile', () => {
    const out = output();
    out.resume.projects.push({ ref: 'P9', bullets: [{ text: 'Built a quantum compiler.', sourceRefs: ['P9.1'], addresses: [], relevance: 2 }] });
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    expect(JSON.stringify(draft.resume)).not.toContain('quantum');
  });
});

describe('everything the person’s resume says reaches the page', () => {
  const entries = (draft: ReturnType<typeof assembleDraft>, id: string): string[] => {
    const s = draft.resume.sections.find((x) => x.id === id);
    return s?.type === 'list' ? s.items : [];
  };

  it('prints awards, languages and publications exactly as written, and leaves out hobbies', () => {
    const f = structuredClone(facts);
    f.awards = [{ id: 'A1', text: 'Certificate of Appreciation from the Deutsche Börse Group client team' }];
    f.languages = [{ language: 'English', proficiency: 'Professional' }, { language: 'Marathi', proficiency: null }];
    f.otherSections = [
      { heading: 'Publication', items: ['Bharat Leaf Lens, IJRPR Vol. 5, Issue 5, 2024'] },
      { heading: 'Interests', items: ['Chess'] },
    ];
    const draft = assembleDraft(output(), f, job, JOB_TEXT, opts);
    expect(entries(draft, 'awards')).toEqual(['Certificate of Appreciation from the Deutsche Börse Group client team']);
    expect(entries(draft, 'languages')).toEqual(['English (Professional)', 'Marathi']);
    const titles = draft.resume.sections.map((s) => s.title);
    expect(titles).toContain('Publication');
    expect(titles).not.toContain('Interests');
    // After experience and education, never before them.
    expect(titles.indexOf('Awards')).toBeGreaterThan(titles.indexOf('Experience'));
  });

  it('moves the strongest lines of each role first and keeps their citations with them', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    draft.meta['resume.exp.E1.b1']!.relevance = 1;
    draft.meta['resume.exp.E1.b3']!.relevance = 3;
    const third = listDraft(draft).find((i) => i.location === 'resume.exp.E1.b3')!;
    orderBullets(draft);
    const now = listDraft(draft).find((i) => i.location === 'resume.exp.E1.b1')!;
    expect(now.text).toBe(third.text);
    expect(now.refs).toEqual(third.refs);
    expect(draft.meta['resume.exp.E1.b1']!.relevance).toBe(3);
  });
});

describe('what a screener can actually see', () => {
  const required = (conceptKey: string, text = conceptKey) => ({ id: 'R90', text, conceptKey, importance: 'required' as const, share: 8, refs: ['E1'] });

  it('flags a required skill that appears only in the skills list', () => {
    const out = output();
    out.resume.skillGroups[0]!.skills.push('Kubernetes');
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const c = { ...ctx, evidenced: [required('kubernetes', 'Kubernetes')] };
    expect(listedOnlyRequirements(draft, c).map((r) => r.conceptKey)).toEqual(['kubernetes']);
    expect(findProblems(draft, c).map((p) => p.kind)).toContain('listed_only');
    expect(editorNotes(draft, c).join(' ')).toMatch(/Only listed: the posting requires “Kubernetes”/);
  });

  it('does not flag one shown in a bullet, or a degree shown under Education', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    const c = { ...ctx, evidenced: [required('kafka', 'Kafka'), required('computer-science-degree', 'Degree in computer science')] };
    expect(listedOnlyRequirements(draft, c)).toEqual([]);
  });

  it('finds measured results in the record that never reached the page, from highlights and from answers', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    const confirmations = [{ id: 'U1', conceptKey: 'proof-x', label: 'Proof: pipelines', status: 'confirmed' as const, years: null, details: 'Run time fell from 42 minutes to 11 minutes.', source: 'clarification' as const, createdAt: '' }];
    const unused = unusedNumbers(draft, { ...ctx, confirmations });
    expect(unused.find((u) => u.ref === 'U1')?.numbers).toEqual(['42', '11']);
    // Versions and years aren't results: nothing in this list is a date.
    expect(unused.flatMap((u) => u.numbers)).not.toContain('2024');
    expect(unusedNumbers(draft, ctx).some((u) => u.ref === 'U1')).toBe(false);
  });
});

describe('the writer’s brief', () => {
  const snapshot = (confirmations: unknown[] = []): Parameters<typeof resumeBrief>[0] =>
    ({ facts, confirmations, computed: { totalYearsExperience: 9 }, sourceText: RESUME_TEXT }) as unknown as Parameters<typeof resumeBrief>[0];
  const specs = [TEMPLATES.savile, TEMPLATES.bespoke];

  it('leaves room for all the evidence past one page, and stays tight for a one-page choice', () => {
    const three = resumeBrief(snapshot(), 3, specs, 'letter');
    const one = resumeBrief(snapshot(), 1, specs, 'letter');
    expect(three.perRole[0]!.max).toBe(Math.min(14, facts.experience[0]!.highlights.length));
    expect(one.perRole[0]!.max).toBeLessThanOrEqual(6);
    expect(three.totalBullets).toBeGreaterThan(one.totalBullets);
  });

  it('makes room in a role when the person has said more about it than its highlights do', () => {
    const e = facts.experience[0]!;
    const before = resumeBrief(snapshot(), 3, specs, 'letter').perRole[0]!.max;
    const added = { id: 'U1', conceptKey: roleProofKey(e.title, e.employer), label: 'Proof: this role', status: 'confirmed', years: null, details: 'Own 40 DAGs and 25 job plans for the settlement platform.', source: 'clarification', createdAt: '' };
    expect(resumeBrief(snapshot([added]), 3, specs, 'letter').perRole[0]!.max).toBeGreaterThan(before);
    // A question left unanswered makes no room.
    expect(resumeBrief(snapshot([{ ...added, details: null }]), 3, specs, 'letter').perRole[0]!.max).toBe(before);
  });
});

describe('the revision pass', () => {
  const base = (): ReturnType<typeof assembleDraft> => assembleDraft(output(), facts, job, JOB_TEXT, opts);
  const refs = { edits: [], additions: [], unresolved: [] };

  it('adds a bullet to the role the evidence belongs to, with its citations', () => {
    const draft = base();
    const before = listDraft(draft).filter((i) => i.location.startsWith('resume.exp.E2.')).length;
    const { added } = applyStrengthening(draft, { ...refs, additions: [{ ref: 'E2', text: 'Ran deployments with CloudFormation.', sourceRefs: ['E2.1'], addresses: ['R6'], relevance: 3 }] }, facts, []);
    expect(added).toBe(1);
    const items = listDraft(draft).filter((i) => i.location.startsWith('resume.exp.E2.'));
    expect(items).toHaveLength(before + 1);
    expect(items.at(-1)).toMatchObject({ text: 'Ran deployments with CloudFormation.', refs: ['E2.1'] });
    expect(draft.meta[items.at(-1)!.location]).toEqual({ relevance: 3, addresses: ['R6'] });
  });

  it('refuses lines that cite nothing real, roles that do not exist, and edits to the skills list or the letter', () => {
    const draft = base();
    const before = JSON.stringify([draft.resume, draft.cover]);
    const { edited, added } = applyStrengthening(
      draft,
      {
        unresolved: [],
        edits: [
          { location: 'resume.skills.1', replacement: 'Languages: Haskell', sourceRefs: ['E1.1'], addresses: [] },
          { location: 'cover.p1', replacement: 'Rewritten letter.', sourceRefs: ['E1.1'], addresses: [] },
          { location: 'resume.exp.E1.b1', replacement: 'Built a compiler.', sourceRefs: ['E9.9'], addresses: [] },
        ],
        additions: [
          { ref: 'E1', text: 'Invented line.', sourceRefs: ['E9.9'], addresses: [], relevance: 3 },
          { ref: 'E9', text: 'No such role.', sourceRefs: ['E1.1'], addresses: [], relevance: 3 },
        ],
      },
      facts,
      [],
    );
    expect({ edited, added }).toEqual({ edited: 0, added: 0 });
    expect(JSON.stringify([draft.resume, draft.cover])).toBe(before);
  });

  it('stops adding before a role would hold more bullets than the document can save', () => {
    const draft = base();
    const section = draft.resume.sections.find((s) => s.id === 'experience');
    if (section?.type !== 'entries') throw new Error('experience');
    section.entries[1]!.bullets = Array.from({ length: 20 }, (_, i) => `Line ${i}.`);
    const { added } = applyStrengthening(draft, { ...refs, additions: [{ ref: 'E2', text: 'One too many.', sourceRefs: ['E2.1'], addresses: [], relevance: 3 }] }, facts, []);
    expect(added).toBe(0);
    expect(section.entries[1]!.bullets).toHaveLength(20);
  });

  it('merges the citations of a rewritten bullet, so the fact-checker sees all its evidence', () => {
    const draft = base();
    const old = draft.provenance['resume.exp.E1.b1']!;
    applyStrengthening(draft, { ...refs, edits: [{ location: 'resume.exp.E1.b1', replacement: 'New wording.', sourceRefs: ['E1.3'], addresses: ['R7'] }] }, facts, []);
    expect(listDraft(draft).find((i) => i.location === 'resume.exp.E1.b1')!.text).toBe('New wording.');
    expect(draft.provenance['resume.exp.E1.b1']).toEqual([...new Set([...old, 'E1.3'])]);
  });
});

describe('truthfulness checks', () => {
  it('passes the real generated output untouched', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    expect(findProblems(draft, ctx).filter((p) => p.severity === 'must_fix')).toEqual([]);
  });

  it('catches invented numbers, leaked ids, placeholders and unproven skills', () => {
    const out = output();
    out.resume.experience[0]!.bullets[0]!.text = 'Cut cloud spend by 47% across 31 services.';
    out.resume.experience[0]!.bullets[1]!.text = 'Led the platform team (see E1.2) for [Company Name].';
    out.resume.skillGroups[0]!.skills.push('Haskell');
    out.coverLetter.paragraphs[1] = 'The candidate brings deep Rust expertise.';
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const kinds = findProblems(draft, ctx).filter((p) => p.severity === 'must_fix').map((p) => p.kind);
    expect(kinds).toContain('unsupported_number');
    expect(kinds).toContain('metadata');
    expect(kinds).toContain('placeholder');
    expect(kinds).toContain('unsupported_skill');
  });

  it('accepts numbers from the profile, number words and floored durations — never rounded up', () => {
    const out = output();
    out.resume.summary = 'Backend engineer with 9+ years of experience; mentored 3 engineers, two of whom were promoted.';
    expect(findProblems(assembleDraft(out, facts, job, JOB_TEXT, opts), ctx).filter((p) => p.kind === 'unsupported_number')).toEqual([]);
    out.resume.summary = 'Backend engineer with 10+ years of experience.';
    expect(findProblems(assembleDraft(out, facts, job, JOB_TEXT, opts), ctx).some((p) => p.kind === 'unsupported_number')).toBe(true);
  });

  it('removes what still fails instead of guessing a repair', () => {
    const out = output();
    out.resume.experience[0]!.bullets.push({ text: 'Saved $4M in annual vendor costs.', sourceRefs: ['E1.1'], addresses: [], relevance: 2 });
    out.resume.skillGroups[0]!.skills.push('Haskell');
    out.resume.summary = `${out.resume.summary} Grew revenue 250% year over year.`;
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const fixes = enforce(draft, ctx);
    const text = listDraft(draft).map((i) => i.text).join('\n');
    expect(text).not.toContain('$4M');
    expect(text).not.toContain('Haskell');
    expect(text).not.toContain('250%');
    expect(fixes.length).toBeGreaterThanOrEqual(3);
    expect(findProblems(draft, ctx).filter((p) => p.severity === 'must_fix')).toEqual([]);
  });

  it('applies deletions from the highest index down and keeps provenance aligned', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    const before = listDraft(draft).filter((i) => i.location.startsWith('resume.exp.E1.'));
    applyEdits(draft, [
      { location: 'resume.exp.E1.b1', replacement: null },
      { location: 'resume.exp.E1.b3', replacement: null },
    ]);
    const after = listDraft(draft).filter((i) => i.location.startsWith('resume.exp.E1.'));
    expect(after).toHaveLength(before.length - 2);
    expect(after[0]!.text).toBe(before[1]!.text);
    expect(after[0]!.refs).toEqual(before[1]!.refs);
  });

  it('accepts a computed duration restated exactly or rounded down, never up', () => {
    const early = { ...ctx, computedYears: [1.8] };
    for (const [summary, ok] of [['Engineer with 1.8 years of experience.', true], ['Engineer with 1.5 years of experience.', true], ['Engineer with 1.9 years of experience.', false]] as const) {
      const out = output();
      out.resume.summary = summary;
      expect(findProblems(assembleDraft(out, facts, job, JOB_TEXT, opts), early).some((p) => p.kind === 'unsupported_number'), summary).toBe(!ok);
    }
  });

  it('flags weak openers, pronouns, repeated bullets and self-undermining letters for the editing pass', () => {
    const out = output();
    out.resume.experience[0]!.bullets[0]!.text = 'Responsible for the shipment-event ingestion pipeline.';
    out.resume.experience[0]!.bullets[1]!.text = 'I migrated the order monolith to Go microservices on Kafka.';
    out.resume.experience[0]!.bullets[2]!.text = out.resume.experience[0]!.bullets[3]!.text;
    out.coverLetter.paragraphs[2] = 'I have not worked with gRPC or Rust, and my experience is below the 8 years you ask for.';
    const kinds = findProblems(assembleDraft(out, facts, job, JOB_TEXT, opts), ctx).map((p) => p.kind);
    expect(kinds).toEqual(expect.arrayContaining(['weak_opener', 'first_person', 'duplicate', 'self_undermining']));
  });

  it('reads the whole resume for job keywords, education and certifications included', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    const evidenced = [
      { id: 'R90', text: 'Degree in computer science', conceptKey: 'computer-science-degree', importance: 'required' as const, share: 8, refs: ['D1'] },
      { id: 'R91', text: 'Haskell', conceptKey: 'haskell', importance: 'required' as const, share: 8, refs: ['E1'] },
    ];
    expect(missingKeywords(draft, { ...ctx, evidenced }).map((m) => m.id)).toEqual(['R91']);
  });

  it('splits sentences without losing text at decimals, initials or abbreviations', () => {
    const text = 'I am applying for the role on CitiFTP. For the past 1.5 years I have run CI/CD (e.g. Jenkins). I hold a B.E. Computer Engineering degree and 2.3M events/day matter. Thanks!';
    const parts = splitSentences(text);
    expect(parts.join('')).toBe(text);
    expect(parts.map((p) => p.trim())).toEqual([
      'I am applying for the role on CitiFTP.',
      'For the past 1.5 years I have run CI/CD (e.g. Jenkins).',
      'I hold a B.E. Computer Engineering degree and 2.3M events/day matter.',
      'Thanks!',
    ]);
  });

  it('removes only the offending sentence from a letter paragraph, leaving the rest intact', () => {
    const out = output();
    out.coverLetter.paragraphs[0] = 'I am applying for the Senior Backend Engineer role at Northstar. I cut costs by 47% at a former employer. For 9.5 years I have built Go services, including a B.E. style capstone.';
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    enforce(draft, ctx);
    expect(draft.cover.paragraphs[0]).toBe('I am applying for the Senior Backend Engineer role at Northstar. For 9.5 years I have built Go services, including a B.E. style capstone.');
  });
});

describe('shortlisting checks', () => {
  const kinds = (draft: ReturnType<typeof assembleDraft>, c: CheckContext = ctx): string[] => findProblems(draft, c).map((p) => `${p.kind}@${p.location}`);

  it('finds the posting title’s core words, leaving out codes, teams and seniority', () => {
    expect(titleCoreWords('DevOps Intmd Analyst (C11) - CitiFTP')).toEqual(['devops', 'analyst']);
    expect(titleCoreWords('Senior Backend Engineer, Shipment Platform')).toEqual(['backend', 'engineer']);
    expect(titleCoreWords('Sr. Software Engineer II')).toEqual(['software', 'engineer']);
    expect(titleCoreWords('Intermediate Software Engineer')).toEqual(['software', 'engineer']);
  });

  it('asks for the title in the top third and the letter’s opening, and for a closing call to action', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    expect(kinds(draft).filter((k) => k.startsWith('title_missing'))).toEqual([]);
    draft.resume.header.headline = 'Platform Developer | Go, Kafka';
    const summary = draft.resume.sections.find((s) => s.id === 'summary');
    if (summary?.type !== 'paragraph') throw new Error('summary');
    summary.text = 'Developer with nine years building distributed systems in Go.';
    draft.cover.paragraphs[0] = 'Your shipment platform team needs someone who has run Kafka at scale.';
    draft.cover.paragraphs[draft.cover.paragraphs.length - 1] = 'Thank you for reading.';
    expect(kinds(draft)).toEqual(expect.arrayContaining(['title_missing@resume.summary', 'title_missing@cover.p1', `no_call_to_action@cover.p${draft.cover.paragraphs.length}`]));
    draft.cover.paragraphs[draft.cover.paragraphs.length - 1] = 'Could we set up a conversation about your platform?';
    expect(kinds(draft).filter((k) => k.startsWith('no_call_to_action'))).toEqual([]);
  });

  it('flags machine-sounding filler, overused verbs and repeated openers, but not words the posting itself uses', () => {
    const out = output();
    const e1 = out.resume.experience.find((e) => e.ref === 'E1')!;
    e1.bullets[0]!.text = 'Leveraged Go to cut checkout latency by 38%';
    e1.bullets[1]!.text = `Spearheaded ${e1.bullets[1]!.text.charAt(0).toLowerCase()}${e1.bullets[1]!.text.slice(1)}`;
    e1.bullets[2]!.text = `Spearheaded ${e1.bullets[2]!.text.charAt(0).toLowerCase()}${e1.bullets[2]!.text.slice(1)}`;
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const found = kinds(draft);
    expect(found).toContain('ai_tell@resume.exp.E1.b1');
    expect(found).toContain('ai_tell@resume.exp.E1.b3');
    expect(found).not.toContain('ai_tell@resume.exp.E1.b2');
    expect(found).toContain('repeated_opener@resume.exp.E1.b3');
    expect(kinds(draft, { ...ctx, jobText: `${JOB_TEXT}\nYou will leverage our platform.` })).not.toContain('ai_tell@resume.exp.E1.b1');
  });

  it('flags a letter that keeps starting sentences with “I”', () => {
    const draft = assembleDraft(output(), facts, job, JOB_TEXT, opts);
    draft.cover.paragraphs = ['I build backends. I ship Go. I run Kafka.', 'I like data. I own on-call. I write tests.', 'I would welcome a conversation about your platform.'];
    expect(kinds(draft)).toContain('i_heavy@cover');
  });

  it('accepts a skill written with its acronym when either form is in the profile', () => {
    expect(isAcronymOf('CI/CD', 'Continuous Integration/Continuous Delivery')).toBe(true);
    expect(isAcronymOf('AWS', 'Amazon Web Services')).toBe(true);
    expect(isAcronymOf('K8s', 'Kubernetes')).toBe(false);
    const out = output();
    out.resume.skillGroups[0]!.skills.push('Amazon Web Services (AWS)', 'Site Reliability Engineering (SRE)');
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    enforce(draft, ctx);
    const items = draft.resume.sections.flatMap((s) => (s.type === 'groups' ? s.groups.flatMap((g) => g.items) : []));
    expect(items).toContain('Amazon Web Services (AWS)');
    // Neither form of SRE is in this profile, so it still goes.
    expect(items).not.toContain('Site Reliability Engineering (SRE)');
  });

  it('finishes with no em dashes anywhere, the profile’s own titles included, and bullets ending alike', () => {
    const withDash = structuredClone(facts);
    withDash.experience[0]!.title = 'Senior Software Engineer — Platform';
    const out = output();
    out.resume.summary = `${out.resume.summary} Calm under pressure — and precise.`;
    out.resume.experience[0]!.bullets[0]!.text = `${out.resume.experience[0]!.bullets[0]!.text.replace(/\.$/, '')}.`;
    const draft = assembleDraft(out, withDash, job, JOB_TEXT, opts);
    expect(kinds(draft, { ...ctx, facts: withDash })).toContain('em_dash@resume.summary');
    const { emDashes } = finishDraft(draft);
    expect(emDashes).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify([draft.resume, draft.cover])).not.toMatch(/\u2014/);
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('experience');
    expect(exp.entries[0]!.heading).toBe('Senior Software Engineer, Platform');
    const ends = new Set(exp.entries.flatMap((e) => e.bullets.map((b) => b.endsWith('.'))));
    expect(ends.size).toBe(1);
  });

  it('puts keyword and title notes first and groups wording notes, so the cap never drops them', () => {
    const out = output();
    for (const e of out.resume.experience) for (const b of e.bullets) b.text = `${b.text.replace(/\.$/, '')} — seamlessly`;
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    draft.resume.header.headline = 'Platform Developer';
    const summary = draft.resume.sections.find((s) => s.id === 'summary');
    if (summary?.type !== 'paragraph') throw new Error('summary');
    summary.text = 'Developer with nine years building distributed systems in Go.';
    const notes = editorNotes(draft, ctx);
    expect(notes[0]).toMatch(/^resume\.summary: The posting’s title/);
    expect(notes.filter((n) => n.startsWith('Em dashes at'))).toHaveLength(1);
    expect(notes.filter((n) => n.startsWith('Machine-sounding wording'))).toHaveLength(1);
    expect(notes.length).toBeLessThanOrEqual(30);
  });
});

describe('evidence the pipeline has earned stays on the page', () => {
  const evidenced = [
    { id: 'R12', text: 'Mentoring junior engineers', conceptKey: 'mentoring', importance: 'required' as const, share: 8, refs: ['E1.4'] },
    { id: 'R3', text: 'Kafka', conceptKey: 'kafka', importance: 'required' as const, share: 10, refs: ['E1.1', 'E1.2'] },
  ];
  const proofCtx: CheckContext = { ...ctx, evidenced };
  const base = (): ReturnType<typeof assembleDraft> => assembleDraft(output(), facts, job, JOB_TEXT, opts);
  const finding = (location: string, kind: string, replacement: string | null) => ({ location, kind, severity: 'should_fix', problem: 'x', replacement });

  it('knows which line is the only described proof of a requirement', () => {
    const draft = base();
    expect(soleProofsLost(draft, proofCtx, 'resume.exp.E1.b5', null).map((r) => r.id)).toEqual(['R12']);
    // Kafka is told in two bullets, so losing one loses nothing.
    expect(soleProofsLost(draft, proofCtx, 'resume.exp.E1.b1', null)).toEqual([]);
    // A rewrite that keeps the term loses nothing either.
    expect(soleProofsLost(draft, proofCtx, 'resume.exp.E1.b5', 'Mentored 3 engineers; two were promoted within 18 months.')).toEqual([]);
  });

  it('refuses a wording edit that would drop a must-have’s only proof, but always applies a finding about truth', () => {
    const draft = base();
    const style = finding('resume.exp.E1.b5', 'weak_bullet', 'Coached 3 junior engineers; two were promoted within 18 months.');
    const { kept, refused } = guardAuditEdits(draft, proofCtx, [style]);
    expect(kept).toEqual([]);
    expect(refused[0]!.protects).toEqual(['Mentoring junior engineers']);
    const truth = finding('resume.exp.E1.b5', 'unsupported_claim', 'Mentored engineers.');
    expect(guardAuditEdits(draft, proofCtx, [truth])).toMatchObject({ kept: [truth], refused: [] });
  });

  it('lets one of two lines carrying the same proof go, never both', () => {
    const draft = base();
    const both = [finding('resume.exp.E1.b1', 'weak_bullet', null), finding('resume.exp.E1.b2', 'generic_language', 'Moved the order system to Go microservices.')];
    const { kept, refused } = guardAuditEdits(draft, proofCtx, both);
    expect(kept).toHaveLength(1);
    expect(refused.map((r) => r.protects)).toEqual([['Kafka']]);
  });

  it('turns a fact-check deletion of a sole proof into the person’s own cited words', () => {
    const draft = base();
    const at = listDraft(draft).find((i) => i.text.startsWith('Mentored'))!.location;
    const { kept, restored } = guardAuditEdits(draft, proofCtx, [finding(at, 'unsupported_claim', null)]);
    expect(restored).toEqual([at]);
    expect(kept[0]!.replacement).toBe(facts.experience[0]!.highlights.find((h) => h.id === 'E1.4')!.text);
    // A rewrite about truth is the auditor's to make, and is applied as written.
    const rewrite = finding(at, 'embellishment', 'Supported three junior engineers.');
    expect(guardAuditEdits(draft, proofCtx, [rewrite]).kept).toEqual([rewrite]);
  });

  it('does not take “good” or “goals” as proof of Go', () => {
    const draft = base();
    const goCtx: CheckContext = { ...ctx, evidenced: [{ id: 'R2', text: 'Go', conceptKey: 'go', importance: 'required', share: 10, refs: ['E1.1'] }] };
    const goLines = listDraft(draft).filter((i) => /^resume\.(exp|proj)\./.test(i.location) && /\bGo\b/.test(i.text));
    expect(goLines.length).toBe(2);
    // Remove one Go line: the other still proves it. Then make the other one say "good goals" instead.
    applyEdits(draft, [{ location: goLines[1]!.location, replacement: 'Set good goals for a library of route solvers.' }]);
    expect(soleProofsLost(draft, goCtx, goLines[0]!.location, null).map((r) => r.id)).toEqual(['R2']);
  });

  it('puts the person’s own words back when a sole proof fails a check, instead of deleting it', () => {
    const out = output();
    const e1 = out.resume.experience.find((e) => e.ref === 'E1')!;
    const mentoring = e1.bullets.find((b) => b.sourceRefs.includes('E1.4'))!;
    mentoring.text = 'Mentored 11 junior engineers; all were promoted within 18 months.';
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const fixes = enforce(draft, proofCtx);
    const text = listDraft(draft).map((i) => i.text);
    expect(text).toContain(facts.experience[0]!.highlights.find((h) => h.id === 'E1.4')!.text);
    expect(text.join(' ')).not.toContain('Mentored 11');
    expect(fixes.find((f) => f.kind === 'unsupported_number')!.action).toBe('rewritten');
    expect(findProblems(draft, proofCtx).filter((p) => p.severity === 'must_fix')).toEqual([]);
  });

  it('still deletes it when nothing depends on it, or its citations are not real', () => {
    const out = output();
    const e1 = out.resume.experience.find((e) => e.ref === 'E1')!;
    e1.bullets.find((b) => b.sourceRefs.includes('E1.4'))!.text = 'Mentored 11 junior engineers.';
    // Without a requirement resting on it, the line simply goes.
    const plain = assembleDraft(out, facts, job, JOB_TEXT, opts);
    enforce(plain, ctx);
    const work = (d: typeof plain): string => listDraft(d).filter((i) => /^resume\.exp\./.test(i.location)).map((i) => i.text).join(' ');
    expect(work(plain)).not.toMatch(/Mentored/);
    // Citing ids that don't exist is never rescued.
    e1.bullets.find((b) => b.text.startsWith('Mentored'))!.sourceRefs = ['E9.9'];
    const bogus = assembleDraft(out, facts, job, JOB_TEXT, opts);
    enforce(bogus, proofCtx);
    expect(work(bogus)).not.toMatch(/Mentored/);
  });

  it('keeps enforcing until nothing must-fix is left, through renumbering', () => {
    const out = output();
    const e1 = out.resume.experience.find((e) => e.ref === 'E1')!;
    e1.bullets.push({ text: 'Saved $4M in annual vendor costs.', sourceRefs: ['E1.1'], addresses: [], relevance: 2 });
    e1.bullets.unshift({ text: 'Grew revenue 250% for [Company Name].', sourceRefs: ['E1.2'], addresses: [], relevance: 2 });
    out.resume.skillGroups[0]!.skills.push('Haskell');
    const draft = assembleDraft(out, facts, job, JOB_TEXT, opts);
    const { fixes, stuck } = enforceUntilClean(draft, proofCtx);
    expect(stuck).toEqual([]);
    expect(fixes.length).toBeGreaterThanOrEqual(3);
    const text = listDraft(draft).map((i) => i.text).join('\n');
    expect(text).not.toMatch(/\$4M|250%|Haskell|Company Name/);
    // Kafka and mentoring are still shown in described work.
    expect(text).toMatch(/Kafka/);
    expect(text).toMatch(/Mentored 3/);
  });

  it('asks the revision pass to back up, or narrow, the lines a skeptic doubted', () => {
    const draft = base();
    const gap = { requirements: [] } as unknown as Parameters<typeof strengthenPrompt>[4];
    const profile = { facts, confirmations: [], computed: { totalYearsExperience: 9.8 } } as unknown as Parameters<typeof strengthenPrompt>[5];
    const doubts = [{ quote: 'Partnered with product and operations stakeholders', concern: 'No sign of what was built.', serious: true }];
    const prompt = strengthenPrompt(draft, [], [], job, gap, profile, { maxBulletChars: 200 }, doubts);
    expect(prompt).toContain('suspects are inflated');
    expect(prompt).toContain('"location":"resume.exp.E1.b4"');
    expect(prompt).not.toContain('suspects are inflated:\n<answers>\n[]');
    expect(strengthenPrompt(draft, [], [], job, gap, profile, { maxBulletChars: 200 })).not.toContain('suspects are inflated');
  });
});

describe('the seven-second skim', () => {
  const evidenced = [
    // Working style and legal status are real requirements, but a skim of the page should meet tools first.
    { id: 'R12', text: 'Mentor engineers', conceptKey: 'mentoring', importance: 'required' as const, share: 30, refs: ['E1.4'] },
    { id: 'R8', text: 'Authorized to work in the United States', conceptKey: 'us-work-authorization', importance: 'required' as const, share: 40, refs: ['U1'] },
    { id: 'R7', text: 'Observability tooling', conceptKey: 'opentelemetry', importance: 'required' as const, share: 20, refs: ['E1.3'] },
    { id: 'R3', text: 'Kafka', conceptKey: 'kafka', importance: 'required' as const, share: 10, refs: ['E1.1'] },
  ];
  const skimCtx: CheckContext = { ...ctx, evidenced };
  const base = (): ReturnType<typeof assembleDraft> => assembleDraft(output(), facts, job, JOB_TEXT, opts);
  const entry = (draft: ReturnType<typeof base>, id: string) => {
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    return exp.entries.find((e) => e.id === id)!;
  };
  const flat = (draft: ReturnType<typeof base>) => {
    for (const k of Object.keys(draft.meta)) draft.meta[k]!.relevance = 2;
    return draft;
  };

  it('puts the line carrying the heaviest must-have tool first among lines the writer rated alike', () => {
    const draft = flat(base());
    const tracing = entry(draft, 'E1').bullets.find((b) => b.includes('OpenTelemetry'))!;
    orderBullets(draft, mustHaveWeight(skimCtx));
    expect(entry(draft, 'E1').bullets[0]).toBe(tracing);
    // Mentoring weighs more in the posting, but it is not what the skim should meet first.
    expect(entry(draft, 'E1').bullets[0]).not.toMatch(/^Mentored/);
    // The writer's own rating still comes first.
    const again = flat(base());
    again.meta['resume.exp.E1.b4']!.relevance = 3;
    const rated = entry(again, 'E1').bullets[3]!;
    orderBullets(again, mustHaveWeight(skimCtx));
    expect(entry(again, 'E1').bullets[0]).toBe(rated);
  });

  it('leads the skills list with the heaviest tools, adding and dropping nothing', () => {
    const draft = base();
    const before = draft.resume.sections.find((s) => s.id === 'skills');
    if (before?.type !== 'groups') throw new Error('fixture');
    const all = before.groups.flatMap((g) => g.items).sort();
    orderSkills(draft, mustHaveWeight(skimCtx));
    const after = draft.resume.sections.find((s) => s.id === 'skills');
    if (after?.type !== 'groups') throw new Error('fixture');
    expect(after.groups[0]!.items[0]).toBe('OpenTelemetry');
    expect(after.groups.at(-1)!.items).toContain('Mentoring');
    expect(after.groups.flatMap((g) => g.items).sort()).toEqual(all);
  });

  it('asks for the heaviest must-have tools at the top of the page, never legal status', () => {
    const draft = base();
    draft.resume.header.headline = 'Senior Backend Engineer';
    applyEdits(draft, [{ location: 'resume.summary', replacement: 'Backend engineer who ships reliable services for logistics teams.' }]);
    expect(topThirdGaps(draft, skimCtx).map((r) => r.id)).toEqual(['R7', 'R3']);
    expect(editorNotes(draft, skimCtx).join('\n')).toMatch(/Top of the page: .*“Observability tooling”/);
    expect(editorNotes(draft, skimCtx).join('\n')).not.toMatch(/Top of the page: .*Authorized/);
    applyEdits(draft, [{ location: 'resume.summary', replacement: 'Backend engineer who runs Kafka pipelines traced with OpenTelemetry.' }]);
    expect(topThirdGaps(draft, skimCtx)).toEqual([]);
  });
});

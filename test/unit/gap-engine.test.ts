import { describe, expect, it } from 'vitest';
import type { NormalizedRequirement, Requirement, RequirementAssessment } from '../../src/shared/job.ts';
import type { Confirmation } from '../../src/shared/profile.ts';
import { computeGap, type FittingAnswer, type GapInput } from '../../src/server/gap/engine.ts';
import { normalizeRequirements, yearsStated } from '../../src/server/gap/normalize.ts';
import { termIndex } from '../../src/server/text/concepts.ts';

let seq = 0;
function req(partial: Partial<Requirement> & { conceptKey: string }): Requirement {
  seq++;
  return {
    id: partial.id ?? `R${seq}`,
    text: partial.text ?? `Experience with ${partial.conceptKey}`,
    sourceQuote: partial.sourceQuote ?? partial.conceptKey,
    category: partial.category ?? 'technical_skill',
    importance: partial.importance ?? 'required',
    hardPrerequisite: partial.hardPrerequisite ?? false,
    conceptKey: partial.conceptKey,
    group: partial.group ?? null,
    yearsRequired: partial.yearsRequired ?? null,
    emphasis: partial.emphasis ?? 1,
  };
}

function norm(r: Requirement): NormalizedRequirement {
  return { ...r, mergedFrom: [], userEdited: false };
}

function assess(r: Requirement, status: RequirementAssessment['status'], extra: Partial<RequirementAssessment> = {}): RequirementAssessment {
  return {
    requirementId: r.id,
    status,
    // Real assessments cite the evidence that shows a requirement met or (for contradicted) positively unmet.
    evidenceRefs: extra.evidenceRefs ?? (status === 'demonstrated' || status === 'contradicted' ? ['E1.1'] : []),
    evidenceSummary: extra.evidenceSummary ?? `${status} evidence`,
    candidateYears: extra.candidateYears ?? null,
    clarifyingQuestion: extra.clarifyingQuestion ?? null,
  };
}

function run(pairs: Array<[Requirement, RequirementAssessment['status'], Partial<RequirementAssessment>?]>, opts: Partial<GapInput> = {}) {
  return computeGap({
    requirements: pairs.map(([r]) => norm(r)),
    assessments: pairs.map(([r, s, extra]) => assess(r, s, extra)),
    confirmations: [],
    answers: [],
    validRefs: new Set(['E1', 'E1.1', 'E1.2', 'P1', 'U1']),
    totalYearsExperience: 8,
    threshold: 30,
    now: new Date('2026-01-01T00:00:00Z'),
    ...opts,
  });
}

const answer = (r: Requirement, a: FittingAnswer['answer'], years: number | null = null): FittingAnswer => ({
  requirementId: r.id,
  answer: a,
  years,
  details: null,
  answeredAt: '2026-01-01T00:00:00Z',
});

describe('weighted gap formula', () => {
  it('scores 0% and strong when every requirement is demonstrated', () => {
    const g = run([
      [req({ conceptKey: 'python' }), 'demonstrated'],
      [req({ conceptKey: 'go' }), 'demonstrated'],
    ]);
    expect(g.score).toBe(0);
    expect(g.band).toBe('strong');
    expect(g.decision).toBe('eligible');
    expect(g.canGenerate).toBe(true);
    expect(g.coverage).toBe(100);
    expect(g.confidence).toBe('high');
  });

  it('applies G = 100 × Σwg / Σw with importance weights', () => {
    // required technical (w=3) met, preferred technical (w=1.25) not met
    const g = run([
      [req({ conceptKey: 'python' }), 'demonstrated'],
      [req({ conceptKey: 'rust', importance: 'preferred' }), 'contradicted'],
    ]);
    expect(g.scoreExact).toBeCloseTo((100 * 1.25) / 4.25, 1);
    expect(g.score).toBe(29);
    const rust = g.requirements.find((r) => r.conceptKey === 'rust')!;
    expect(rust.share).toBeCloseTo(29.4, 1);
    expect(rust.contribution).toBeCloseTo(29.4, 1);
  });

  it('does not treat a licence and a bonus skill as equivalent', () => {
    const licence = run([
      [req({ conceptKey: 'cpa-licence', category: 'mandatory_qualification' }), 'contradicted'],
      [req({ conceptKey: 'excel', importance: 'bonus' }), 'demonstrated'],
    ]);
    const bonus = run([
      [req({ conceptKey: 'cpa-licence', category: 'mandatory_qualification' }), 'demonstrated'],
      [req({ conceptKey: 'excel', importance: 'bonus' }), 'contradicted'],
    ]);
    expect(licence.score).toBeGreaterThan(80);
    expect(bonus.score).toBeLessThan(15);
  });
});

describe('unknown and unverified requirements', () => {
  it('treats unknowns as uncertain, not missing: midpoint with a full range', () => {
    const kafka = req({ conceptKey: 'kafka' });
    const g = run([
      [req({ conceptKey: 'python' }), 'demonstrated'],
      [kafka, 'unknown'],
    ]);
    const k = g.requirements.find((r) => r.requirementId === kafka.id)!;
    expect(k.status).toBe('unknown');
    expect(k.shortfall).toEqual({ min: 0, central: 0.5, max: 1 });
    expect(g.score).toBe(25);
    expect(g.range).toEqual({ min: 0, max: 50 });
    expect(g.coverage).toBe(50);
    expect(g.buckets.unverified).toContain(kafka.id);
    expect(g.buckets.confirmedGaps).not.toContain(kafka.id);
  });

  it('a 15% score from thin evidence reports lower confidence than one from solid evidence', () => {
    const thin = run([
      [req({ conceptKey: 'a' }), 'unknown'],
      [req({ conceptKey: 'b' }), 'demonstrated'],
      [req({ conceptKey: 'c' }), 'inferred'],
      [req({ conceptKey: 'd' }), 'inferred'],
    ]);
    const solid = run([
      [req({ conceptKey: 'e' }), 'demonstrated'],
      [req({ conceptKey: 'f' }), 'demonstrated'],
      [req({ conceptKey: 'g' }), 'partial'],
      [req({ conceptKey: 'h' }), 'demonstrated'],
    ]);
    expect(thin.coverage).toBeLessThan(solid.coverage);
    expect(thin.confidence).not.toBe('high');
    expect(solid.confidence).toBe('high');
  });

  it('downgrades "demonstrated" with no verifiable evidence to inferred', () => {
    const r = req({ conceptKey: 'terraform' });
    const g = run([[r, 'demonstrated', { evidenceRefs: ['E9.9'] }]]);
    const s = g.requirements[0]!;
    expect(s.status).toBe('inferred');
    expect(s.statusSource).toBe('rule');
    expect(s.evidenceRefs).toEqual([]);
  });

  it('asks before deciding when coverage is low and answers could cross the threshold', () => {
    const g = run([
      [req({ conceptKey: 'a' }), 'unknown'],
      [req({ conceptKey: 'b' }), 'unknown'],
      [req({ conceptKey: 'c' }), 'demonstrated'],
      [req({ conceptKey: 'd' }), 'unknown'],
      [req({ conceptKey: 'e' }), 'demonstrated'],
    ]);
    expect(g.score).toBe(30);
    expect(g.coverage).toBe(40);
    expect(g.decision).toBe('needs_clarification');
    expect(g.canGenerate).toBe(false);
    expect(g.clarifications.length).toBeGreaterThan(0);
  });
});

describe('threshold decisions', () => {
  const tenWith = (missing: number) =>
    Array.from({ length: 10 }, (_, i) => [req({ conceptKey: `skill-${i}` }), i < missing ? 'contradicted' : 'demonstrated'] as [Requirement, RequirementAssessment['status']]);

  it('treats exactly the threshold as eligible ("at the limit")', () => {
    const g = run(tenWith(3));
    expect(g.score).toBe(30);
    expect(g.band).toBe('at_limit');
    expect(g.decision).toBe('eligible');
  });

  it('blocks above the threshold ("out of stock")', () => {
    const g = run(tenWith(4));
    expect(g.score).toBe(40);
    expect(g.band).toBe('outside');
    expect(g.decision).toBe('out_of_stock');
    expect(g.canGenerate).toBe(false);
  });

  it('respects a configured threshold', () => {
    const g = run(tenWith(4), { threshold: 40 });
    expect(g.decision).toBe('eligible');
    expect(g.band).toBe('at_limit');
  });

  it('classifies 12% strong and 24% stretch at the default threshold', () => {
    // 25 equal requirements: 3 missing = 12%, 6 missing = 24%
    const make = (missing: number) =>
      Array.from({ length: 25 }, (_, i) => [req({ conceptKey: `k-${missing}-${i}` }), i < missing ? 'contradicted' : 'demonstrated'] as [Requirement, RequirementAssessment['status']]);
    expect(run(make(3)).band).toBe('strong');
    expect(run(make(6)).band).toBe('stretch');
  });

  it('gates on the rounded score that is displayed', () => {
    // 3 / (3 + 3×1.15 + 2.5 + 1) = 30.15% → shown as 30% → eligible at the limit
    const at = run([
      [req({ conceptKey: 'x' }), 'contradicted'],
      [req({ conceptKey: 'y', emphasis: 2 }), 'demonstrated'],
      [req({ conceptKey: 'v', category: 'certification_education' }), 'demonstrated'],
      [req({ conceptKey: 'z', importance: 'preferred', category: 'certification_education' }), 'demonstrated'],
    ]);
    expect(at.scoreExact).toBeGreaterThan(30);
    expect(at.score).toBe(30);
    expect(at.decision).toBe('eligible');
    expect(at.band).toBe('at_limit');
    // 3 / (3 + 3 + 2 + 1.25 + 0.5) = 30.77% → shown as 31% → out of stock
    const over = run([
      [req({ conceptKey: 'x2' }), 'contradicted'],
      [req({ conceptKey: 'y2' }), 'demonstrated'],
      [req({ conceptKey: 'v2', category: 'domain_knowledge' }), 'demonstrated'],
      [req({ conceptKey: 'z2', importance: 'preferred' }), 'demonstrated'],
      [req({ conceptKey: 'u2', importance: 'bonus' }), 'demonstrated'],
    ]);
    expect(over.score).toBe(31);
    expect(over.decision).toBe('out_of_stock');
  });

  it('returns insufficient_data when there are no requirements', () => {
    const g = run([]);
    expect(g.decision).toBe('insufficient_data');
    expect(g.canGenerate).toBe(false);
  });
});

describe('mandatory prerequisites', () => {
  it('blocks a denied prerequisite even when the aggregate score is low', () => {
    const licence = req({ conceptKey: 'rn-licence', category: 'mandatory_qualification', hardPrerequisite: true });
    const items: Array<[Requirement, RequirementAssessment['status']]> = [[licence, 'unknown']];
    for (let i = 0; i < 12; i++) items.push([req({ conceptKey: `care-${i}` }), 'demonstrated']);
    const before = run(items);
    expect(before.decision).toBe('needs_clarification');
    expect(before.clarifications[0]!.reason).toBe('hard_prerequisite');

    const denied = run(items, { answers: [answer(licence, 'no')] });
    expect(denied.score).toBeLessThan(30);
    expect(denied.decision).toBe('blocked_prerequisite');
    expect(denied.canGenerate).toBe(false);
    expect(denied.buckets.confirmedGaps).toContain(licence.id);

    const confirmed = run(items, { answers: [answer(licence, 'yes')] });
    expect(confirmed.decision).toBe('eligible');

    const skipped = run(items, { answers: [answer(licence, 'skip')] });
    expect(skipped.decision).toBe('eligible');
    expect(skipped.decisionReason).toMatch(/haven't confirmed/);
  });

  it('blocks when the evidence contradicts a prerequisite', () => {
    const phd = req({ conceptKey: 'phd', category: 'certification_education', hardPrerequisite: true });
    const g = run([
      [phd, 'contradicted'],
      [req({ conceptKey: 'stats' }), 'demonstrated'],
    ]);
    expect(g.decision).toBe('blocked_prerequisite');
  });
});

describe('deduplication and overlap', () => {
  it('merges repeated mentions of the same concept instead of double-counting', () => {
    const merged = normalizeRequirements([
      req({ id: 'R1', conceptKey: 'Kubernetes', text: 'Kubernetes experience' }),
      req({ id: 'R2', conceptKey: 'k8s', text: 'Deploy to k8s', importance: 'preferred' }),
      req({ id: 'R3', conceptKey: 'python' }),
    ]);
    expect(merged).toHaveLength(2);
    const k = merged.find((m) => m.conceptKey === 'kubernetes')!;
    expect(k.mergedFrom).toEqual(['R2']);
    expect(k.importance).toBe('required');
    expect(k.emphasis).toBe(2);
  });

  it('caps the combined weight of overlapping requirements in a group', () => {
    const g = run([
      [req({ conceptKey: 'aws-lambda', group: 'aws' }), 'contradicted'],
      [req({ conceptKey: 'aws-s3', group: 'aws' }), 'contradicted'],
      [req({ conceptKey: 'aws-iam', group: 'aws' }), 'contradicted'],
      [req({ conceptKey: 'python' }), 'demonstrated'],
    ]);
    // Without the cap: 9/12 = 75%. With cap (1.5 × 3 = 4.5): 4.5/7.5 = 60%.
    expect(g.score).toBe(60);
    const lambda = g.requirements.find((r) => r.conceptKey === 'aws-lambda')!;
    expect(lambda.notes.join(' ')).toMatch(/overlapping/);
  });
});

describe('years of experience', () => {
  it('reduces credit when evidenced years fall short', () => {
    const r = req({ conceptKey: 'backend', category: 'experience', yearsRequired: 5 });
    const g = run([[r, 'demonstrated', { candidateYears: 3 }]]);
    const s = g.requirements[0]!;
    expect(s.status).toBe('partial');
    expect(s.shortfall.central).toBeCloseTo(0.4, 5);
  });

  it('never credits more relevant years than the whole career', () => {
    const r = req({ conceptKey: 'backend', category: 'experience', yearsRequired: 10 });
    const g = run([[r, 'demonstrated', { candidateYears: 12 }]], { totalYearsExperience: 4 });
    expect(g.requirements[0]!.candidateYears).toBe(4.5);
    expect(g.requirements[0]!.status).toBe('partial');
  });

  it('accepts near-misses within tolerance', () => {
    const r = req({ conceptKey: 'backend', category: 'experience', yearsRequired: 5 });
    const g = run([[r, 'demonstrated', { candidateYears: 4.5 }]]);
    expect(g.requirements[0]!.status).toBe('demonstrated');
  });
});

describe('user confirmations and answers', () => {
  const confirmation = (key: string, status: Confirmation['status']): Confirmation => ({
    id: 'U1',
    conceptKey: key,
    label: key,
    status,
    years: null,
    details: status === 'denied' ? null : 'Used it at work',
    source: 'clarification',
    createdAt: '2026-01-01T00:00:00Z',
  });

  it('applies a saved profile confirmation over the AI assessment', () => {
    const tf = req({ conceptKey: 'terraform' });
    const g = run([[tf, 'unknown']], { confirmations: [confirmation('Terraform', 'confirmed')] });
    expect(g.requirements[0]!.status).toBe('user_confirmed');
    expect(g.requirements[0]!.statusSource).toBe('user');
    expect(g.clarifications).toHaveLength(0);
  });

  it('records a denial as a confirmed gap', () => {
    const tf = req({ conceptKey: 'terraform' });
    const g = run([[tf, 'unknown']], { confirmations: [confirmation('terraform', 'denied')] });
    expect(g.buckets.confirmedGaps).toContain(tf.id);
  });

  it('offers clarifications that could bring an out-of-range role within the limit, then decides', () => {
    const unknownA = req({ conceptKey: 'graphql' });
    const unknownB = req({ conceptKey: 'redis' });
    const pairs: Array<[Requirement, RequirementAssessment['status']]> = [
      [unknownA, 'unknown'],
      [unknownB, 'unknown'],
      [req({ conceptKey: 'java' }), 'contradicted'],
      [req({ conceptKey: 'python' }), 'demonstrated'],
      [req({ conceptKey: 'sql' }), 'demonstrated'],
    ];
    const before = run(pairs);
    expect(before.score).toBe(40);
    expect(before.decision).toBe('needs_clarification');
    expect(before.clarifications.map((c) => c.reason)).toContain('could_change_decision');

    const yes = run(pairs, { answers: [answer(unknownA, 'yes'), answer(unknownB, 'yes')] });
    expect(yes.score).toBe(20);
    expect(yes.decision).toBe('eligible');

    const skipped = run(pairs, { answers: [answer(unknownA, 'skip'), answer(unknownB, 'skip')] });
    expect(skipped.decision).toBe('out_of_stock');
  });

  it('does not ask about low-impact bonus items', () => {
    const items: Array<[Requirement, RequirementAssessment['status']]> = [[req({ conceptKey: 'emoji', importance: 'bonus' }), 'unknown']];
    for (let i = 0; i < 10; i++) items.push([req({ conceptKey: `core-${i}` }), 'demonstrated']);
    const g = run(items);
    expect(g.clarifications).toHaveLength(0);
  });

  it('is deterministic for identical input', () => {
    const pairs: Array<[Requirement, RequirementAssessment['status']]> = [
      [req({ conceptKey: 'a1' }), 'partial'],
      [req({ conceptKey: 'b1', group: 'g' }), 'unknown'],
      [req({ conceptKey: 'c1', group: 'g' }), 'inferred'],
    ];
    expect(run(pairs)).toEqual(run(pairs));
  });
});

describe('gap-v2: evidence the AI can\'t back up is not credited', () => {
  const months = (y: number, m = 1): number => y * 12 + (m - 1);
  const spans = { E1: { start: months(2024, 1), end: months(2025, 12) }, E2: { start: months(2019, 1), end: months(2021, 12) } };

  it('rounds once, from the unrounded score (30.4985% is 30, not 30.5 then 31)', () => {
    const g = run([
      [req({ conceptKey: 'go' }), 'demonstrated'],
      [req({ conceptKey: 'kafka', emphasis: 3 }), 'inferred'],
      [req({ conceptKey: 'rust', importance: 'preferred', emphasis: 3 }), 'contradicted'],
    ]);
    expect(g.scoreExact).toBe(30.5);
    expect(g.score).toBe(30);
    expect(g.decision).toBe('eligible');
  });

  it('does not give full credit for a years requirement when no years are evidenced', () => {
    const r = req({ conceptKey: 'kubernetes', yearsRequired: 5 });
    const g = run([[r, 'demonstrated', { candidateYears: null, evidenceRefs: ['P1'] }]]);
    expect(g.requirements[0]!.status).toBe('inferred');
    expect(g.clarifications.map((c) => c.requirementId)).toContain(r.id);
    expect(g.clarifications[0]!.asksYears).toBe(true);
  });

  it('caps the AI\'s year count at what the cited roles actually span', () => {
    const r = req({ conceptKey: 'backend', category: 'experience', yearsRequired: 5 });
    const g = run([[r, 'demonstrated', { candidateYears: 6, evidenceRefs: ['E1.1'] }]], { roleSpans: spans, validRefs: new Set(['E1', 'E1.1']) });
    expect(g.requirements[0]!.candidateYears).toBe(2.3);
    expect(g.requirements[0]!.status).toBe('partial');
  });

  it('measures years from cited roles when the AI gives none, counting overlaps once', () => {
    const r = req({ conceptKey: 'backend', category: 'experience', yearsRequired: 4 });
    const g = run([[r, 'demonstrated', { candidateYears: null, evidenceRefs: ['E1.1', 'E2'] }]], { roleSpans: spans, validRefs: new Set(['E1.1', 'E2']) });
    expect(g.requirements[0]!.candidateYears).toBe(5);
    expect(g.requirements[0]!.status).toBe('demonstrated');
  });

  it('applies the whole-career limit to unknown and inferred items too', () => {
    const unknown = req({ conceptKey: 'leadership-years', category: 'experience', yearsRequired: 10 });
    const g = run([[unknown, 'unknown']], { totalYearsExperience: 2 });
    expect(g.requirements[0]!.shortfall.min).toBeGreaterThan(0.7);
    expect(g.score).toBeGreaterThan(70);
  });

  it('treats an uncited "contradicted" as open, and keeps a cited one', () => {
    const r = req({ conceptKey: 'phd', category: 'certification_education' });
    expect(run([[r, 'contradicted', { evidenceRefs: [] }]]).requirements[0]!.status).toBe('unknown');
    expect(run([[r, 'contradicted', { evidenceRefs: ['E1'] }]]).requirements[0]!.status).toBe('contradicted');
  });

  it('never reads work authorisation from a resume: only the person\'s answer settles it', () => {
    const auth = req({ conceptKey: 'us-work-authorization', text: 'Authorized to work in the US', category: 'mandatory_qualification', hardPrerequisite: true });
    const fromResume = run([[auth, 'demonstrated', { evidenceRefs: ['E1'] }]]);
    expect(fromResume.requirements[0]!.status).toBe('unknown');
    expect(fromResume.decision).toBe('needs_clarification');
    const fromAnswer = run([[auth, 'demonstrated', { evidenceRefs: ['U1'] }]]);
    expect(fromAnswer.requirements[0]!.status).toBe('demonstrated');
  });

  it('lets the person correct a prerequisite the analysis reads as unmet', () => {
    const lic = req({ conceptKey: 'pe-licence', category: 'mandatory_qualification', hardPrerequisite: true });
    const g = run([[lic, 'contradicted']]);
    expect(g.decision).toBe('blocked_prerequisite');
    expect(g.clarifications.map((c) => c.requirementId)).toContain(lic.id);
    expect(run([[lic, 'contradicted']], { answers: [answer(lic, 'yes')] }).decision).toBe('eligible');
  });

  it('does not credit a technology the profile never mentions, or one it only lists', () => {
    const terms = {
      all: termIndex(['Built Go services on Kafka. Skills: Go, Kafka, Terraform']),
      work: termIndex(['Built Go services on Kafka.']),
      listedOnly: new Set(['terraform']),
    };
    const g = run(
      [
        [req({ conceptKey: 'go' }), 'demonstrated'],
        [req({ conceptKey: 'grpc' }), 'demonstrated'],
        [req({ conceptKey: 'terraform' }), 'demonstrated'],
        [req({ conceptKey: 'ci-cd-pipelines', category: 'experience' }), 'demonstrated'],
      ],
      { terms },
    );
    expect(g.requirements.map((r) => r.status)).toEqual(['demonstrated', 'inferred', 'partial', 'demonstrated']);
  });

  it('keeps working-style items from diluting the role\'s substance', () => {
    const soft = Array.from({ length: 10 }, (_, i) => [req({ conceptKey: `soft-${i}`, category: 'soft_skill' }), 'demonstrated'] as [Requirement, 'demonstrated']);
    const g = run([[req({ conceptKey: 'go' }), 'contradicted'], [req({ conceptKey: 'kafka' }), 'contradicted'], ...soft]);
    const softShare = g.requirements.filter((r) => r.category === 'soft_skill').reduce((s, r) => s + r.share, 0);
    expect(softShare).toBeCloseTo(20, 0);
    expect(g.score).toBe(80);
  });

  it('keeps nice-to-haves from outweighing the must-haves', () => {
    const preferred = Array.from({ length: 8 }, (_, i) => [req({ conceptKey: `nice-${i}`, importance: 'preferred' }), 'contradicted'] as [Requirement, 'contradicted']);
    const g = run([[req({ conceptKey: 'go' }), 'demonstrated'], [req({ conceptKey: 'kafka' }), 'demonstrated'], ...preferred]);
    expect(g.score).toBe(40);
  });

  it('keeps the more cautious reading when a requirement was assessed twice', () => {
    const r = req({ conceptKey: 'go' });
    const g = computeGap({
      requirements: [norm(r)],
      assessments: [assess(r, 'demonstrated'), assess(r, 'unknown')],
      confirmations: [],
      answers: [],
      validRefs: new Set(['E1.1']),
      totalYearsExperience: 8,
      threshold: 30,
    });
    expect(g.requirements[0]!.status).toBe('unknown');
  });

  it('does not let a saved "yes" without years settle a years requirement in another job', () => {
    const r = req({ conceptKey: 'kubernetes', yearsRequired: 6 });
    const saved: Confirmation = { id: 'U1', conceptKey: 'kubernetes', label: 'Kubernetes', status: 'confirmed', years: null, details: null, source: 'clarification', createdAt: '2026-01-01T00:00:00Z' };
    const g = run([[r, 'unknown']], { confirmations: [saved] });
    expect(g.requirements[0]!.status).toBe('inferred');
    expect(g.clarifications.map((c) => c.requirementId)).toContain(r.id);
  });

  it('does not carry answers about broad concepts like "experience" between jobs', () => {
    const r = req({ conceptKey: 'experience', category: 'experience' });
    const saved: Confirmation = { id: 'U1', conceptKey: 'experience', label: 'Experience', status: 'confirmed', years: null, details: null, source: 'clarification', createdAt: '2026-01-01T00:00:00Z' };
    expect(run([[r, 'unknown']], { confirmations: [saved] }).requirements[0]!.status).toBe('unknown');
  });
});

describe('gap-v3: a saved “no” about years stays about those years', () => {
  const denial = (label: string, conceptKey: string): Confirmation => ({ id: 'U1', conceptKey, label, status: 'denied', years: null, details: null, source: 'clarification', createdAt: '' });

  it('does not carry “no” to 2-4 years of DevOps over to a job asking for one year', () => {
    const r = req({ conceptKey: 'devops-experience', text: 'At least 1 year of DevOps', category: 'experience', yearsRequired: 1 });
    const out = run([[r, 'demonstrated', { candidateYears: 1.8 }]], { totalYearsExperience: 1.8, confirmations: [denial('2-4 years of hands-on experience in DevOps', 'devops-experience')] });
    expect(out.requirements[0]).toMatchObject({ status: 'demonstrated', shortfall: { central: 0 } });
    expect(out.score).toBe(0);
    expect(out.decision).toBe('eligible');
  });

  it('does not treat “no” to some number of years as “no” to the skill itself', () => {
    const r = req({ conceptKey: 'kubernetes', text: 'Kubernetes' });
    const out = run([[r, 'demonstrated']], { confirmations: [denial('5+ years of Kubernetes', 'kubernetes')] });
    expect(out.requirements[0]!.status).toBe('demonstrated');
  });

  it('still lets the dates decide when they fall short', () => {
    const r = req({ conceptKey: 'devops-experience', text: 'At least 4 years of DevOps', category: 'experience', yearsRequired: 4 });
    const out = run([[r, 'demonstrated', { candidateYears: 1.8 }]], { totalYearsExperience: 1.8, confirmations: [denial('2-4 years of hands-on experience in DevOps', 'devops-experience')] });
    expect(out.requirements[0]!.status).toBe('partial');
    expect(out.requirements[0]!.shortfall.central).toBeGreaterThan(0.5);
  });

  it('keeps a plain “no” about a skill, and the person’s “no” given for this very job', () => {
    const r = req({ conceptKey: 'azure', text: 'Azure' });
    expect(run([[r, 'unknown']], { confirmations: [denial('Native cloud experience with Azure', 'azure')] }).requirements[0]!.status).toBe('user_denied');
    // A plain "no" is still a "no" when another job asks for years of it.
    const threeYears = req({ conceptKey: 'azure', text: '3+ years of Azure', yearsRequired: 3 });
    expect(run([[threeYears, 'unknown']], { confirmations: [denial('Native cloud experience with Azure', 'azure')] }).requirements[0]!.status).toBe('user_denied');
    const years = req({ conceptKey: 'devops-experience', text: 'At least 1 year of DevOps', category: 'experience', yearsRequired: 1 });
    const out = run([[years, 'demonstrated', { candidateYears: 1.8 }]], { totalYearsExperience: 1.8, answers: [answer(years, 'no')] });
    expect(out.requirements[0]!.status).toBe('user_denied');
  });
});

describe('gap-v2: requirement extraction safety nets', () => {
  it('recovers a year count the extraction missed, but not for alternatives', () => {
    const [go, deg] = normalizeRequirements([
      req({ conceptKey: 'go', text: 'Go', sourceQuote: '5+ years of production Go' }),
      req({ conceptKey: 'degree-cs', category: 'experience', sourceQuote: 'BS in CS or 4 years of equivalent experience' }),
    ]);
    expect(go!.yearsRequired).toBe(5);
    expect(deg!.yearsRequired).toBeNull();
    expect(yearsStated('at least five years in finance')).toBe(5);
    expect(yearsStated('3-5 yrs')).toBe(3);
  });

  it('marks required work authorisation as a hard prerequisite, and never a nice-to-have', () => {
    const [auth, clearance] = normalizeRequirements([
      req({ conceptKey: 'work-auth', category: 'other', text: 'Must be authorized to work in the UK', sourceQuote: 'must be authorized to work in the UK' }),
      req({ conceptKey: 'clearance', importance: 'preferred', hardPrerequisite: true, sourceQuote: 'Active Secret clearance is a plus' }),
    ]);
    expect(auth!.hardPrerequisite).toBe(true);
    expect(auth!.category).toBe('mandatory_qualification');
    expect(clearance!.hardPrerequisite).toBe(false);
  });
});

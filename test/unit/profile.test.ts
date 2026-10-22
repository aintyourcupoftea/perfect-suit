import { describe, expect, it } from 'vitest';
import type { Confirmation, ProfileFacts } from '../../src/shared/profile.ts';
import { normalizeConfirmations, upgradeFacts } from '../../src/server/profile/service.ts';
import { changedRefs, computeProfile, dropDanglingRefs, sanitizeFacts, verifyFacts } from '../../src/server/profile/verify.ts';
import { normalizeConceptKey } from '../../src/server/text/concepts.ts';
import { RESUME_TEXT } from '../fixtures/build.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

const facts = (): ProfileFacts => structuredClone(aiFixture('profile-extract') as ProfileFacts);
const now = new Date('2026-10-21T12:00:00Z');

describe('profile verification', () => {
  it('verifies a faithful extraction against the resume', () => {
    const v = verifyFacts(facts(), RESUME_TEXT, { now });
    expect(v.unverified).toEqual([]);
    expect(v.dateIssues).toEqual([]);
    expect(v.verifiedRatio).toBe(1);
  });

  it('flags invented bullets, metrics and impossible dates', () => {
    const f = facts();
    f.experience[0]!.highlights.push({ id: 'E1.9', text: 'Single-handedly rebuilt the billing system for 200 customers.', skills: [], metrics: ['200 customers'] });
    f.experience[1]!.highlights[0]!.metrics.push('$400M');
    f.experience[2]!.start = { text: 'Jan 2031', year: 2031, month: 1 };
    const v = verifyFacts(f, RESUME_TEXT, { now });
    expect(v.unverified.map((u) => u.ref)).toContain('E1.9');
    expect(v.unverified.some((u) => u.field === 'metrics' && u.message.includes('$400M'))).toBe(true);
    expect(v.dateIssues.map((d) => d.ref)).toContain('E3');
  });

  it('trusts items the user edited themselves', () => {
    const before = facts();
    const after = facts();
    after.experience[0]!.highlights[0]!.text = 'Led 4 engineers through a monolith-to-microservices migration (my wording).';
    const edited = changedRefs(before, after);
    expect([...edited]).toEqual(['E1.1']);
    expect(verifyFacts(after, RESUME_TEXT, { now, userEditedRefs: edited }).unverified).toEqual([]);
  });

  it('computes career length from dates, merging overlapping roles', () => {
    const f = facts();
    const c = computeProfile(f, [], now);
    expect(c.careerStart).toBe('2017-01');
    expect(c.totalYearsExperience).toBeCloseTo(9.8, 1);
    expect(c.currentRole).toEqual({ title: 'Senior Software Engineer', employer: 'Cascade Freight Technologies' });
    f.experience.push({ ...f.experience[1]!, id: 'E4', highlights: [] }); // exact overlap
    expect(computeProfile(f, [], now).totalYearsExperience).toBeCloseTo(9.8, 1);
  });

  it('renumbers odd citation ids and drops evidence that points nowhere', () => {
    const f = facts();
    f.experience[0]!.id = 'X';
    f.skills[0]!.evidenceRefs = ['X', 'E77.3'];
    const clean = dropDanglingRefs(sanitizeFacts(f), []);
    expect(clean.experience[0]!.id).toBe('E1');
    expect(clean.skills[0]!.evidenceRefs).toEqual(['E1']);
    f.skills[1]!.evidenceRefs = ['Z9'];
    f.skills[1]!.evidenceLevel = 'demonstrated';
    const downgraded = dropDanglingRefs(sanitizeFacts(f), []);
    expect(downgraded.skills[1]!.evidenceLevel).toBe('mentioned');
  });

  it('upgrades profiles stored before newer fields existed', () => {
    const f = facts() as unknown as { education: Array<Record<string, unknown>> };
    delete f.education[0]!.location;
    expect(upgradeFacts(f as unknown as ProfileFacts).education[0]!.location).toBeNull();
  });
});

describe('confirmations and concepts', () => {
  const c = (key: string, id = ''): Confirmation => ({ id, conceptKey: key, label: key, status: 'confirmed', years: null, details: null, source: 'clarification', createdAt: now.toISOString() });

  it('assigns stable U-ids and lets the latest answer win per concept', () => {
    const out = normalizeConfirmations([c('Terraform', 'U2'), c('k8s'), { ...c('terraform'), status: 'denied' }]);
    expect(out).toHaveLength(2);
    expect(out.find((x) => x.conceptKey === 'terraform')!.status).toBe('denied');
    expect(out.map((x) => x.id).sort()).toEqual(['U1', 'U2']);
  });

  it('normalises equivalent skill names to one key', () => {
    expect(normalizeConceptKey('Kubernetes (k8s)')).toBe('kubernetes');
    expect(normalizeConceptKey('K8s')).toBe('kubernetes');
    expect(normalizeConceptKey('Node.js')).toBe('nodejs');
    expect(normalizeConceptKey('Postgres')).toBe('postgresql');
    expect(normalizeConceptKey('CI/CD')).toBe('ci-cd');
    expect(normalizeConceptKey('C#')).toBe('c#');
    expect(normalizeConceptKey('.NET')).toBe('.net');
  });
});

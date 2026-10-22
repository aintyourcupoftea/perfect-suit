import { describe, expect, it } from 'vitest';
import { countEmDashes, hasEmDash, plainDashes, withoutEmDashes } from '../../src/server/documents/dashes.ts';
import { sampleCoverLetter, sampleResume } from '../fixtures/sample-documents.ts';

describe('no em dashes', () => {
  it('turns a dash between clauses into a comma, and an aside between two into parentheses', () => {
    expect(plainDashes('Reduced build time from 40 to 12 minutes — cutting release cycles in half')).toBe('Reduced build time from 40 to 12 minutes, cutting release cycles in half');
    expect(plainDashes('Built pipelines—Jenkins, Terraform—for 12 services')).toBe('Built pipelines (Jenkins, Terraform) for 12 services');
    expect(plainDashes('Led the team — the largest saving yet — while scaling.')).toBe('Led the team (the largest saving yet) while scaling.');
    expect(plainDashes('Python – Go – Kubernetes')).toBe('Python, Go, Kubernetes');
    expect(plainDashes('Shipped it -- on time.')).toBe('Shipped it, on time.');
    expect(plainDashes('Ends with a dash —')).toBe('Ends with a dash');
  });

  it('keeps ranges as ranges, with an en dash', () => {
    expect(plainDashes('Cut error rate 10—15% across 2019 — 2021, Q1--Q3')).toBe('Cut error rate 10–15% across 2019 – 2021, Q1–Q3');
    expect(plainDashes('Jan 2020 — Present')).toBe('Jan 2020 – Present');
    // A real en dash in a range is already right and stays exactly as written.
    expect(plainDashes('Jan 2020 – Mar 2021 at Acme, Sep – Dec 2022')).toBe('Jan 2020 – Mar 2021 at Acme, Sep – Dec 2022');
    expect(hasEmDash('Jan 2020 – Mar 2021')).toBe(false);
  });

  it('separates a headline with a bar, drops a dash that opens a line, and never touches hyphens', () => {
    expect(plainDashes('Backend Engineer — Go, Kafka & Distributed Systems', { headline: true })).toBe('Backend Engineer | Go, Kafka & Distributed Systems');
    expect(plainDashes('— Built a thing')).toBe('Built a thing');
    expect(plainDashes('- Built a thing')).toBe('Built a thing');
    expect(plainDashes('Self-service, well-known, state-of-the-art')).toBe('Self-service, well-known, state-of-the-art');
    expect(plainDashes('Ran kubectl --dry-run checks')).toBe('Ran kubectl --dry-run checks');
  });

  it('cleans every field of both documents, dates included, and leaves nothing behind', () => {
    const resume = structuredClone(sampleResume);
    resume.header.headline = 'Staff Engineer — Platform';
    const exp = resume.sections.find((s) => s.type === 'entries')!;
    if (exp.type !== 'entries') throw new Error('entries');
    exp.entries[0]!.heading = 'Senior Engineer — Payments';
    exp.entries[0]!.dates = '2019 — Present';
    exp.entries[0]!.bullets[0] = 'Cut costs 20% — the largest saving that year — while scaling';
    const letter = structuredClone(sampleCoverLetter);
    letter.paragraphs[0] = `${letter.paragraphs[0]} It worked — every time.`;
    expect(countEmDashes(resume)).toBeGreaterThan(0);

    const clean = withoutEmDashes(resume);
    const cleanLetter = withoutEmDashes(letter);
    expect(countEmDashes(clean)).toBe(0);
    expect(countEmDashes(cleanLetter)).toBe(0);
    expect(JSON.stringify([clean, cleanLetter])).not.toMatch(/—/);
    expect(clean.header.headline).toBe('Staff Engineer | Platform');
    const entry = (clean.sections.find((s) => s.type === 'entries') as typeof exp).entries[0]!;
    expect(entry.heading).toBe('Senior Engineer, Payments');
    expect(entry.dates).toBe('2019 – Present');
    expect(entry.bullets[0]).toBe('Cut costs 20% (the largest saving that year) while scaling');
    expect(cleanLetter.paragraphs[0]).toMatch(/It worked, every time\.$/);
    // The input is left as it was.
    expect(resume.header.headline).toBe('Staff Engineer — Platform');
  });

  it('leaves addresses alone, even ones with a double hyphen', () => {
    const resume = structuredClone(sampleResume);
    resume.header.contact = ['https://xn--bcher-kva.example/me', 'first--last@example.com', 'Pune — India'];
    expect(withoutEmDashes(resume).header.contact).toEqual(['https://xn--bcher-kva.example/me', 'first--last@example.com', 'Pune India']);
  });
});

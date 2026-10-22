import type { DatePart } from '../../shared/common.ts';
import type { Confirmation, ProfileComputed, ProfileFacts, ProfileVerification, VerificationIssue } from '../../shared/profile.ts';
import { normalizeConceptKey } from '../text/concepts.ts';
import { SourceIndex, extractNumbers } from '../text/match.ts';

/** All citation ids defined by the facts (plus confirmations). */
export function definedRefs(facts: ProfileFacts, confirmations: Confirmation[] = []): Set<string> {
  const ids = new Set<string>();
  for (const e of facts.experience) {
    ids.add(e.id);
    for (const h of e.highlights) ids.add(h.id);
  }
  for (const p of facts.projects) {
    ids.add(p.id);
    for (const c of p.contributions) ids.add(c.id);
  }
  for (const d of facts.education) ids.add(d.id);
  for (const c of facts.certifications) ids.add(c.id);
  for (const a of facts.awards) ids.add(a.id);
  for (const u of confirmations) ids.add(u.id);
  return ids;
}

/**
 * Make citation ids well-formed and unique, re-numbering in document order
 * when the model produced duplicates or odd ids, and normalise concept keys.
 * Pure function: returns a new object.
 */
export function sanitizeFacts(input: ProfileFacts): ProfileFacts {
  const facts = structuredClone(input);
  const remap = new Map<string, string>();
  facts.experience.forEach((e, i) => {
    const id = `E${i + 1}`;
    if (e.id !== id) remap.set(e.id, id);
    e.id = id;
    e.highlights.forEach((h, j) => {
      const hid = `${id}.${j + 1}`;
      if (h.id !== hid) remap.set(h.id, hid);
      h.id = hid;
    });
  });
  facts.projects.forEach((p, i) => {
    const id = `P${i + 1}`;
    if (p.id !== id) remap.set(p.id, id);
    p.id = id;
    p.contributions.forEach((c, j) => {
      const cid = `${id}.${j + 1}`;
      if (c.id !== cid) remap.set(c.id, cid);
      c.id = cid;
    });
  });
  facts.education.forEach((d, i) => {
    const id = `D${i + 1}`;
    if (d.id !== id) remap.set(d.id, id);
    d.id = id;
  });
  facts.certifications.forEach((c, i) => {
    const id = `C${i + 1}`;
    if (c.id !== id) remap.set(c.id, id);
    c.id = id;
  });
  facts.awards.forEach((a, i) => {
    const id = `A${i + 1}`;
    if (a.id !== id) remap.set(a.id, id);
    a.id = id;
  });
  const seen = new Set<string>();
  facts.skills = facts.skills
    .map((s) => ({
      ...s,
      conceptKey: normalizeConceptKey(s.conceptKey || s.name),
      evidenceRefs: [...new Set(s.evidenceRefs.map((r) => remap.get(r) ?? r))],
    }))
    .filter((s) => {
      if (!s.conceptKey || seen.has(s.conceptKey)) return false;
      seen.add(s.conceptKey);
      return true;
    });
  return facts;
}

/** Collect every human-readable text item with its citation id. */
export function citableTexts(facts: ProfileFacts, confirmations: Confirmation[] = []): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of facts.experience) {
    map.set(e.id, [e.title, e.employer, e.description ?? ''].join(' — '));
    for (const h of e.highlights) map.set(h.id, h.text);
  }
  for (const p of facts.projects) {
    map.set(p.id, [p.name, p.role ?? '', p.description ?? '', p.technologies.join(', ')].join(' — '));
    for (const c of p.contributions) map.set(c.id, c.text);
  }
  for (const d of facts.education) map.set(d.id, [d.qualification ?? '', d.field ?? '', d.institution, ...d.details].join(' — '));
  for (const c of facts.certifications) map.set(c.id, [c.name, c.issuer ?? ''].join(' — '));
  for (const a of facts.awards) map.set(a.id, a.text);
  for (const u of confirmations) map.set(u.id, `${u.label}: ${u.status}${u.years !== null ? ` (${u.years} years)` : ''}${u.details ? ` — ${u.details}` : ''}`);
  return map;
}

function dateIssues(ref: string, start: DatePart | null, end: DatePart | null, isCurrent: boolean, now: Date): VerificationIssue[] {
  const issues: VerificationIssue[] = [];
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth() + 1;
  const toN = (d: DatePart): number | null => (d.year === null ? null : d.year * 12 + (d.month ?? 6));
  const sN = start ? toN(start) : null;
  const eN = end ? toN(end) : null;
  if (sN !== null && sN > y * 12 + m + 1) issues.push({ ref, field: 'start', message: `Start date "${start!.text}" is in the future.` });
  if (eN !== null && !isCurrent && eN > y * 12 + m + 1) issues.push({ ref, field: 'end', message: `End date "${end!.text}" is in the future.` });
  if (sN !== null && eN !== null && eN < sN) issues.push({ ref, field: 'dates', message: `End date "${end!.text}" is before start date "${start!.text}".` });
  return issues;
}

/**
 * Deterministically check extracted facts against the uploaded text. Items
 * the user edited themselves are trusted (they are user-confirmed facts).
 */
export function verifyFacts(
  facts: ProfileFacts,
  sourceText: string,
  opts: { userEditedRefs?: Set<string>; confirmations?: Confirmation[]; now?: Date } = {},
): ProfileVerification {
  const index = new SourceIndex(sourceText);
  const edited = opts.userEditedRefs ?? new Set<string>();
  const now = opts.now ?? new Date();
  const unverified: VerificationIssue[] = [];
  const dates: VerificationIssue[] = [];
  let checked = 0;
  let ok = 0;
  const check = (ref: string, field: string, text: string | null | undefined, threshold = 0.8): void => {
    if (!text || edited.has(ref)) return;
    checked++;
    if (index.supports(text, threshold)) ok++;
    else unverified.push({ ref, field, message: `"${text.length > 80 ? `${text.slice(0, 80)}…` : text}" was not found in the uploaded resume.` });
  };

  for (const e of facts.experience) {
    check(e.id, 'employer', e.employer, 0.6);
    check(e.id, 'title', e.title, 0.6);
    for (const h of e.highlights) {
      check(h.id, 'text', h.text);
      if (!edited.has(h.id)) {
        for (const metric of h.metrics) {
          for (const n of extractNumbers(metric)) {
            if (!index.numbers.has(n.core)) unverified.push({ ref: h.id, field: 'metrics', message: `Metric "${metric}" does not appear in the resume.` });
          }
        }
      }
    }
    if (!edited.has(e.id)) dates.push(...dateIssues(e.id, e.start, e.end, e.isCurrent, now));
  }
  for (const p of facts.projects) {
    check(p.id, 'name', p.name, 0.6);
    for (const c of p.contributions) check(c.id, 'text', c.text);
  }
  for (const d of facts.education) {
    check(d.id, 'institution', d.institution, 0.6);
    if (!edited.has(d.id)) dates.push(...dateIssues(d.id, d.start, d.end, false, now));
  }
  for (const c of facts.certifications) check(c.id, 'name', c.name, 0.6);
  for (const a of facts.awards) check(a.id, 'text', a.text);

  const refs = definedRefs(facts, opts.confirmations ?? []);
  const dangling: VerificationIssue[] = [];
  for (const s of facts.skills) {
    for (const r of s.evidenceRefs) if (!refs.has(r)) dangling.push({ ref: r, field: `skills.${s.conceptKey}`, message: `Skill "${s.name}" cites unknown evidence "${r}".` });
  }
  return {
    checkedAt: now.toISOString(),
    unverified,
    dateIssues: dates,
    danglingRefs: dangling,
    verifiedRatio: checked === 0 ? 1 : Math.round((ok / checked) * 1000) / 1000,
  };
}

/** Remove evidence citations that point at nothing (keeps the record honest). */
export function dropDanglingRefs(facts: ProfileFacts, confirmations: Confirmation[]): ProfileFacts {
  const refs = definedRefs(facts, confirmations);
  return {
    ...facts,
    skills: facts.skills.map((s) => {
      const kept = s.evidenceRefs.filter((r) => refs.has(r));
      // A "demonstrated" skill with no surviving evidence is only "mentioned".
      const evidenceLevel = s.evidenceLevel === 'demonstrated' && kept.length === 0 ? 'mentioned' : s.evidenceLevel;
      return { ...s, evidenceRefs: kept, evidenceLevel };
    }),
  };
}

const monthIndex = (d: DatePart, fallbackMonth: number): number | null => (d.year === null ? null : d.year * 12 + ((d.month ?? fallbackMonth) - 1));

/**
 * Career length from role dates, computed in code. Overlapping roles are
 * merged so concurrent jobs are not double-counted. A missing month is
 * treated as mid-year, which neither inflates nor shrinks year-only ranges.
 */
export function computeProfile(facts: ProfileFacts, confirmations: Confirmation[], now = new Date()): ProfileComputed {
  const nowIdx = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const intervals: Array<[number, number]> = [];
  for (const e of facts.experience) {
    if (!e.start) continue;
    const s = monthIndex(e.start, 7);
    const end = e.isCurrent || !e.end ? (e.isCurrent ? nowIdx : null) : monthIndex(e.end, 7);
    if (s === null || end === null || end < s) continue;
    intervals.push([s, Math.min(end, nowIdx)]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv[0] <= last[1]) last[1] = Math.max(last[1], iv[1]);
    else merged.push([iv[0], iv[1]]);
  }
  const months = merged.reduce((sum, [s, e]) => sum + (e - s + 1), 0);
  const earliest = merged[0]?.[0];
  const current = facts.experience.find((e) => e.isCurrent) ?? facts.experience[0] ?? null;
  const counts = { demonstrated: 0, mentioned: 0, inferred: 0, confirmed: 0, denied: 0 };
  for (const s of facts.skills) counts[s.evidenceLevel]++;
  for (const c of confirmations) {
    if (c.status === 'denied') counts.denied++;
    else counts.confirmed++;
  }
  return {
    careerStart: earliest === undefined ? null : `${Math.floor(earliest / 12)}-${String((earliest % 12) + 1).padStart(2, '0')}`,
    totalYearsExperience: merged.length ? Math.round((months / 12) * 10) / 10 : null,
    currentRole: current ? { title: current.title, employer: current.employer } : null,
    skillCounts: counts,
  };
}

/** Ids whose user-visible content differs between two fact sets. */
export function changedRefs(before: ProfileFacts, after: ProfileFacts): Set<string> {
  const a = citableTexts(before);
  const b = citableTexts(after);
  const changed = new Set<string>();
  for (const [id, text] of b) if (a.get(id) !== text) changed.add(id);
  // Date edits on roles/education also count as user-confirmed changes.
  const datesOf = (f: ProfileFacts): Map<string, string> =>
    new Map([
      ...f.experience.map((e) => [e.id, JSON.stringify([e.start, e.end, e.isCurrent])] as [string, string]),
      ...f.education.map((d) => [d.id, JSON.stringify([d.start, d.end])] as [string, string]),
    ]);
  const da = datesOf(before);
  for (const [id, v] of datesOf(after)) if (da.get(id) !== v) changed.add(id);
  return changed;
}

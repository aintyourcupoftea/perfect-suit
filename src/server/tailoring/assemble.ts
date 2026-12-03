import type { DatePart } from '../../shared/common.ts';
import type { CoverLetterDocument, DocEntry, DocSection, ResumeDocument } from '../../shared/documents.ts';
import type { JobDetails } from '../../shared/job.ts';
import type { ProfileFacts } from '../../shared/profile.ts';
import type { TailoringOutput } from '../../shared/tailoring.ts';
import { countEmDashes, withoutEmDashes } from '../documents/dashes.ts';
import { displayName } from '../documents/format.ts';
import { measures, SourceIndex } from '../text/match.ts';

export interface Draft {
  resume: ResumeDocument;
  cover: CoverLetterDocument;
  /** Location key → citation ids the item relies on. */
  provenance: Record<string, string[]>;
  /** Bullet location key → how much it matters to this job (used to fit the page). */
  meta: Record<string, BulletMeta>;
  /** Notes about deterministic corrections made while assembling. */
  assemblyNotes: string[];
}

export interface BulletMeta {
  /** 3 = direct evidence for a core requirement, 1 = context (first to cut). */
  relevance: number;
  /** Requirement ids the bullet evidences. */
  addresses: string[];
}

const SECTION_TITLES = {
  summary: 'Summary',
  skills: 'Skills',
  experience: 'Experience',
  projects: 'Projects',
  education: 'Education',
  certifications: 'Certifications',
  awards: 'Awards',
  languages: 'Languages',
} as const;
type SectionKey = keyof typeof SECTION_TITLES;
const DEFAULT_ORDER: SectionKey[] = ['summary', 'skills', 'experience', 'projects', 'education', 'certifications', 'awards', 'languages'];
/** Sections a resume's own heading names that do nothing for an application. */
const SKIPPED_HEADINGS = /\b(?:interests?|hobb(?:y|ies)|references?|personal|declaration|objective)\b/i;
const MAX_RESUME_SECTIONS = 12;

function dateRange(start: DatePart | null, end: DatePart | null, isCurrent: boolean): string | null {
  const s = start?.text?.trim();
  const e = isCurrent ? 'Present' : end?.text?.trim();
  if (s && e) return `${s} – ${e}`;
  return s ?? e ?? null;
}

function educationHeading(qualification: string | null, field: string | null, institution: string): string {
  if (qualification && field) {
    return /^(bachelor|master|doctor|associate|diploma|certificate)/i.test(qualification) ? `${qualification} in ${field}` : `${qualification} ${field}`;
  }
  return qualification ?? field ?? institution;
}

export function contactItems(facts: ProfileFacts): string[] {
  const c = facts.contact;
  const items = [c.location, c.email, c.phone, ...c.links.map((l) => l.url)].filter((x): x is string => Boolean(x && x.trim()));
  return [...new Set(items)].slice(0, 7);
}

export function formatLetterDate(now: Date, paper: 'letter' | 'a4'): string {
  return now.toLocaleDateString(paper === 'a4' ? 'en-GB' : 'en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

/**
 * Build the documents. The model supplies wording and selection; identity
 * facts (names, employers, titles, dates, institutions, contact details) are
 * copied from the stored profile so they cannot drift.
 */
export function assembleDraft(
  out: TailoringOutput,
  facts: ProfileFacts,
  job: JobDetails,
  jobText: string,
  opts: { now: Date; paper: 'letter' | 'a4' },
): Draft {
  const provenance: Record<string, string[]> = {};
  const meta: Record<string, BulletMeta> = {};
  const notes: string[] = [];
  const name = facts.contact.fullName?.trim() || 'Your Name';
  if (!facts.contact.fullName) notes.push('Your profile has no name; add it in My Profile and regenerate or edit the documents.');

  const sections: Partial<Record<SectionKey, DocSection>> = {};
  sections.summary = { id: 'summary', type: 'paragraph', title: SECTION_TITLES.summary, text: out.resume.summary.trim() };
  provenance['resume.summary'] = out.resume.summaryRefs;
  provenance['resume.headline'] = [];

  sections.skills = {
    id: 'skills',
    type: 'groups',
    title: SECTION_TITLES.skills,
    groups: out.resume.skillGroups
      .map((g) => ({ label: g.label.trim(), items: [...new Set(g.skills.map((s) => s.trim()).filter(Boolean))] }))
      .filter((g) => g.label && g.items.length),
  };

  const byRef = new Map(out.resume.experience.map((e) => [e.ref.trim(), e]));
  const expEntries: DocEntry[] = facts.experience.map((e) => {
    const gen = byRef.get(e.id);
    let bullets = gen?.bullets ?? [];
    if (bullets.length === 0 && e.highlights.length > 0) {
      // Keep history complete: fall back to the person's own words.
      bullets = e.highlights.slice(0, 2).map((h) => ({ text: h.text, sourceRefs: [h.id], addresses: [], relevance: 1 }));
      notes.push(`No tailored bullets were written for ${e.title} at ${e.employer}; your original bullets were used.`);
    }
    bullets.forEach((b, i) => {
      provenance[`resume.exp.${e.id}.b${i + 1}`] = b.sourceRefs;
      meta[`resume.exp.${e.id}.b${i + 1}`] = { relevance: b.relevance, addresses: b.addresses };
    });
    return {
      id: e.id,
      heading: e.title,
      subheading: e.employer,
      location: e.location,
      dates: dateRange(e.start, e.end, e.isCurrent),
      bullets: bullets.map((b) => b.text.trim()),
    };
  });
  sections.experience = { id: 'experience', type: 'entries', title: SECTION_TITLES.experience, entries: expEntries };

  const projById = new Map(facts.projects.map((p) => [p.id, p]));
  const projEntries: DocEntry[] = [];
  for (const p of out.resume.projects) {
    const src = projById.get(p.ref.trim());
    if (!src) {
      notes.push(`A project reference (${p.ref}) did not match your profile and was left out.`);
      continue;
    }
    p.bullets.forEach((b, i) => {
      provenance[`resume.proj.${src.id}.b${i + 1}`] = b.sourceRefs;
      meta[`resume.proj.${src.id}.b${i + 1}`] = { relevance: b.relevance, addresses: b.addresses };
    });
    projEntries.push({
      id: src.id,
      heading: src.name,
      subheading: [src.context, src.role].filter(Boolean).join(' · ') || null,
      location: null,
      dates: null,
      bullets: p.bullets.map((b) => b.text.trim()),
    });
  }
  if (projEntries.length) sections.projects = { id: 'projects', type: 'entries', title: SECTION_TITLES.projects, entries: projEntries };

  const eduIds = new Set(out.resume.educationRefs);
  const education = facts.education.filter((d) => eduIds.size === 0 || eduIds.has(d.id));
  if (education.length) {
    sections.education = {
      id: 'education',
      type: 'entries',
      title: SECTION_TITLES.education,
      entries: education.map((d) => {
        // Older profiles may have the institution's location filed under details.
        const looksLikePlace = (t: string): boolean => /^[\p{Lu}][\p{L} .'-]+,\s*[\p{Lu}][\p{L} .'-]*$/u.test(t.trim()) && t.length < 60;
        const place = d.location ?? d.details.find(looksLikePlace) ?? null;
        return {
          id: d.id,
          heading: educationHeading(d.qualification, d.field, d.institution),
          subheading: d.institution,
          location: place,
          dates: dateRange(d.start, d.end, false),
          bullets: [...(d.grade ? [d.grade] : []), ...d.details.filter((x) => x !== place)].slice(0, 3),
        };
      }),
    };
  }

  const certIds = new Set(out.resume.certificationRefs);
  const certs = facts.certifications.filter((c) => certIds.size === 0 || certIds.has(c.id));
  if (certs.length) {
    sections.certifications = {
      id: 'certifications',
      type: 'list',
      title: SECTION_TITLES.certifications,
      items: certs.map((c) => `${c.name}${c.issuer && !c.name.toLowerCase().includes(c.issuer.toLowerCase()) ? `, ${c.issuer}` : ''}${c.date ? ` (${c.date.text})` : ''}`),
    };
  }

  // Everything the person's own resume says counts for a screener: these are copied as written, never reworded.
  if (facts.awards.length) sections.awards = { id: 'awards', type: 'list', title: SECTION_TITLES.awards, items: facts.awards.map((a) => a.text) };
  if (facts.languages.length) {
    sections.languages = { id: 'languages', type: 'list', title: SECTION_TITLES.languages, items: facts.languages.map((l) => (l.proficiency ? `${l.language} (${l.proficiency})` : l.language)) };
  }
  const others: DocSection[] = facts.otherSections
    .filter((o) => o.items.length > 0 && !SKIPPED_HEADINGS.test(o.heading))
    .map((o, i) => ({ id: `other${i + 1}`, type: 'list', title: o.heading.trim(), items: o.items }));

  const order: SectionKey[] = [];
  for (const k of [...out.resume.sectionOrder, ...DEFAULT_ORDER]) if (!order.includes(k)) order.push(k);
  // Experience must never be dropped from a resume.
  const resume: ResumeDocument = {
    kind: 'resume',
    header: { name, headline: out.resume.headline.trim() || facts.contact.headline, contact: contactItems(facts) },
    sections: [...order.map((k) => sections[k]).filter((s): s is DocSection => s !== undefined), ...others].slice(0, MAX_RESUME_SECTIONS),
  };

  // Only greet a named person if the posting itself names them.
  let salutation = out.coverLetter.salutation.trim();
  const named = salutation.replace(/^dear\s+/i, '').replace(/[,:]$/, '').trim();
  if (!/^hiring (team|manager)$/i.test(named) && !new SourceIndex(jobText).containsPhrase(named.replace(/^(mr|ms|mrs|mx|dr)\.?\s+/i, ''))) {
    salutation = 'Dear Hiring Team,';
    notes.push('The greeting was changed to "Dear Hiring Team," because the posting does not name a hiring manager.');
  }
  if (!/[,:]$/.test(salutation)) salutation += ',';
  provenance['cover.salutation'] = [];
  const paragraphs = out.coverLetter.paragraphs.map((p) => p.trim()).filter(Boolean);
  paragraphs.forEach((_, i) => {
    provenance[`cover.p${i + 1}`] = out.coverLetter.paragraphRefs[i] ?? [];
  });
  const cover: CoverLetterDocument = {
    kind: 'cover_letter',
    header: { name, contact: contactItems(facts).slice(0, 4) },
    date: formatLetterDate(opts.now, opts.paper),
    recipient: ['Hiring Team', ...(job.company ? [job.company] : [])],
    salutation,
    paragraphs,
    closing: out.coverLetter.closing.trim() || 'Sincerely,',
    signature: displayName(name),
  };
  return { resume, cover, provenance, meta, assemblyNotes: notes };
}

/**
 * The last word on style, after every edit: no em dashes anywhere (the
 * profile's own titles included), and every bullet ending the same way.
 */
export function finishDraft(d: Draft): { emDashes: number } {
  const emDashes = countEmDashes(d.resume) + countEmDashes(d.cover);
  d.resume = withoutEmDashes(d.resume);
  d.cover = withoutEmDashes(d.cover);
  const entries = d.resume.sections.flatMap((s) => (s.type === 'entries' && (s.id === 'experience' || s.id === 'projects') ? s.entries : []));
  const bullets = entries.flatMap((e) => e.bullets);
  const withStop = bullets.filter((b) => /\.$/.test(b.trim())).length;
  const stop = withStop * 2 > bullets.length;
  for (const e of entries) {
    e.bullets = e.bullets.map((b) => {
      const t = b.trim();
      if (stop) return /[.!?]$/.test(t) ? t : `${t}.`;
      // Keep a period that ends an abbreviation ("Inc.", "etc.").
      return /\.$/.test(t) && !/(?:\b\p{L}|\betc|\binc|\bltd|\bco)\.$/iu.test(t) ? t.slice(0, -1) : t;
    });
  }
  return { emDashes };
}

/**
 * Within each role, the strongest lines first: the first bullet is what gets
 * read. The writer's relevance decides first; among equals, the line carrying
 * more of the posting's must-haves (by `weight`), then one with a number. The
 * order is otherwise the writer's. Citations move with their bullets.
 */
export function orderBullets(d: Draft, weight: (text: string) => number = () => 0): void {
  for (const [sectionId, prefix] of [['experience', 'exp'], ['projects', 'proj']] as const) {
    const sec = d.resume.sections.find((s) => s.id === sectionId);
    if (sec?.type !== 'entries') continue;
    for (const e of sec.entries) {
      const key = (i: number): string => `resume.${prefix}.${e.id}.b${i + 1}`;
      const rows = e.bullets.map((text, i) => ({
        text,
        provenance: d.provenance[key(i)],
        meta: d.meta[key(i)],
        relevance: d.meta[key(i)]?.relevance ?? 2,
        weight: weight(text),
        measured: measures(text).length > 0 ? 1 : 0,
      }));
      const sorted = rows
        .map((r, i) => ({ r, i }))
        .sort((a, b) => b.r.relevance - a.r.relevance || b.r.weight - a.r.weight || b.r.measured - a.r.measured || a.i - b.i)
        .map((x) => x.r);
      e.bullets = sorted.map((r) => r.text);
      sorted.forEach((r, i) => {
        if (r.provenance) d.provenance[key(i)] = r.provenance;
        else delete d.provenance[key(i)];
        if (r.meta) d.meta[key(i)] = r.meta;
        else delete d.meta[key(i)];
      });
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Location-addressed access, used by the audit and by deterministic fixes.  */
/* ------------------------------------------------------------------------- */

export interface ListingItem {
  location: string;
  text: string;
  refs: string[];
}

function section<T extends DocSection['type']>(doc: ResumeDocument, id: string, type: T): Extract<DocSection, { type: T }> | undefined {
  return doc.sections.find((s) => s.id === id && s.type === type) as Extract<DocSection, { type: T }> | undefined;
}

export function listDraft(d: Draft): ListingItem[] {
  const items: ListingItem[] = [];
  if (d.resume.header.headline) items.push({ location: 'resume.headline', text: d.resume.header.headline, refs: [] });
  const summary = section(d.resume, 'summary', 'paragraph');
  if (summary) items.push({ location: 'resume.summary', text: summary.text, refs: d.provenance['resume.summary'] ?? [] });
  section(d.resume, 'skills', 'groups')?.groups.forEach((g, i) => items.push({ location: `resume.skills.${i + 1}`, text: `${g.label}: ${g.items.join(', ')}`, refs: [] }));
  for (const [sid, prefix] of [['experience', 'exp'], ['projects', 'proj']] as const) {
    for (const e of section(d.resume, sid, 'entries')?.entries ?? []) {
      e.bullets.forEach((b, i) => {
        const loc = `resume.${prefix}.${e.id}.b${i + 1}`;
        items.push({ location: loc, text: b, refs: d.provenance[loc] ?? [] });
      });
    }
  }
  items.push({ location: 'cover.salutation', text: d.cover.salutation, refs: [] });
  d.cover.paragraphs.forEach((p, i) => items.push({ location: `cover.p${i + 1}`, text: p, refs: d.provenance[`cover.p${i + 1}`] ?? [] }));
  return items;
}

export interface Edit {
  location: string;
  replacement: string | null;
}

/**
 * Apply replacements and deletions by location. Deletions within a list run
 * from the highest index down so earlier indexes stay valid; provenance keys
 * are rebuilt to match the new positions.
 */
export function applyEdits(d: Draft, edits: Edit[]): { applied: Edit[]; skipped: Edit[] } {
  const applied: Edit[] = [];
  const skipped: Edit[] = [];
  const deletions = new Map<string, number[]>(); // list key -> indexes
  for (const edit of edits) {
    const loc = edit.location.trim();
    let m: RegExpExecArray | null;
    if (loc === 'resume.headline') {
      if (edit.replacement) d.resume.header.headline = edit.replacement.trim();
      else d.resume.header.headline = null;
      applied.push(edit);
    } else if (loc === 'resume.summary') {
      const s = section(d.resume, 'summary', 'paragraph');
      if (s && edit.replacement) {
        s.text = edit.replacement.trim();
        applied.push(edit);
      } else if (s) {
        d.resume.sections = d.resume.sections.filter((x) => x !== s);
        applied.push(edit);
      } else skipped.push(edit);
    } else if ((m = /^resume\.skills\.(\d+)$/.exec(loc))) {
      const g = section(d.resume, 'skills', 'groups')?.groups[Number(m[1]) - 1];
      if (!g) skipped.push(edit);
      else if (edit.replacement) {
        const [label, rest] = edit.replacement.includes(':') ? edit.replacement.split(/:(.*)/s) : [g.label, edit.replacement];
        g.label = (label ?? g.label).trim();
        g.items = (rest ?? '').split(',').map((s) => s.trim()).filter(Boolean);
        applied.push(edit);
      } else {
        g.items = [];
        applied.push(edit);
      }
    } else if ((m = /^resume\.(exp|proj)\.([A-Z]\d+)\.b(\d+)$/.exec(loc))) {
      const entries = section(d.resume, m[1] === 'exp' ? 'experience' : 'projects', 'entries')?.entries;
      const e = entries?.find((x) => x.id === m![2]);
      const idx = Number(m[3]) - 1;
      if (!e || idx < 0 || idx >= e.bullets.length) skipped.push(edit);
      else if (edit.replacement) {
        e.bullets[idx] = edit.replacement.trim();
        applied.push(edit);
      } else {
        const key = `${m[1]}.${m[2]}`;
        deletions.set(key, [...(deletions.get(key) ?? []), idx]);
        applied.push(edit);
      }
    } else if (loc === 'cover.salutation') {
      d.cover.salutation = edit.replacement?.trim() || 'Dear Hiring Team,';
      applied.push(edit);
    } else if ((m = /^cover\.p(\d+)$/.exec(loc))) {
      const idx = Number(m[1]) - 1;
      if (idx < 0 || idx >= d.cover.paragraphs.length) skipped.push(edit);
      else if (edit.replacement) {
        d.cover.paragraphs[idx] = edit.replacement.trim();
        applied.push(edit);
      } else {
        deletions.set('cover', [...(deletions.get('cover') ?? []), idx]);
        applied.push(edit);
      }
    } else {
      skipped.push(edit);
    }
  }
  for (const [key, idxs] of deletions) {
    const unique = [...new Set(idxs)].sort((a, b) => b - a);
    if (key === 'cover') {
      const prov = d.cover.paragraphs.map((_, i) => d.provenance[`cover.p${i + 1}`] ?? []);
      for (const i of unique) {
        d.cover.paragraphs.splice(i, 1);
        prov.splice(i, 1);
      }
      Object.keys(d.provenance).filter((k) => /^cover\.p\d+$/.test(k)).forEach((k) => delete d.provenance[k]);
      prov.forEach((refs, i) => (d.provenance[`cover.p${i + 1}`] = refs));
      continue;
    }
    const [kind, id] = key.split('.') as ['exp' | 'proj', string];
    const e = section(d.resume, kind === 'exp' ? 'experience' : 'projects', 'entries')?.entries.find((x) => x.id === id);
    if (!e) continue;
    const prefix = `resume.${kind}.${id}.b`;
    const prov = e.bullets.map((_, i) => d.provenance[`${prefix}${i + 1}`] ?? []);
    const meta = e.bullets.map((_, i) => d.meta[`${prefix}${i + 1}`]);
    for (const i of unique) {
      e.bullets.splice(i, 1);
      prov.splice(i, 1);
      meta.splice(i, 1);
    }
    Object.keys(d.provenance).filter((k) => k.startsWith(prefix)).forEach((k) => delete d.provenance[k]);
    Object.keys(d.meta).filter((k) => k.startsWith(prefix)).forEach((k) => delete d.meta[k]);
    prov.forEach((refs, i) => (d.provenance[`${prefix}${i + 1}`] = refs));
    meta.forEach((m, i) => {
      if (m) d.meta[`${prefix}${i + 1}`] = m;
    });
  }
  // Remove empty skill groups and project entries left without bullets.
  const skills = section(d.resume, 'skills', 'groups');
  if (skills) skills.groups = skills.groups.filter((g) => g.items.length > 0);
  const projects = section(d.resume, 'projects', 'entries');
  if (projects) {
    projects.entries = projects.entries.filter((e) => e.bullets.length > 0);
    if (projects.entries.length === 0) d.resume.sections = d.resume.sections.filter((s) => s !== projects);
  }
  return { applied, skipped };
}

/**
 * Skills in the order a skim needs them: in each group, what the posting asks for most first; and
 * the group holding the most of it first. Nothing is added or removed. Groups and items that weigh
 * nothing keep the writer's order.
 */
export function orderSkills(d: Draft, weight: (text: string) => number): void {
  const sec = section(d.resume, 'skills', 'groups');
  if (!sec) return;
  for (const g of sec.groups) {
    g.items = g.items.map((item, i) => ({ item, i, w: weight(item) })).sort((a, b) => b.w - a.w || a.i - b.i).map((x) => x.item);
  }
  sec.groups = sec.groups
    .map((g, i) => ({ g, i, w: g.items.reduce((n, item) => n + weight(item), 0) }))
    .sort((a, b) => b.w - a.w || a.i - b.i)
    .map((x) => x.g);
}

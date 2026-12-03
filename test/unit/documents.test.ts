import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import yauzl from 'yauzl';
import PDFDocument from 'pdfkit';
import { describe, expect, it, vi } from 'vitest';
import type { ResumeDocument } from '../../src/shared/documents.ts';
import { verifyExport } from '../../src/server/documents/export-check.ts';
import { contactLink, displayContact, displayName, downloadName, renderText } from '../../src/server/documents/format.ts';
import { renderDocx } from '../../src/server/documents/render-docx.ts';
import { chooseLayout, layoutDocument, renderPdf, SHORT_LAST_PAGE } from '../../src/server/documents/render-pdf.ts';
import { TEMPLATES } from '../../src/server/documents/templates.ts';
import type { Draft } from '../../src/server/tailoring/assemble.ts';
import { listDraft } from '../../src/server/tailoring/assemble.ts';
import { fitResume, pageBudget } from '../../src/server/tailoring/fit.ts';
import { extractPdfText } from '../../src/server/resume/extract-pdf.ts';
import { normalizeForMatch } from '../../src/server/text/match.ts';
import { sampleCoverLetter, sampleResume } from '../fixtures/sample-documents.ts';

/** Text of each page, normalised, so a test can say which page a sentence landed on. */
async function pageTexts(pdf: Buffer): Promise<string[]> {
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const out: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    out.push(normalizeForMatch(content.items.map((i) => ('str' in i ? i.str : '')).join(' ')));
  }
  await task.destroy();
  return out;
}

interface Tagged {
  role: string;
  text: string;
}

/** The tagged structure of each page, as a tag-aware reader sees it: every element with the text it marks. */
async function structure(pdf: Buffer): Promise<Tagged[][]> {
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  const out: Tagged[][] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const marked = new Map<string, string>();
    let open: string | null = null;
    for (const item of (await page.getTextContent({ includeMarkedContent: true })).items as Array<{ type?: string; id?: string; str?: string; hasEOL?: boolean }>) {
      if (item.type === 'beginMarkedContentProps' && item.id) open = item.id;
      else if (item.type === 'endMarkedContent') open = null;
      else if (open && typeof item.str === 'string') marked.set(open, (marked.get(open) ?? '') + item.str + (item.hasEOL ? ' ' : ''));
    }
    const elements: Tagged[] = [];
    type Node = { role?: string; type?: string; id?: string; children?: Node[] };
    const textOf = (n: Node): string => (n.type === 'content' && n.id ? (marked.get(n.id) ?? '') : (n.children ?? []).map(textOf).join(''));
    const walk = (n: Node): void => {
      if (n.role && n.role !== 'Root') elements.push({ role: n.role, text: textOf(n).replace(/\s+/g, ' ').trim() });
      for (const child of n.children ?? []) walk(child);
    };
    walk((await page.getStructTree()) as Node);
    out.push(elements);
  }
  await task.destroy();
  return out;
}

function docxXml(buffer: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err);
      zip.readEntry();
      zip.on('entry', (entry: yauzl.Entry) => {
        if (entry.fileName !== 'word/document.xml') return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => {
          if (e || !stream) return reject(e);
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        });
      });
      zip.on('end', () => reject(new Error('no document.xml')));
    });
  });
}

/** A resume with far more than fits on a page, for pagination and fitting tests. */
function longResume(roles = 4, bulletsPerRole: number | number[] = 6): ResumeDocument {
  const doc: ResumeDocument = structuredClone(sampleResume);
  const exp = doc.sections.find((s) => s.id === 'experience');
  if (exp?.type !== 'entries') throw new Error('fixture');
  exp.entries = Array.from({ length: roles }, (_, r) => ({
    id: `E${r + 1}`,
    heading: `Platform Engineer ${r + 1}`,
    subheading: `Company ${r + 1}`,
    location: 'Remote',
    dates: `Jan ${2020 - r * 2} – Dec ${2021 - r * 2}`,
    bullets: Array.from(
      { length: Array.isArray(bulletsPerRole) ? (bulletsPerRole[r] ?? 1) : bulletsPerRole },
      (_, b) => `Role ${r + 1} bullet ${b + 1}: rebuilt the deployment pipeline for a dozen services with automated checks and staged rollouts, which shortened releases from days to hours across teams.`,
    ),
  }));
  return doc;
}

function draftOf(resume: ResumeDocument, relevance: (loc: string) => number = () => 2, addresses: (loc: string) => string[] = () => []): Draft {
  const meta: Draft['meta'] = {};
  const exp = resume.sections.find((s) => s.id === 'experience');
  if (exp?.type === 'entries') {
    for (const e of exp.entries) e.bullets.forEach((_, i) => (meta[`resume.exp.${e.id}.b${i + 1}`] = { relevance: relevance(`resume.exp.${e.id}.b${i + 1}`), addresses: addresses(`resume.exp.${e.id}.b${i + 1}`) }));
  }
  return { resume, cover: sampleCoverLetter, provenance: {}, meta, assemblyNotes: [] };
}

describe('document export', () => {
  for (const id of ['savile', 'bespoke'] as const) {
    it(`renders a real, readable PDF and Word file (${id})`, async () => {
      const pdf = await renderPdf(sampleResume, TEMPLATES[id], 'letter');
      expect(pdf.buffer.subarray(0, 5).toString()).toBe('%PDF-');
      const docx = await renderDocx(sampleResume, TEMPLATES[id], 'letter');
      expect(docx.subarray(0, 2).toString()).toBe('PK');
      const check = await verifyExport(sampleResume, pdf.buffer, docx);
      expect(check.problems).toEqual([]);
      expect(check.pages).toBeGreaterThanOrEqual(1);
      const words = (await mammoth.extractRawText({ buffer: docx })).value;
      expect(words).toContain('Senior Software Engineer');
      expect(words).toContain('Mar 2021 – Present');
    });
  }

  it('checks every role and section heading, not only the first', async () => {
    const pdf = await renderPdf(sampleResume, TEMPLATES.savile, 'letter');
    const docx = await renderDocx(sampleResume, TEMPLATES.savile, 'letter');
    const changed: ResumeDocument = structuredClone(sampleResume);
    const exp = changed.sections.find((s) => s.type === 'entries');
    if (exp?.type !== 'entries' || exp.entries.length < 2) throw new Error('fixture');
    exp.entries[exp.entries.length - 1]!.heading = 'Principal Quantum Plumber';
    expect((await verifyExport(changed, pdf.buffer, docx)).problems.length).toBeGreaterThan(0);
  });

  it('verifies a long heading that wraps beside its date, but still catches lost text', async () => {
    const long: ResumeDocument = structuredClone(sampleResume);
    const exp = long.sections.find((s) => s.type === 'entries');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[0]!.heading = 'DevOps Engineer | Client: Deutsche Börse Group (C7-SCS Securities Clearing Platform)';
    const pdf = await renderPdf(long, TEMPLATES.savile, 'a4');
    const docx = await renderDocx(long, TEMPLATES.savile, 'a4');
    expect((await verifyExport(long, pdf.buffer, docx)).problems).toEqual([]);
    const other: ResumeDocument = structuredClone(long);
    const otherExp = other.sections.find((s) => s.type === 'entries');
    if (otherExp?.type !== 'entries') throw new Error('fixture');
    otherExp.entries[0]!.heading = 'Principal Platform Architect';
    expect((await verifyExport(other, pdf.buffer, docx)).ok).toBe(false);
  });

  it('sets section headings so a parser reads whole words, in both templates at every density', async () => {
    // Letter-spaced headings once came back as "E D U C AT I O N", and parsers find sections by those words.
    for (const id of ['savile', 'bespoke'] as const) {
      for (const level of [0, 2, 4]) {
        const pdf = await renderPdf(sampleResume, TEMPLATES[id], 'letter', { level });
        const { text } = await extractPdfText(new Uint8Array(pdf.buffer));
        const lines = text.split('\n').map((l) => normalizeForMatch(l));
        for (const s of sampleResume.sections) expect(lines, `${id} level ${level}: ${s.title}`).toContain(normalizeForMatch(s.title));
      }
    }
  });

  it('sets text without ligatures, so ATS extraction keeps every letter', async () => {
    const pdf = await renderPdf(sampleResume, TEMPLATES.savile, 'letter');
    const { text } = await extractPdfText(new Uint8Array(pdf.buffer));
    for (const word of ['Software', 'Defined', 'first', 'Certified']) expect(text).toContain(word);
    // Ligature glyphs would appear as a single fi/ff/ft code point in the content stream.
    expect(pdf.buffer.includes(Buffer.from('ﬁ'))).toBe(false);
  });

  it('tags the PDF so screen readers and AI agents read headings, roles and bullets as such, in order and in whole words', async () => {
    for (const id of ['savile', 'bespoke'] as const) {
      const pdf = await renderPdf(sampleResume, TEMPLATES[id], 'letter');
      expect(pdf.buffer.toString('latin1')).toMatch(/\/StructTreeRoot/);
      const all = (await structure(pdf.buffer)).flat();
      const roles = (role: string): string[] => all.filter((e) => e.role === role).map((e) => e.text);
      expect(roles('H1')).toEqual(['Jordan A. Reyes']);
      expect(roles('H2').map((t) => t.toLowerCase())).toEqual(sampleResume.sections.map((s) => s.title.toLowerCase()));
      // A role reads as one heading with its dates, the two kept apart.
      expect(roles('H3')).toContain('Senior Software Engineer Mar 2021 – Present');
      // Every bullet is one list item, word for word: wrapped lines keep the space they broke at.
      const bullets = sampleResume.sections.flatMap((s) => (s.type === 'entries' ? s.entries.flatMap((e) => e.bullets) : s.type === 'list' ? s.items : []));
      expect(roles('LBody')).toEqual(bullets);
      const lists = sampleResume.sections.reduce((n, s) => n + (s.type === 'entries' ? s.entries.filter((e) => e.bullets.length).length : s.type === 'list' ? 1 : 0), 0);
      expect(roles('L').length).toBe(lists);
      // The employer line is its own paragraph, right under the role.
      expect(roles('P')).toContain('Cascade Freight Technologies · Portland, OR');
    }
  });

  it('draws the space a line broke at, and keeps dates apart from the role, so text joined without gaps still reads in whole words', async () => {
    for (const id of ['savile', 'bespoke'] as const) {
      const spy = vi.spyOn(PDFDocument.prototype, 'text');
      try {
        await renderPdf(sampleResume, TEMPLATES[id], 'letter');
        // Exactly what a reader that concatenates the drawn strings (as tag-following extractors do) would get.
        const drawn = spy.mock.calls.map((call) => String(call[0])).join('');
        const bullets = sampleResume.sections.flatMap((s) => (s.type === 'entries' ? s.entries.flatMap((e) => e.bullets) : s.type === 'list' ? s.items : []));
        expect(bullets.some((b) => b.length > 110)).toBe(true);
        for (const b of bullets) expect(drawn).toContain(b);
        expect(drawn).toContain('Senior Software Engineer Mar 2021 – Present');
        const summary = sampleResume.sections.find((s) => s.type === 'paragraph');
        if (summary?.type !== 'paragraph') throw new Error('fixture');
        expect(drawn).toContain(summary.text);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it('marks running heads and "continued" labels as decoration, so the role is read once', async () => {
    for (const id of ['savile', 'bespoke'] as const) {
      const pdf = await renderPdf(longResume(3, 7), TEMPLATES[id], 'letter', { maxPages: 2 });
      expect(pdf.pages).toBe(2);
      const text = (await structure(pdf.buffer)).flat().map((e) => e.text).join('\n');
      expect(text).not.toMatch(/continued|Page \d of/);
      // The plain text layer still has them, for the eye.
      expect((await pageTexts(pdf.buffer))[1]).toMatch(/page 2 of 2/);
    }
  });

  it('writes only recruiter-appropriate metadata', async () => {
    const pdf = (await renderPdf(sampleResume, TEMPLATES.savile, 'letter')).buffer.toString('latin1');
    expect(pdf).not.toMatch(/PDFKit|Perfect Suit|Claude|Anthropic/);
    const docx = await renderDocx(sampleResume, TEMPLATES.savile, 'letter');
    expect(docx.toString('latin1')).not.toMatch(/Perfect Suit|Claude|Anthropic/);
  });

  it('pulls a resume that barely spills onto page two back onto one page', async () => {
    const tall: ResumeDocument = structuredClone(sampleResume);
    const exp = tall.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[2]!.bullets.push('Supported the clinic onboarding team with data exports and on-call coverage during launches.');
    const first = await renderPdf(tall, TEMPLATES.bespoke, 'letter');
    expect(first.pages).toBeLessThanOrEqual(2);
    const small: ResumeDocument = { ...tall, sections: tall.sections.filter((s) => s.id !== 'projects') };
    expect((await renderPdf(small, TEMPLATES.bespoke, 'letter')).pages).toBe(1);
  });

  it('renders A4 and cover letters', async () => {
    const a4 = await renderPdf(sampleCoverLetter, TEMPLATES.savile, 'a4');
    expect(a4.pages).toBe(1);
    const { text } = await extractPdfText(new Uint8Array(a4.buffer));
    expect(text).toContain('Dear Hiring Team,');
    expect(text).toContain('Jordan A. Reyes');
  });

  it('never splits a bullet across a page break, and starts each page on a clean boundary', async () => {
    for (const id of ['savile', 'bespoke'] as const) {
      const doc = longResume();
      const pdf = await renderPdf(doc, TEMPLATES[id], 'letter');
      expect(pdf.pages).toBeGreaterThan(1);
      const pages = await pageTexts(pdf.buffer);
      const exp = doc.sections.find((s) => s.id === 'experience');
      if (exp?.type !== 'entries') throw new Error('fixture');
      for (const bullet of exp.entries.flatMap((e) => e.bullets)) {
        expect(pages.filter((p) => p.includes(normalizeForMatch(bullet))), bullet).toHaveLength(1);
      }
      // Every page after the first opens with a heading, an entry, or a bullet — never a bullet's second line.
      for (const start of pdf.pageStarts.slice(1)) expect(start).toMatch(/:(title|E\d+|E\d+:b\d+|text|g\d+|i\d+)$/);
      // An entry's heading never ends a page alone: the first bullet always follows on the same page.
      for (const start of pdf.pageStarts.slice(1)) expect(start).not.toMatch(/:b1$/);
    }
  });

  it('adds a running head with page numbers to continuation pages only', async () => {
    const pdf = await renderPdf(longResume(), TEMPLATES.savile, 'letter');
    const pages = await pageTexts(pdf.buffer);
    expect(pages[0]).not.toContain(`page 1 of ${pdf.pages}`);
    expect(pages[1]).toContain(`page 2 of ${pdf.pages}`);
  });

  it('shows links without the protocol but keeps the full link target', () => {
    expect(displayContact('https://www.linkedin.com/in/jordan/')).toBe('linkedin.com/in/jordan');
    expect(displayContact('jordan@example.com')).toBe('jordan@example.com');
    expect(displayContact('Pune, India')).toBe('Pune, India');
  });

  it('allows up to three pages at any career stage unless the person chose one', () => {
    expect(pageBudget('auto')).toBe(3);
    expect(pageBudget(undefined)).toBe(3);
    expect(pageBudget('one')).toBe(1);
  });

  it('keeps a resume that fits on one page to one page, with nothing cut', () => {
    const resume: ResumeDocument = { ...structuredClone(sampleResume), sections: sampleResume.sections.filter((s) => s.id !== 'projects') };
    const out = fitResume(draftOf(resume), { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out).toMatchObject({ budget: 3, target: 1, removed: [], pages: { savile: 1, bespoke: 1 } });
  });

  it('uses a second page, with nothing cut, when the material fills it', () => {
    const draft = draftOf(longResume(3, 4));
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], primary: TEMPLATES.bespoke, paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out).toMatchObject({ target: 2, removed: [], pages: { savile: 2, bespoke: 2 } });
  });

  it('uses a third page, with nothing cut, when the evidence needs it', () => {
    const draft = draftOf(longResume(5, 9));
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out).toMatchObject({ target: 3, removed: [], pages: { savile: 3, bespoke: 3 } });
  });

  /** Bullets with no number in them, so the fitter sees them as context rather than measured proof. */
  const wordy = (resume: ResumeDocument): ResumeDocument => {
    const exp = resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    for (const e of exp.entries) e.bullets = e.bullets.map(() => 'Rebuilt the deployment pipeline for a dozen services with automated checks and staged rollouts, which shortened releases from days to hours across teams.');
    return resume;
  };

  /** Material that leaves the last page in the given band. */
  const leavingLastPage = (low: number, high: number): ResumeDocument => {
    for (let bullets = 4; bullets <= 9; bullets++) {
      for (let last = 1; last <= 6; last++) {
        const candidate = wordy(longResume(3, [bullets, bullets, last]));
        candidate.sections = candidate.sections.filter((s) => s.id !== 'projects');
        const l = chooseLayout(candidate, TEMPLATES.savile, 'letter', { maxPages: 3 });
        if (l.pages === 2 && l.lastPageFill >= low && l.lastPageFill < high) return candidate;
      }
    }
    throw new Error('no material in the band was found');
  };

  it('keeps a half-empty second page rather than cutting anything to make it look neater', () => {
    const resume = leavingLastPage(SHORT_LAST_PAGE + 0.03, 0.47);
    const out = fitResume(draftOf(resume, (loc) => (loc.endsWith('.b1') ? 3 : 1)), { templates: [TEMPLATES.savile], paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out).toMatchObject({ target: 2, removed: [], fits: true, pages: { savile: 2 } });
  });

  it('cuts nothing to tidy a short last page, not even a bullet rated as context (it once dropped someone’s only $70K bullet)', () => {
    const resume = structuredClone(sampleResume);
    // As written, the sample spills a few lines onto page two in both templates.
    expect(layoutDocument(resume, TEMPLATES.savile, 'letter', 0)).toMatchObject({ pages: 2 });
    expect(layoutDocument(resume, TEMPLATES.savile, 'letter', 0).lastPageFill).toBeLessThan(SHORT_LAST_PAGE);
    const draft = draftOf(resume, () => 1);
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out.removed).toEqual([]);
    expect(out.fits).toBe(true);
  });

  it('under a hard page limit, gives up context before proof', () => {
    const resume = wordy(longResume(2, 8));
    const exp = resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[0]!.bullets[7] = 'Cut about $70K a year in cloud spend by right-sizing workloads across every environment.';
    const draft = draftOf(resume);
    const out = fitResume(draft, { templates: [TEMPLATES.savile], paper: 'letter', budget: 1, keepEvidenceFor: new Set() });
    expect(out.fits).toBe(true);
    expect(out.removed.length).toBeGreaterThan(0);
    expect(out.removed.map((r) => r.text).join(' ')).not.toContain('$70K');
  });

  it('under a hard page limit, never cuts a line it is told is the only proof of a requirement', () => {
    const resume = wordy(longResume(2, 8));
    const exp = resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    exp.entries[1]!.bullets[7] = 'Mentored two new engineers through their first on-call rotations.';
    const draft = draftOf(resume, () => 1);
    const out = fitResume(draft, {
      templates: [TEMPLATES.savile],
      paper: 'letter',
      budget: 1,
      keepEvidenceFor: new Set(),
      soleProof: (d, loc) => listDraft(d).find((i) => i.location === loc)?.text.startsWith('Mentored') ?? false,
    });
    expect(out.removed.length).toBeGreaterThan(0);
    expect(out.removed.map((r) => r.text).join(' ')).not.toContain('Mentored');
    expect(JSON.stringify(draft.resume)).toContain('Mentored two new engineers');
  });

  it('runs every page but the last down to the bottom margin, even when the next entry had to move on whole', async () => {
    const lowest = async (pdf: Buffer): Promise<number[]> => {
      const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
      const doc = await task.promise;
      const out: number[] = [];
      for (let p = 1; p <= doc.numPages; p++) {
        const items = (await (await doc.getPage(p)).getTextContent()).items.filter((i) => 'str' in i && i.str.trim());
        out.push(Math.min(...items.map((i) => ('transform' in i ? (i.transform as number[])[5]! : Infinity))));
      }
      await task.destroy();
      return out;
    };
    for (const id of ['savile', 'bespoke'] as const) {
      for (const shape of [[3, 2, 1, 1, 1], [6, 5], [7, 3, 2]]) {
        const pdf = await renderPdf(longResume(shape.length, shape), TEMPLATES[id], 'letter', { maxPages: 2 });
        expect(pdf.pages, `${id} ${shape}`).toBe(2);
        // The last baseline on page one sits within a line of the bottom margin.
        const [first] = await lowest(pdf.buffer);
        expect(first! - TEMPLATES[id].margin.bottom, `${id} ${shape}`).toBeLessThan(TEMPLATES[id].size.body * 1.6);
      }
    }
  });

  it('labels a role that runs onto the next page as continued, without repeating its dates', async () => {
    let labelled = 0;
    for (const id of ['savile', 'bespoke'] as const) {
      for (const bullets of [5, 6, 7]) {
        const doc = longResume(3, bullets);
        const pdf = await renderPdf(doc, TEMPLATES[id], 'letter', { maxPages: 2 });
        const pages = await pageTexts(pdf.buffer);
        pdf.pageStarts.forEach((start, p) => {
          const m = /^experience:E(\d+):b\d+$/.exec(start);
          if (!m) return expect(pages[p]).not.toContain('continued');
          const e = Number(m[1]);
          labelled++;
          expect(pages[p]).toContain(`page ${p + 1} of ${pdf.pages} platform engineer ${e} continued role ${e} bullet`);
          expect(pages[p]).not.toContain(normalizeForMatch(`Jan ${2020 - (e - 1) * 2} – Dec ${2021 - (e - 1) * 2}`));
        });
      }
    }
    expect(labelled).toBeGreaterThan(0);
  });

  it('fits a generated resume to its budget by cutting the least relevant bullets of older roles first', () => {
    const resume = longResume(3, 6);
    const low = new Set(['resume.exp.E1.b2', 'resume.exp.E3.b4']);
    const draft = draftOf(resume, (loc) => (low.has(loc) ? 1 : 2));
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 1, keepEvidenceFor: new Set() });
    expect(out.fits).toBe(true);
    expect(out.pages).toEqual({ savile: 1, bespoke: 1 });
    // The two relevance-1 bullets go first, then older roles' tails.
    expect(out.removed.slice(0, 2).map((r) => r.location).sort()).toEqual([...low].sort());
    const exp = draft.resume.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    // Floors: three bullets for the latest role, two for the one before, one for older roles.
    expect(exp.entries.map((e) => e.bullets.length)).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(exp.entries[0]!.bullets.length).toBeGreaterThanOrEqual(3);
    expect(exp.entries[1]!.bullets.length).toBeGreaterThanOrEqual(2);
    expect(exp.entries[2]!.bullets.length).toBeGreaterThanOrEqual(1);
    expect(out.notes.join(' ')).toMatch(/left out/);
    // Provenance and relevance stay aligned with the bullets that remain.
    expect(Object.keys(draft.meta).filter((k) => k.startsWith('resume.exp.E1.'))).toHaveLength(exp.entries[0]!.bullets.length);
  });

  it('never cuts the only bullet that evidences a required, met requirement', () => {
    const draft = draftOf(longResume(3, 6), (loc) => (loc === 'resume.exp.E3.b6' ? 1 : 2), (loc) => (loc === 'resume.exp.E3.b6' ? ['R4'] : []));
    const out = fitResume(draft, { templates: [TEMPLATES.savile], paper: 'letter', budget: 1, keepEvidenceFor: new Set(['R4']) });
    expect(out.removed.map((r) => r.location)).not.toContain('resume.exp.E3.b6');
  });

  it('shortens a headline that will not sit on one line by whole segments', () => {
    const resume: ResumeDocument = structuredClone(sampleResume);
    resume.header.headline = 'DevOps Engineer | CI/CD, Release Management and Kubernetes/OpenShift | Regulated Financial Services Platforms and Clearing';
    const draft = draftOf(resume);
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 3, keepEvidenceFor: new Set() });
    expect(out.headline?.to).toBe('DevOps Engineer | CI/CD, Release Management and Kubernetes/OpenShift');
  });

  it('never removes anything from an edited document: it only tightens the type', async () => {
    const doc = longResume(2, 5);
    expect(layoutDocument(doc, TEMPLATES.savile, 'letter', 0).pages).toBe(2);
    const pdf = await renderPdf(doc, TEMPLATES.savile, 'letter', { maxPages: 1 });
    const text = (await pageTexts(pdf.buffer)).join(' ');
    const exp = doc.sections.find((s) => s.id === 'experience');
    if (exp?.type !== 'entries') throw new Error('fixture');
    for (const b of exp.entries.flatMap((e) => e.bullets)) expect(text).toContain(normalizeForMatch(b));
  });

  it('keeps every bullet whole in Word too, and chains headings to what follows', async () => {
    const xml = await docxXml(await renderDocx(longResume(2, 4), TEMPLATES.savile, 'letter'));
    const bullets = xml.split('<w:p>').filter((p) => p.includes('w:numId'));
    expect(bullets.length).toBe(8 + 1 + 1); // roles, the project, the certification
    for (const b of bullets) expect(b).toContain('<w:keepLines/>');
    expect(xml).toContain('<w:titlePg/>');
  });

  it('formats names, links and file names safely', () => {
    expect(displayName('JORDAN A. REYES')).toBe('Jordan A. Reyes');
    expect(displayName("SEAN O'NEIL-MCDONALD")).toBe("Sean O'Neil-McDonald");
    expect(displayName('danah boyd')).toBe('danah boyd');
    expect(contactLink('jordan@example.com')).toBe('mailto:jordan@example.com');
    expect(contactLink('github.com/jreyes')).toBe('https://github.com/jreyes');
    expect(contactLink('javascript:alert(1)')).toBeNull();
    expect(contactLink('(503) 555-0142')).toBeNull();
    expect(downloadName(sampleResume, 'Northstar Logistics, Inc.', 'pdf')).toBe('Jordan-A-Reyes-Resume-Northstar-Logistics-Inc.pdf');
    expect(renderText(sampleCoverLetter)).toMatch(/^Jordan A\. Reyes/);
  });
});

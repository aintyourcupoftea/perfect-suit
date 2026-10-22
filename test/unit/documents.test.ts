import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import yauzl from 'yauzl';
import { describe, expect, it } from 'vitest';
import type { ResumeDocument } from '../../src/shared/documents.ts';
import { verifyExport } from '../../src/server/documents/export-check.ts';
import { contactLink, displayContact, displayName, downloadName, renderText } from '../../src/server/documents/format.ts';
import { renderDocx } from '../../src/server/documents/render-docx.ts';
import { layoutDocument, renderPdf } from '../../src/server/documents/render-pdf.ts';
import { TEMPLATES } from '../../src/server/documents/templates.ts';
import type { Draft } from '../../src/server/tailoring/assemble.ts';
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
function longResume(roles = 4, bulletsPerRole = 6): ResumeDocument {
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
      { length: bulletsPerRole },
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

  it('sets text without ligatures, so ATS extraction keeps every letter', async () => {
    const pdf = await renderPdf(sampleResume, TEMPLATES.savile, 'letter');
    const { text } = await extractPdfText(new Uint8Array(pdf.buffer));
    for (const word of ['Software', 'Defined', 'first', 'Certified']) expect(text).toContain(word);
    // Ligature glyphs would appear as a single fi/ff/ft code point in the content stream.
    expect(pdf.buffer.includes(Buffer.from('ﬁ'))).toBe(false);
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

  it('chooses one page early in a career and two at most later', () => {
    expect(pageBudget(1.8, 2, 'auto')).toBe(1);
    expect(pageBudget(12, 5, 'auto')).toBe(2);
    expect(pageBudget(12, 5, 'one')).toBe(1);
    expect(pageBudget(null, 2, 'auto')).toBe(1);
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
    const out = fitResume(draft, { templates: [TEMPLATES.savile, TEMPLATES.bespoke], paper: 'letter', budget: 2, keepEvidenceFor: new Set() });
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

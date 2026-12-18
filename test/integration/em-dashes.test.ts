import mammoth from 'mammoth';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TailoringOutput } from '../../src/shared/tailoring.ts';
import type { ApplicationView, FittingView, OperationView } from '../../src/web/lib/api.ts';
import { JOB_TEXT, resumePdf } from '../fixtures/build.ts';
import { makeTestApp, type TestApp } from '../helpers/app.ts';
import { aiFixture } from '../helpers/scripted-ai.ts';

/* Whatever the writer produces, no suit leaves Perfect Suit with an em dash. */

const EM = /[—―]/;

async function pdfText(pdf: Buffer): Promise<string> {
  const task = getDocument({ data: new Uint8Array(pdf), disableFontFace: true, verbosity: 0 });
  const doc = await task.promise;
  let text = '';
  for (let p = 1; p <= doc.numPages; p++) text += (await (await doc.getPage(p)).getTextContent()).items.map((i) => ('str' in i ? i.str : '')).join(' ');
  await task.destroy();
  return text;
}

/** The real captured output, with em dashes worked into every kind of field. */
function dashedOutput(): TailoringOutput {
  const out = structuredClone(aiFixture('suit-generate')) as TailoringOutput;
  out.resume.headline = 'Senior Backend Engineer — Go, Kafka';
  out.resume.summary = out.resume.summary.replace(/\. /, ' — ');
  for (const e of out.resume.experience) for (const b of e.bullets) b.text = b.text.replace(/, /, ' — ');
  out.resume.skillGroups[0]!.label = `${out.resume.skillGroups[0]!.label} — core`;
  out.coverLetter.paragraphs = out.coverLetter.paragraphs.map((p) => p.replace(/, /, ' — ').replace(/\. /, ' -- '));
  return out;
}

describe('no em dashes in any suit', () => {
  let t: TestApp;
  let app: ApplicationView;

  beforeAll(async () => {
    t = await makeTestApp();
    t.ai.respond('suit.generate', dashedOutput());
    await t.send('POST', '/api/privacy/acknowledge');
    await t.upload('/api/profile/resume', 'Jordan Reyes.pdf', await resumePdf(), 'application/pdf');
    await t.idle();
    const created = (await t.send('POST', '/api/fittings', { source: 'text', text: JOB_TEXT })).json() as { fitting: FittingView };
    await t.idle();
    const fitting = (await t.get(`/api/fittings/${created.fitting.id}`)).json() as FittingView;
    const hard = fitting.gap!.clarifications.find((c) => c.reason === 'hard_prerequisite')!;
    await t.send('POST', `/api/fittings/${fitting.id}/answers`, { answers: [{ requirementId: hard.requirementId, answer: 'yes', details: 'US citizen.' }] });
    const op = (await t.send('POST', `/api/fittings/${fitting.id}/generate`)).json().operation as OperationView;
    await t.idle();
    const done = (await t.get(`/api/operations/${op.id}`)).json() as OperationView;
    expect(done.status).toBe('succeeded');
    app = (await t.get(`/api/applications/${(done.result as { applicationId: string }).applicationId}`)).json() as ApplicationView;
  });
  afterAll(async () => {
    await t.close();
  });

  it('never shows the writer an em dash in its instructions', () => {
    for (const call of t.ai.calls.filter((c) => c.task.startsWith('suit.'))) expect(call.system).not.toMatch(EM);
  });

  it('saves both documents without one, says so in the checks, and keeps the meaning readable', () => {
    expect(JSON.stringify(app.documents)).not.toMatch(EM);
    expect(app.documents.resume!.current.content.kind === 'resume' && app.documents.resume!.current.content.header.headline).toBe('Senior Backend Engineer | Go, Kafka');
    const check = app.validation.checks.find((c) => c.id === 'dashes')!;
    expect(check.status).toBe('fixed');
    expect(check.detail).toMatch(/replaced/);
    expect(app.validation.passed).toBe(true);
    // Date ranges keep their en dash.
    expect(JSON.stringify(app.documents.resume!.current.content)).toMatch(/\d{4} – (?:Present|\w{3} \d{4})/);
  });

  it('writes PDF, Word and text files without one, for the resume and the letter', async () => {
    for (const kind of ['resume', 'cover_letter'] as const) {
      const pdf = await t.get(`/api/applications/${app.id}/documents/${kind}/file?format=pdf`);
      expect(await pdfText(pdf.rawPayload)).not.toMatch(EM);
      const docx = await t.get(`/api/applications/${app.id}/documents/${kind}/file?format=docx`);
      expect((await mammoth.extractRawText({ buffer: docx.rawPayload })).value).not.toMatch(EM);
      expect((await t.get(`/api/applications/${app.id}/documents/${kind}/file?format=txt`)).body).not.toMatch(EM);
    }
  });

  it('cleans suits saved before this change as they download, and the person’s own edits as they are saved', async () => {
    const row = t.ctx.db.get<{ id: string; content: string }>("SELECT id, content FROM documents WHERE application_id = ? AND kind = 'resume' ORDER BY revision_no LIMIT 1", app.id)!;
    const old = JSON.parse(row.content) as { header: { headline: string } };
    old.header.headline = 'Backend Engineer — from an older version';
    t.ctx.db.run('UPDATE documents SET content = ? WHERE id = ?', JSON.stringify(old), row.id);
    const meta = t.ctx.db.get<{ generation_meta: string }>('SELECT generation_meta FROM applications WHERE id = ?', app.id)!;
    t.ctx.db.run('UPDATE applications SET generation_meta = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(meta.generation_meta), layoutVersion: 2 }), app.id);
    const pdf = await t.get(`/api/applications/${app.id}/documents/resume/file?format=pdf&revision=original`);
    const text = await pdfText(pdf.rawPayload);
    expect(text).toContain('from an older version');
    expect(text).not.toMatch(EM);

    const edited = structuredClone(app.documents.resume!.current.content);
    if (edited.kind !== 'resume') throw new Error('kind');
    edited.header.headline = 'Backend Engineer — my own wording';
    const saved = (await t.send('PUT', `/api/applications/${app.id}/documents/resume`, { content: edited })).json() as { content: { header: { headline: string } } };
    expect(saved.content.header.headline).toBe('Backend Engineer | my own wording');
  });
});

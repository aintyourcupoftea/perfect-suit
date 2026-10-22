import { describe, expect, it } from 'vitest';
import { AppError } from '../../src/server/errors.ts';
import { normalizeResumeText } from '../../src/server/resume/normalize.ts';
import { detectKind, parseResumeFile, parseResumeText } from '../../src/server/resume/parse.ts';
import { imageOnlyPdf, RESUME_TEXT, resumeDocx, resumePdf, twoColumnPdf } from '../fixtures/build.ts';

async function failure(p: Promise<unknown>): Promise<AppError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return err as AppError;
  }
  throw new Error('expected a parse failure');
}

describe('resume parsing', () => {
  it('reads a text PDF in a worker and keeps its wording', async () => {
    const r = await parseResumeFile(await resumePdf());
    expect(r.report).toMatchObject({ kind: 'pdf', method: 'pdf-text', quality: 'good' });
    expect(r.report.pages).toBeGreaterThanOrEqual(1);
    expect(r.text).toContain('JORDAN A. REYES');
    expect(r.text).toContain('• Mentored 3 junior engineers; two were promoted within 18 months.');
    expect(r.report.words).toBeGreaterThan(300);
  });

  it('reads a Word document, including real bullets and the page header', async () => {
    const r = await parseResumeFile(await resumeDocx());
    expect(r.report.kind).toBe('docx');
    expect(r.text).toContain('jordan.reyes@example.com'); // lives in the page header
    expect(r.text).toMatch(/• Designed an idempotent shipment-event ingestion pipeline/);
    expect(r.report.warnings.join(' ')).toMatch(/page header/);
  });

  it('separates the columns of a two-column layout instead of interleaving them', async () => {
    const r = await parseResumeFile(await twoColumnPdf());
    expect(r.report.warnings.join(' ')).toMatch(/two-column/i);
    const skillsAt = r.text.indexOf('Design systems');
    const educationAt = r.text.indexOf('University of Washington');
    const experienceAt = r.text.indexOf('Led redesign of the patient intake flow');
    // Sidebar lines stay together, and are not spliced into experience lines.
    expect(skillsAt).toBeGreaterThan(-1);
    expect(educationAt).toBeGreaterThan(skillsAt);
    expect(r.text.split('\n').some((l) => l.includes('Figma') && l.includes('Lumen'))).toBe(false);
    expect(experienceAt).toBeGreaterThan(-1);
  });

  it('recognises a scanned/image-only PDF and offers a recovery path', async () => {
    const err = await failure(parseResumeFile(await imageOnlyPdf()));
    expect(err.code).toBe('RESUME_NO_TEXT');
    expect(err.action).toMatch(/paste/i);
  });

  it('reports password-protected, corrupt, legacy and unknown files clearly', async () => {
    expect((await failure(parseResumeFile(await resumePdf(RESUME_TEXT, { password: 'secret' })))).message).toMatch(/password/i);
    const truncated = (await resumePdf()).subarray(0, 600);
    expect((await failure(parseResumeFile(truncated))).code).toMatch(/RESUME_(UNREADABLE|NO_TEXT)/);
    const legacy = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(512)]);
    expect((await failure(parseResumeFile(legacy))).code).toBe('RESUME_LEGACY_DOC');
    expect((await failure(parseResumeFile(Buffer.from([0x00, 0xff, 0x13, 0x37, 0x00, 0x00, 0xfe])))).code).toBe('RESUME_UNSUPPORTED');
    const notDocx = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(64)]);
    expect((await failure(parseResumeFile(notDocx))).code).toBe('RESUME_UNREADABLE');
  });

  it('detects file types by content, not name', async () => {
    expect(detectKind(await resumePdf())).toBe('pdf');
    expect(detectKind(await resumeDocx())).toBe('docx');
    expect(detectKind(Buffer.from(RESUME_TEXT))).toBe('text');
  });

  it('accepts pasted text and rejects text too short to be a resume', () => {
    expect(parseResumeText(RESUME_TEXT).report.kind).toBe('text');
    expect(() => parseResumeText('Just a name and an email')).toThrow(/words/);
  });

  it('normalises bullets and whitespace without rewording', () => {
    expect(normalizeResumeText('  ▪   Built   things\n\n\n\n- Led   teams well\n')).toBe('• Built things\n\n• Led teams well');
  });
});

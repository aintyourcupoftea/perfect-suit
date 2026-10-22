import { Worker } from 'node:worker_threads';
import { AppError } from '../errors.ts';
import { countWords, garbledRatio, normalizeResumeText } from './normalize.ts';
import type { WorkerResult } from './parse-worker.ts';

export type ResumeSourceKind = 'pdf' | 'docx' | 'text';

export interface ParseReport {
  kind: ResumeSourceKind;
  method: string;
  pages: number | null;
  chars: number;
  words: number;
  quality: 'good' | 'partial' | 'poor';
  warnings: string[];
}

export interface ParsedResume {
  text: string;
  report: ParseReport;
}

export const MAX_RESUME_CHARS = 60_000;
const PARSE_TIMEOUT_MS = 30_000;

const RECOVERY = 'Upload the resume as a PDF exported from Word/Google Docs or as a .docx file — or paste the resume text instead.';

/** Identify the file by its content, not its name. */
export function detectKind(buffer: Buffer): 'pdf' | 'docx' | 'legacy-doc' | 'text' | 'unknown' {
  const head = buffer.subarray(0, 1024);
  if (head.includes(Buffer.from('%PDF-'))) return 'pdf';
  if (buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) return 'docx';
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]))) return 'legacy-doc';
  const sample = buffer.subarray(0, 4096).toString('utf8');
  // Plain UTF-8 text: no NULs and almost no replacement characters.
  if (!sample.includes('\u0000') && garbledRatio(sample) < 0.01) return 'text';
  return 'unknown';
}

function runWorker(kind: 'pdf' | 'docx', data: Buffer): Promise<WorkerResult> {
  return new Promise((resolve, reject) => {
    const copy = new Uint8Array(data); // detach from the caller's buffer
    const worker = new Worker(new URL('./parse-worker.ts', import.meta.url), {
      workerData: { kind, data: copy },
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 384, maxYoungGenerationSizeMb: 64, stackSizeMb: 8 },
    });
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      void worker.terminate();
      reject(new AppError('RESUME_PARSE_TIMEOUT', 'Reading this file took too long.', { status: 422, action: RECOVERY }));
    }, PARSE_TIMEOUT_MS);
    worker.once('message', (msg: WorkerResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(msg);
    });
    worker.once('error', () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new AppError('RESUME_UNREADABLE', 'This file could not be read.', { status: 422, action: RECOVERY }));
    });
    worker.once('exit', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new AppError('RESUME_UNREADABLE', `This file could not be read (reader exited with code ${code}).`, { status: 422, action: RECOVERY }));
    });
  });
}

function assess(text: string, kind: ResumeSourceKind, method: string, pages: number | null, extra: string[]): ParsedResume {
  const normalized = normalizeResumeText(text);
  const words = countWords(normalized);
  const garbled = garbledRatio(normalized);
  const warnings = [...extra];
  if (words < 60) {
    if (kind === 'pdf') {
      throw new AppError(
        'RESUME_NO_TEXT',
        'We could not find selectable text in this PDF. It is probably a scanned image or a picture of a resume.',
        { status: 422, action: 'Upload the original .docx, export a text-based PDF, or paste your resume text.' },
      );
    }
    throw new AppError('RESUME_TOO_SHORT', `Only ${words} words were found — that does not look like a full resume.`, {
      status: 422,
      action: RECOVERY,
    });
  }
  if (normalized.length > MAX_RESUME_CHARS) {
    throw new AppError('RESUME_TOO_LONG', 'This document is much longer than a resume (over 60,000 characters).', {
      status: 422,
      action: 'Upload your resume or CV only, not a portfolio or publication list.',
    });
  }
  let quality: ParseReport['quality'] = 'good';
  if (words < 150) {
    quality = 'partial';
    warnings.push(`Only ${words} words were found. Some content may be missing — check the extracted profile carefully.`);
  }
  if (garbled > 0.1) {
    quality = 'poor';
    warnings.push('Much of the text could not be decoded (unusual or embedded fonts). Consider uploading the .docx or pasting the text.');
  } else if (garbled > 0.01) {
    if (quality === 'good') quality = 'partial';
    warnings.push('Some characters could not be decoded. Check names, dates and symbols in the extracted profile.');
  }
  return { text: normalized, report: { kind, method, pages, chars: normalized.length, words, quality, warnings } };
}

export async function parseResumeFile(buffer: Buffer): Promise<ParsedResume> {
  const kind = detectKind(buffer);
  if (kind === 'legacy-doc') {
    throw new AppError('RESUME_LEGACY_DOC', 'Older Word (.doc) files are not supported.', {
      status: 415,
      action: 'In Word or Pages, use File → Save As → .docx (or export a PDF) and upload that file.',
    });
  }
  if (kind === 'unknown') {
    throw new AppError('RESUME_UNSUPPORTED', 'This file type is not supported.', {
      status: 415,
      action: 'Upload a PDF or .docx resume, or paste your resume text.',
    });
  }
  if (kind === 'text') {
    return assess(buffer.toString('utf8'), 'text', 'text', null, []);
  }
  const result = await runWorker(kind, buffer);
  if (!result.ok) {
    const messages: Record<string, string> = {
      encrypted: 'This PDF is password-protected.',
      too_many_pages: result.message,
      too_large: result.message,
      not_docx: 'This file is not a valid Word (.docx) document.',
    };
    throw new AppError('RESUME_UNREADABLE', messages[result.reason] ?? result.message, {
      status: 422,
      action: result.reason === 'encrypted' ? 'Remove the password (export a new PDF) and upload it again, or paste your resume text.' : RECOVERY,
    });
  }
  const extra: string[] = [];
  if (result.twoColumnPages > 0) {
    extra.push('A two-column layout was detected. Each column was read separately — please check that sections were kept together.');
  }
  if (result.method === 'docx-xml') extra.push('Text inside text boxes was included.');
  if (result.usedHeaders) extra.push('Details from the page header (often name and contact info) were included.');
  return assess(result.text, kind, result.method, result.pages, extra);
}

export function parseResumeText(text: string): ParsedResume {
  if (text.includes('\u0000')) throw new AppError('INVALID_TEXT', 'The pasted text contains invalid characters.', { status: 400 });
  return assess(text, 'text', 'pasted-text', null, []);
}

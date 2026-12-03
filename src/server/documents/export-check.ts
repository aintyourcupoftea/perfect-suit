import type { AnyDocument } from '../../shared/documents.ts';
import { extractDocxText } from '../resume/extract-docx.ts';
import { extractPdfText } from '../resume/extract-pdf.ts';
import { normalizeForMatch } from '../text/match.ts';
import { displayName } from './format.ts';

export interface ExportCheck {
  ok: boolean;
  problems: string[];
}

/** Text that must survive a round trip through the exported file: what a parser needs to rebuild the resume. */
function probes(doc: AnyDocument): string[] {
  const out = [displayName(doc.header.name)];
  if (doc.kind === 'resume') {
    // Every section heading (parsers find sections by them), every role and project, and the line each one leads with.
    for (const s of doc.sections) {
      out.push(s.title);
      if (s.type !== 'entries') continue;
      for (const e of s.entries) {
        out.push(e.heading);
        if (e.bullets[0]) out.push(e.bullets[0].slice(0, 60));
      }
    }
  } else if (doc.paragraphs[0]) {
    out.push(doc.paragraphs[0].slice(0, 60));
  }
  return out.map((p) => normalizeForMatch(p)).filter((p) => p.length > 0);
}

/**
 * A probe survives when its words come back in order. Other text may sit in
 * between: a heading that wraps beside a right-aligned date reads back as
 * "…Clearing Mar 2021 – Present Platform)", which is still fully extractable.
 * The last word may be a prefix, since bullet probes are cut at 60 characters.
 */
function survives(hay: string[], needle: string): boolean {
  const words = needle.split(' ');
  const maxGap = 12;
  for (let start = 0; start < hay.length; start++) {
    if (!matches(hay[start]!, words[0]!, words.length === 1)) continue;
    let at = start;
    let ok = true;
    for (let w = 1; w < words.length && ok; w++) {
      const last = w === words.length - 1;
      let found = -1;
      for (let j = at + 1; j <= Math.min(hay.length - 1, at + 1 + maxGap); j++) {
        if (matches(hay[j]!, words[w]!, last)) {
          found = j;
          break;
        }
      }
      if (found < 0) ok = false;
      else at = found;
    }
    if (ok) return true;
  }
  return false;
}

function matches(word: string, probe: string, prefix: boolean): boolean {
  return prefix ? word.startsWith(probe) : word === probe;
}

export function missing(text: string, needles: string[]): string[] {
  const hay = normalizeForMatch(text).split(' ');
  return needles.filter((n) => !survives(hay, n));
}

/**
 * Re-read the exported files and confirm the content is really there and
 * extractable (what an applicant tracking system will do with them).
 */
export async function verifyExport(doc: AnyDocument, pdf: Buffer, docx: Buffer): Promise<ExportCheck & { pages: number }> {
  const problems: string[] = [];
  const needles = probes(doc);
  let pages = 0;
  if (!pdf.subarray(0, 8).toString('latin1').startsWith('%PDF-')) problems.push('PDF file is not valid.');
  else {
    try {
      const r = await extractPdfText(new Uint8Array(pdf));
      pages = r.pages;
      const lost = missing(r.text, needles);
      if (lost.length) problems.push(`PDF text could not be read back (${lost.length} check${lost.length > 1 ? 's' : ''} failed).`);
    } catch {
      problems.push('PDF could not be read back.');
    }
  }
  try {
    const r = await extractDocxText(docx);
    const lost = missing(r.text, needles);
    if (lost.length) problems.push(`Word document text could not be read back (${lost.length} check${lost.length > 1 ? 's' : ''} failed).`);
  } catch {
    problems.push('Word document could not be read back.');
  }
  return { ok: problems.length === 0, problems, pages };
}

import { getDocument, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';

export const MAX_PDF_PAGES = 20;

interface Item {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfExtraction {
  text: string;
  pages: number;
  twoColumnPages: number;
}

export class PdfExtractError extends Error {
  readonly reason: 'encrypted' | 'corrupt' | 'too_many_pages';
  constructor(reason: PdfExtractError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

/** Group positioned text items into lines (top-to-bottom, left-to-right). */
function itemsToLines(items: Item[]): string[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Item[][] = [];
  for (const item of sorted) {
    const tolerance = Math.max(2, item.h * 0.45);
    const line = lines.find((l) => Math.abs(l[0]!.y - item.y) <= tolerance);
    if (line) line.push(item);
    else lines.push([item]);
  }
  return lines
    .sort((a, b) => b[0]!.y - a[0]!.y)
    .map((line) => {
      line.sort((a, b) => a.x - b.x);
      let out = '';
      let prevEnd: number | null = null;
      for (const it of line) {
        if (prevEnd !== null) {
          const gap = it.x - prevEnd;
          const space = Math.max(1.5, it.h * 0.18);
          if (gap > space && !out.endsWith(' ') && !it.str.startsWith(' ')) out += gap > it.h * 2.5 ? '   ' : ' ';
        }
        out += it.str;
        prevEnd = it.x + it.w;
      }
      return out.trimEnd();
    })
    .filter((l) => l.trim().length > 0);
}

/**
 * Detect a two-column layout: a vertical gutter in the middle half of the
 * page that no text crosses, with substantial text on both sides.
 */
function splitColumns(items: Item[], pageWidth: number): [Item[], Item[]] | null {
  if (items.length < 20) return null;
  const step = 2;
  let best: { start: number; end: number } | null = null;
  let runStart: number | null = null;
  for (let x = pageWidth * 0.22; x <= pageWidth * 0.78; x += step) {
    const crossed = items.some((it) => it.x < x && it.x + it.w > x);
    if (!crossed) {
      runStart ??= x;
      const run = { start: runStart, end: x };
      if (!best || run.end - run.start > best.end - best.start) best = run;
    } else {
      runStart = null;
    }
  }
  if (!best || best.end - best.start < 8) return null;
  const gutter = (best.start + best.end) / 2;
  const left = items.filter((it) => it.x + it.w <= gutter);
  const right = items.filter((it) => it.x >= gutter);
  const minShare = items.length * 0.2;
  if (left.length < minShare || right.length < minShare) return null;
  // Both columns must span a meaningful vertical range (not a single table row).
  const span = (arr: Item[]): number => Math.max(...arr.map((i) => i.y)) - Math.min(...arr.map((i) => i.y));
  if (span(left) < 150 || span(right) < 150) return null;
  return [left, right];
}

export async function extractPdfText(data: Uint8Array): Promise<PdfExtraction> {
  const task = getDocument({
    data,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc: PDFDocumentProxy;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    const name = (err as { name?: string }).name ?? '';
    if (name === 'PasswordException') throw new PdfExtractError('encrypted', 'This PDF is password-protected.');
    throw new PdfExtractError('corrupt', 'This PDF could not be opened. It may be damaged.');
  }
  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new PdfExtractError('too_many_pages', `This PDF has ${doc.numPages} pages; resumes over ${MAX_PDF_PAGES} pages are not supported.`);
    }
    const pageTexts: string[] = [];
    let twoColumnPages = 0;
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: Item[] = [];
      for (const raw of content.items) {
        if (!('str' in raw) || raw.str.length === 0) continue;
        const t = raw.transform as number[];
        items.push({ str: raw.str, x: t[4]!, y: t[5]!, w: raw.width, h: Math.abs(raw.height || t[3]! || 10) });
      }
      const columns = splitColumns(items, viewport.width);
      if (columns) {
        twoColumnPages++;
        pageTexts.push([...itemsToLines(columns[0]), '', ...itemsToLines(columns[1])].join('\n'));
      } else {
        pageTexts.push(itemsToLines(items).join('\n'));
      }
      page.cleanup();
    }
    return { text: pageTexts.join('\n\n'), pages: doc.numPages, twoColumnPages };
  } finally {
    await task.destroy();
  }
}

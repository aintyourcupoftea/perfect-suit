import { parentPort, workerData } from 'node:worker_threads';
import { extractDocxText, DocxExtractError } from './extract-docx.ts';
import { extractPdfText, PdfExtractError } from './extract-pdf.ts';

interface Input {
  kind: 'pdf' | 'docx';
  data: Uint8Array;
}

export type WorkerResult =
  | { ok: true; text: string; pages: number | null; method: string; twoColumnPages: number; usedHeaders: boolean }
  | { ok: false; reason: string; message: string };

async function main(): Promise<WorkerResult> {
  const input = workerData as Input;
  try {
    if (input.kind === 'pdf') {
      const r = await extractPdfText(input.data);
      return { ok: true, text: r.text, pages: r.pages, method: 'pdf-text', twoColumnPages: r.twoColumnPages, usedHeaders: false };
    }
    const r = await extractDocxText(Buffer.from(input.data));
    return { ok: true, text: r.text, pages: null, method: r.method, twoColumnPages: 0, usedHeaders: r.usedHeaders };
  } catch (err) {
    if (err instanceof PdfExtractError || err instanceof DocxExtractError) return { ok: false, reason: err.reason, message: err.message };
    return { ok: false, reason: 'corrupt', message: 'The file could not be read.' };
  }
}

parentPort?.postMessage(await main());

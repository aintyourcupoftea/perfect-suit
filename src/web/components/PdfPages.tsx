import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { useEffect, useRef, useState } from 'react';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Points to CSS pixels: a page is shown at most at its real size. */
const PX = 96 / 72;

interface RenderedPage {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
}

/**
 * The PDF itself, page by page, on paper sheets: exactly what downloads,
 * including where each page breaks. Pages render off screen and swap in
 * together, so a live preview doesn't flicker while the person types.
 */
export function PdfPages({ data, label, onPages, onError }: { data: ArrayBuffer | null; label: string; onPages?: (n: number) => void; onError?: () => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [pages, setPages] = useState<RenderedPage[] | null>(null);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const update = (): void => setWidth(Math.round(el.clientWidth / 8) * 8);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!data || width === 0) return;
    let cancelled = false;
    // pdf.js takes ownership of the bytes it is given, so hand it a copy.
    const task = getDocument({ data: new Uint8Array(data.slice(0)), verbosity: 0 });
    void (async () => {
      const pdf = await task.promise;
      const out: RenderedPage[] = [];
      const dpr = window.devicePixelRatio || 1;
      for (let n = 1; n <= pdf.numPages && !cancelled; n++) {
        const page = await pdf.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const css = Math.min(width, base.width * PX) / base.width;
        const viewport = page.getViewport({ scale: css * dpr });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({ canvas, viewport }).promise;
        out.push({ canvas, width: base.width * css, height: base.height * css });
      }
      if (!cancelled) {
        setPages(out);
        onPages?.(out.length);
      }
    })().catch(() => {
      if (!cancelled) onError?.();
    });
    return () => {
      cancelled = true;
      void task.destroy();
    };
    // onPages/onError are notifications; a new callback identity must not re-render the PDF.
  }, [data, width]);

  const n = pages?.length ?? 0;
  return (
    <div ref={frame} className="pdf-pages">
      {pages?.map((p, i) => (
        <figure key={i} className="pdf-page">
          <div
            className="sheet pdf-sheet"
            style={{ width: p.width, height: p.height }}
            role="img"
            aria-label={`${label}, page ${i + 1} of ${n}`}
            ref={(el) => {
              if (el && el.firstChild !== p.canvas) el.replaceChildren(p.canvas);
            }}
          />
          {n > 1 && <figcaption className="xs faint">Page {i + 1} of {n}</figcaption>}
        </figure>
      ))}
      {!pages && <div className="sheet pdf-sheet pdf-sheet-loading" style={{ width: Math.min(width || 816, 816), aspectRatio: '612 / 792' }} aria-busy="true" aria-label={`${label} is loading`} />}
    </div>
  );
}

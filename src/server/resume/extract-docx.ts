import * as cheerio from 'cheerio';
import mammoth from 'mammoth';
import yauzl from 'yauzl';

const MAX_ENTRIES = 2000;
const MAX_TOTAL_UNCOMPRESSED = 80 * 1024 * 1024;
const MAX_ENTRY_UNCOMPRESSED = 40 * 1024 * 1024;

export class DocxExtractError extends Error {
  readonly reason: 'not_docx' | 'corrupt' | 'too_large';
  constructor(reason: DocxExtractError['reason'], message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface DocxExtraction {
  text: string;
  method: 'docx-html' | 'docx-xml';
  usedHeaders: boolean;
}

/**
 * Inspect the ZIP container before handing it to any parser: bound the entry
 * count and declared uncompressed sizes (zip-bomb defence) and pull out the
 * XML parts we read directly.
 */
function readZipParts(buffer: Buffer): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) return reject(new DocxExtractError('corrupt', 'This Word file could not be opened. It may be damaged.'));
      const parts = new Map<string, string>();
      let entries = 0;
      let total = 0;
      let foundDocument = false;
      const wanted = (name: string): boolean => /^word\/(document|header\d*|footer\d*)\.xml$/.test(name);
      zip.on('error', () => reject(new DocxExtractError('corrupt', 'This Word file could not be read.')));
      zip.on('entry', (entry: yauzl.Entry) => {
        entries++;
        total += entry.uncompressedSize;
        if (entries > MAX_ENTRIES || total > MAX_TOTAL_UNCOMPRESSED || entry.uncompressedSize > MAX_ENTRY_UNCOMPRESSED) {
          zip.close();
          return reject(new DocxExtractError('too_large', 'This Word file is unusually large inside and was not processed.'));
        }
        if (entry.fileName === 'word/document.xml') foundDocument = true;
        if (!wanted(entry.fileName)) return zip.readEntry();
        zip.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) return reject(new DocxExtractError('corrupt', 'This Word file could not be read.'));
          const chunks: Buffer[] = [];
          stream.on('data', (c: Buffer) => chunks.push(c));
          stream.on('error', () => reject(new DocxExtractError('corrupt', 'This Word file could not be read.')));
          stream.on('end', () => {
            parts.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
            zip.readEntry();
          });
        });
      });
      zip.on('end', () => {
        if (!foundDocument) return reject(new DocxExtractError('not_docx', 'This file is not a Word (.docx) document.'));
        resolve(parts);
      });
      zip.readEntry();
    });
  });
}

const decodeXml = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');

/** Paragraph text straight from WordprocessingML, including text boxes. */
export function xmlParagraphs(xml: string): string[] {
  // Drawing fallbacks duplicate text-box content; keep only the primary choice.
  const body = xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, '');
  const paragraphs: string[] = [];
  const pRe = /<w:p[ >][\s\S]*?<\/w:p>/g;
  for (const match of body.matchAll(pRe)) {
    const p = match[0];
    let text = '';
    for (const token of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br\/>/g)) {
      if (token[0] === '<w:tab/>') text += ' ';
      else if (token[0] === '<w:br/>') text += '\n';
      else text += decodeXml(token[1] ?? '');
    }
    const isList = /<w:numPr>/.test(p);
    const clean = text.trim();
    if (clean) paragraphs.push(isList ? `• ${clean}` : clean);
  }
  return paragraphs;
}

function htmlToText(html: string): string {
  const $ = cheerio.load(`<body>${html}</body>`);
  const lines: string[] = [];
  const walk = (el: cheerio.Cheerio<never>): void => {
    el.children().each((_, child) => {
      const node = $(child);
      const tag = (child as { tagName?: string }).tagName?.toLowerCase();
      if (!tag) return;
      if (tag === 'ul' || tag === 'ol') {
        node.children('li').each((__, li) => {
          const liNode = $(li);
          const nested = liNode.children('ul,ol');
          nested.remove();
          const t = liNode.text().replace(/\s+/g, ' ').trim();
          if (t) lines.push(`• ${t}`);
          if (nested.length) walk(nested.parent() as cheerio.Cheerio<never>);
        });
        return;
      }
      if (tag === 'table') {
        node.find('tr').each((__, tr) => {
          const cells = $(tr)
            .children('td,th')
            .map((___, td) => $(td).text().replace(/\s+/g, ' ').trim())
            .get()
            .filter(Boolean);
          if (cells.length) lines.push(cells.join(' | '));
        });
        return;
      }
      if (/^(p|h[1-6]|li|div|blockquote)$/.test(tag)) {
        const t = node.text().replace(/\s+/g, ' ').trim();
        if (t) lines.push(t);
        if (/^h[1-6]$/.test(tag)) lines.push('');
        return;
      }
      walk(node as cheerio.Cheerio<never>);
    });
  };
  walk($('body') as cheerio.Cheerio<never>);
  return lines.join('\n');
}

export async function extractDocxText(buffer: Buffer): Promise<DocxExtraction> {
  const parts = await readZipParts(buffer);
  let html = '';
  try {
    const result = await mammoth.convertToHtml({ buffer }, { includeDefaultStyleMap: true });
    html = result.value;
  } catch {
    html = '';
  }
  const viaHtml = htmlToText(html);
  const docXml = parts.get('word/document.xml') ?? '';
  const viaXml = xmlParagraphs(docXml).join('\n');

  // Text boxes and some templates are invisible to mammoth; fall back to the XML.
  const useXml = viaXml.replace(/\s/g, '').length > viaHtml.replace(/\s/g, '').length * 1.3;
  let text = useXml ? viaXml : viaHtml;

  // Many resumes put the name and contact details in the page header.
  const headerLines: string[] = [];
  for (const [name, xml] of parts) {
    if (!/^word\/header\d*\.xml$/.test(name)) continue;
    for (const line of xmlParagraphs(xml)) if (!text.includes(line) && !headerLines.includes(line)) headerLines.push(line);
  }
  if (headerLines.length) text = `${headerLines.join('\n')}\n\n${text}`;
  return { text, method: useXml ? 'docx-xml' : 'docx-html', usedHeaders: headerLines.length > 0 };
}

import { AlignmentType, Document, Footer, Header, LevelFormat, Packer, Paragraph, TextRun } from 'docx';
import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const RESUME_TEXT = readFileSync(join(here, 'resume-jordan-reyes.txt'), 'utf8');
export const JOB_TEXT = readFileSync(join(here, 'job-northstar-backend.txt'), 'utf8');

function collect(doc: PDFKit.PDFDocument): Promise<Buffer> {
  const chunks: Buffer[] = [];
  return new Promise((resolve) => {
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.end();
  });
}

/** A plain single-column resume PDF, like one exported from Word. */
export function resumePdf(text = RESUME_TEXT, opts: { password?: string } = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER', margin: 54, ...(opts.password ? { userPassword: opts.password, ownerPassword: `${opts.password}-owner` } : {}) });
  doc.font('Helvetica').fontSize(10);
  for (const line of text.split('\n')) doc.text(line || ' ', { width: 504 });
  return collect(doc);
}

/** A two-column resume: sidebar (skills, education) on the left, experience on the right. */
export function twoColumnPdf(): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER', margin: 40 });
  doc.font('Helvetica-Bold').fontSize(18).text('Priya Natarajan', 40, 40, { width: 530 });
  const sidebar = [
    'SKILLS', 'Figma', 'User research', 'Prototyping', 'Design systems', 'Accessibility (WCAG 2.2)', '',
    'EDUCATION', 'BA Interaction Design', 'University of Washington', '2014 – 2018', '',
    'LANGUAGES', 'English, Tamil',
  ];
  const main = [
    'EXPERIENCE', 'Senior Product Designer — Lumen Health', 'Apr 2021 – Present',
    'Led redesign of the patient intake flow, reducing drop-off by 31% across 2.4M annual sessions.',
    'Built and maintained the company design system used by 6 product teams.',
    'Ran 40+ moderated usability sessions with patients and clinicians.', '',
    'Product Designer — Parcel & Pine', 'Jul 2018 – Mar 2021',
    'Designed the checkout experience for a marketplace with 300k monthly buyers.',
    'Partnered with engineering to ship accessible components meeting WCAG AA.',
    'Introduced weekly design critiques adopted by the whole product org.', '',
    'PROJECTS', 'Open-source icon set for healthcare UIs (1,100 stars).',
  ];
  doc.font('Helvetica').fontSize(10);
  let y = 90;
  for (const line of sidebar) {
    doc.text(line || ' ', 40, y, { width: 150 });
    y += 16;
  }
  y = 90;
  for (const line of main) {
    doc.text(line || ' ', 230, y, { width: 340 });
    y = doc.y + 4;
  }
  return collect(doc);
}

/** A PDF with no text layer at all (like a scanned image). */
export function imageOnlyPdf(): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'LETTER', margin: 54 });
  for (let i = 0; i < 40; i++) doc.rect(54, 60 + i * 16, 300 + (i % 5) * 30, 8).fill('#333333');
  return collect(doc);
}

/** A Word resume with real bullet numbering and the contact line in the page header. */
export async function resumeDocx(text = RESUME_TEXT): Promise<Buffer> {
  const lines = text.split('\n');
  const [name, headline, contact, ...rest] = lines;
  const children = rest.map((line) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('•')) {
      return new Paragraph({ numbering: { reference: 'b', level: 0 }, children: [new TextRun(trimmed.replace(/^•\s*/, ''))] });
    }
    const isHeading = trimmed.length > 0 && trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
    return new Paragraph({ children: [new TextRun({ text: trimmed, bold: isHeading })] });
  });
  const doc = new Document({
    numbering: {
      config: [{ reference: 'b', levels: [{ level: 0, format: LevelFormat.BULLET, text: '•', alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 360, hanging: 260 } } } }] }],
    },
    sections: [
      {
        headers: { default: new Header({ children: [new Paragraph({ children: [new TextRun(contact ?? '')] })] }) },
        footers: { default: new Footer({ children: [new Paragraph('Page')] }) },
        children: [new Paragraph({ children: [new TextRun({ text: name ?? '', bold: true, size: 32 })] }), new Paragraph(headline ?? ''), ...children],
      },
    ],
  });
  return Packer.toBuffer(doc);
}

import { z } from 'zod';

/*
 * Renderer-neutral document model. The same JSON drives the in-app preview,
 * the editor, and the PDF/DOCX exporters, so a template change never touches
 * the generation pipeline.
 */

const Line = z.string().max(1200);

export const DocEntrySchema = z.object({
  id: z.string().max(40),
  heading: z.string().max(200),
  subheading: z.string().max(200).nullable(),
  location: z.string().max(200).nullable(),
  dates: z.string().max(80).nullable(),
  bullets: z.array(Line).max(20),
});
export type DocEntry = z.infer<typeof DocEntrySchema>;

const SectionBase = { id: z.string().max(40), title: z.string().max(80) };

export const DocSectionSchema = z.discriminatedUnion('type', [
  z.object({ ...SectionBase, type: z.literal('paragraph'), text: z.string().max(3000) }),
  z.object({ ...SectionBase, type: z.literal('entries'), entries: z.array(DocEntrySchema).max(40) }),
  z.object({
    ...SectionBase,
    type: z.literal('groups'),
    groups: z.array(z.object({ label: z.string().max(80), items: z.array(z.string().max(80)).max(40) })).max(12),
  }),
  z.object({ ...SectionBase, type: z.literal('list'), items: z.array(Line).max(40) }),
]);
export type DocSection = z.infer<typeof DocSectionSchema>;

export const ResumeDocumentSchema = z.object({
  kind: z.literal('resume'),
  header: z.object({
    name: z.string().max(120),
    headline: z.string().max(200).nullable(),
    contact: z.array(z.string().max(200)).max(8),
  }),
  sections: z.array(DocSectionSchema).max(12),
});
export type ResumeDocument = z.infer<typeof ResumeDocumentSchema>;

export const CoverLetterDocumentSchema = z.object({
  kind: z.literal('cover_letter'),
  header: z.object({ name: z.string().max(120), contact: z.array(z.string().max(200)).max(8) }),
  date: z.string().max(60),
  recipient: z.array(z.string().max(200)).max(5),
  salutation: z.string().max(200),
  paragraphs: z.array(z.string().max(2500)).min(1).max(8),
  closing: z.string().max(80),
  signature: z.string().max(120),
});
export type CoverLetterDocument = z.infer<typeof CoverLetterDocumentSchema>;

export type AnyDocument = ResumeDocument | CoverLetterDocument;
export type DocumentKind = AnyDocument['kind'];

export const TEMPLATE_IDS = ['savile', 'bespoke'] as const;
export type TemplateId = (typeof TEMPLATE_IDS)[number];
export const TemplateIdSchema = z.enum(TEMPLATE_IDS);

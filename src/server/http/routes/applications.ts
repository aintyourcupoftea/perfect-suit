import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { TemplateIdSchema } from '../../../shared/documents.ts';
import type { AppContext } from '../../context.ts';
import { parseInput } from '../validate.ts';
import { attachment, requirePrivacy } from './profile.ts';

const IdParam = z.object({ id: z.string().uuid() });
const KindParam = z.object({ id: z.string().uuid(), kind: z.enum(['resume', 'cover_letter']) });
const FileQuery = z.object({
  format: z.enum(['pdf', 'docx', 'txt']).default('pdf'),
  revision: z.union([z.enum(['original', 'latest']), z.coerce.number().int().min(1)]).default('latest'),
  template: TemplateIdSchema.optional(),
});

export function registerApplicationRoutes(app: FastifyInstance, ctx: AppContext): void {
  app.get('/api/applications', async () => {
    const saved = ctx.suitFolders.savedIds();
    return ctx.applications.list().map((a) => ({ ...a, inFolder: saved.has(a.id) }));
  });

  app.get('/api/applications/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return { ...ctx.applications.get(id), screeningOperation: ctx.operations.findActive('suit.screen', id), saved: ctx.suitFolders.saved(id) };
  });

  // Save the suit's PDFs into its own folder on disk; saving again replaces them in place.
  app.post('/api/applications/:id/folder', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    const body = parseInput(z.object({ template: TemplateIdSchema.optional(), replaceNewer: z.boolean().optional() }).strict(), req.body ?? {});
    return ctx.suitFolders.save(id, body);
  });

  app.post('/api/applications/:id/folder/reveal', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    ctx.suitFolders.reveal(id);
    return { ok: true };
  });

  // The suit folder itself: where it is, choosing another, and opening it.
  app.get('/api/suit-folder', async () => ctx.suitFolders.rootView());

  app.put('/api/suit-folder', async (req) => {
    const body = parseInput(z.object({ path: z.string().trim().min(1).max(1024).nullable() }).strict(), req.body);
    ctx.suitFolders.setRoot(body.path);
    return ctx.suitFolders.rootView();
  });

  app.post('/api/suit-folder/reveal', async () => {
    ctx.suitFolders.revealRoot();
    return { ok: true };
  });

  // Perfect Suit files sitting in Downloads, and moving them into the suit folder.
  app.get('/api/downloads/tidy', async () => ctx.suitFolders.downloads());

  app.post('/api/downloads/tidy', async (req) => {
    const body = parseInput(z.object({ names: z.array(z.string().min(1).max(255)).min(1).max(2000) }).strict(), req.body);
    return ctx.suitFolders.tidyDownloads(body.names);
  });

  // Run the blind panel on the suit's latest resume: for suits made earlier, and after an edit.
  app.post('/api/applications/:id/screen', async (req) => {
    requirePrivacy(ctx);
    const { id } = parseInput(IdParam, req.params);
    return { operation: ctx.screening.start(id) };
  });

  app.put('/api/applications/:id/documents/:kind', async (req) => {
    const { id, kind } = parseInput(KindParam, req.params);
    const body = parseInput(z.object({ content: z.unknown() }), req.body);
    return ctx.applications.saveDocument(id, kind, body.content);
  });

  app.get('/api/applications/:id/documents/:kind/file', async (req, reply) => {
    const { id, kind } = parseInput(KindParam, req.params);
    const q = parseInput(FileQuery, req.query);
    const f = await ctx.applications.file(id, kind, q.format, q.revision, q.template);
    return attachment(reply, f.filename, f.mime).send(f.data);
  });

  app.post('/api/applications/:id/documents/:kind/preview', async (req, reply) => {
    const { id, kind } = parseInput(KindParam, req.params);
    const body = parseInput(z.object({ content: z.unknown(), template: TemplateIdSchema.optional() }), req.body);
    const f = await ctx.applications.preview(id, kind, body.content, body.template);
    return reply.header('content-type', 'application/pdf').header('x-pages', String(f.pages)).send(f.data);
  });

  app.delete('/api/applications/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    ctx.applications.delete(id);
    return { ok: true };
  });

  app.delete('/api/applications', async (req) => {
    parseInput(z.object({ confirm: z.literal('CLEAR HISTORY') }), req.body);
    return { deleted: ctx.applications.clear() };
  });
}

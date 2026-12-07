import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { ProfileUpdateSchema } from '../../../shared/profile.ts';
import type { AppContext } from '../../context.ts';
import { AppError } from '../../errors.ts';
import { parseResumeFile, parseResumeText } from '../../resume/parse.ts';
import { parseInput } from '../validate.ts';

export function requirePrivacy(ctx: AppContext): void {
  if (!ctx.settings.privacyAcknowledged()) {
    throw new AppError('PRIVACY_NOTICE_REQUIRED', 'Please review the privacy notice before using AI features.', {
      status: 412,
      action: 'Read and accept the notice in Settings → Privacy.',
    });
  }
}

const IdParam = z.object({ id: z.string().uuid() });

/** Real numbers and detail the person adds about a line of their work, so future resumes can say them. */
const ProofSchema = z.object({
  items: z
    .array(z.object({ key: z.string().min(1).max(60), topic: z.string().min(1).max(500), details: z.string().trim().min(1).max(1200) }))
    .min(1)
    .max(20),
});

export function attachment(reply: FastifyReply, filename: string, mime: string): FastifyReply {
  const ascii = filename.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return reply
    .header('content-type', mime)
    .header('content-disposition', `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
}

export function registerProfileRoutes(app: FastifyInstance): void {
  app.get('/api/profile', async (req) => ({ profile: req.ctx.profiles.active(), versions: req.ctx.profiles.listVersions() }));

  app.post('/api/profile/resume', async (req) => {
    requirePrivacy(req.ctx);
    const file = await req.file();
    if (!file) throw new AppError('NO_FILE', 'Choose a PDF or Word file to upload.', { status: 400 });
    const buffer = await file.toBuffer(); // throws 413 when the size limit is exceeded
    if (file.file.truncated) throw new AppError('TOO_LARGE', 'That file is larger than 10 MB.', { status: 413 });
    const parsed = await parseResumeFile(buffer);
    const name = (file.filename || 'resume').slice(0, 200);
    const { version, reused } = req.ctx.profiles.ingest(parsed, { name, mime: file.mimetype, file: buffer });
    const operation = reused && version.status !== 'parsed' && version.status !== 'failed' ? null : req.ctx.profiles.startAnalysis(version.id);
    return { version, reused, operation };
  });

  app.post('/api/profile/resume-text', async (req) => {
    requirePrivacy(req.ctx);
    const body = parseInput(z.object({ text: z.string().min(1).max(60_000), label: z.string().max(100).optional() }), req.body);
    const parsed = parseResumeText(body.text);
    const { version, reused } = req.ctx.profiles.ingest(parsed, { name: body.label?.trim() || 'Pasted resume text', mime: 'text/plain', file: null });
    const operation = reused && version.status !== 'parsed' && version.status !== 'failed' ? null : req.ctx.profiles.startAnalysis(version.id);
    return { version, reused, operation };
  });

  app.get('/api/profile/versions', async (req) => req.ctx.profiles.listVersions());

  app.get('/api/profile/versions/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    const view = req.ctx.profiles.view(id);
    if (!view) throw new AppError('NOT_FOUND', 'That resume version was not found.', { status: 404 });
    return view;
  });

  app.post('/api/profile/versions/:id/analyze', async (req) => {
    requirePrivacy(req.ctx);
    const { id } = parseInput(IdParam, req.params);
    const body = parseInput(z.object({ force: z.boolean().optional() }).optional(), req.body ?? {});
    return { operation: req.ctx.profiles.startAnalysis(id, { force: body?.force }) };
  });

  app.post('/api/profile/versions/:id/activate', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    return req.ctx.profiles.activate(id);
  });

  app.delete('/api/profile/versions/:id', async (req) => {
    const { id } = parseInput(IdParam, req.params);
    req.ctx.profiles.deleteVersion(id);
    return { ok: true };
  });

  app.get('/api/profile/versions/:id/file', async (req, reply) => {
    const { id } = parseInput(IdParam, req.params);
    const f = req.ctx.profiles.resumeFile(id);
    return attachment(reply, f.name, f.mime).send(f.data);
  });

  app.post('/api/profile/proof', async (req) => {
    const { items } = parseInput(ProofSchema, req.body);
    req.ctx.profiles.recordConfirmations(items.map((i) => ({ conceptKey: i.key, label: `Proof: ${i.topic}`.slice(0, 120), status: 'confirmed', years: null, details: i.details })));
    return { profile: req.ctx.profiles.active() };
  });

  app.patch('/api/profile', async (req) => {
    const body = parseInput(ProfileUpdateSchema, req.body);
    return req.ctx.profiles.update(body);
  });
}

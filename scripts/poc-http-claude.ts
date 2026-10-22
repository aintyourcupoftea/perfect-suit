/**
 * Proof of concept / diagnostic: browser-style HTTP request -> local loopback
 * server -> the user's own Claude Code (print mode, structured output).
 *
 * Uses the production provider and request guards, but nothing else, so it
 * isolates the integration. Run with `npm run poc`, then:
 *   curl -s http://127.0.0.1:7849/api/health
 *   curl -s -X POST http://127.0.0.1:7849/api/poc/ask \
 *     -H 'Origin: http://127.0.0.1:7849' -H 'X-Perfect-Suit: 1' \
 *     -H 'Content-Type: application/json' -d '{"question":"Name three parts of a suit jacket."}'
 */
import Fastify from 'fastify';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { ClaudeCliProvider } from '../src/server/ai/claude-cli.ts';
import { AppError } from '../src/server/errors.ts';
import { locateClaude } from '../src/server/ai/locate.ts';
import { registerSecurity } from '../src/server/http/security.ts';

const port = Number(process.env.POC_PORT ?? 7849);
const sandbox = mkdtempSync(join(tmpdir(), 'perfect-suit-poc-'));
const binary = locateClaude(process.env.PERFECT_SUIT_CLAUDE_PATH ?? null);
const ai = new ClaudeCliProvider({ binaryPath: binary, sandboxDir: sandbox, allowPaidUsage: () => false });

const app = Fastify({ logger: { level: 'info' }, disableRequestLogging: false });
registerSecurity(app, { port, extraOrigins: [] });
app.setErrorHandler((err, _req, reply) => {
  if (err instanceof AppError) return reply.code(err.status).send(err.toBody());
  return reply.code(500).send({ error: { code: 'INTERNAL', message: 'Unexpected error' } });
});

app.get('/api/health', async () => ({ ok: true, app: 'perfect-suit-poc' }));
app.get('/api/poc/status', async () => ai.status({ refresh: true }));

const Answer = z.object({ answer: z.string().max(400), items: z.array(z.string().max(80)).max(10) });
app.post('/api/poc/ask', async (req) => {
  const body = z.object({ question: z.string().min(1).max(500) }).parse(req.body);
  const res = await ai.generate({
    task: 'self-test',
    system: 'You answer short questions for a local diagnostic tool. Respond only via the structured output.',
    prompt: `<question>\n${body.question}\n</question>`,
    schema: Answer,
    model: 'sonnet',
    effort: 'low',
    timeoutMs: 120_000,
  });
  return { data: res.data, meta: res.meta };
});

const close = async (): Promise<void> => {
  await ai.shutdown();
  await app.close();
  rmSync(sandbox, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', () => void close());
process.on('SIGTERM', () => void close());

await app.listen({ host: '127.0.0.1', port });
console.log(`PoC listening on http://127.0.0.1:${port} (claude: ${binary ?? 'NOT FOUND'})`);

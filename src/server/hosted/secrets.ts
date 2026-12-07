import { readFileSync } from 'node:fs';

/*
 * The hosted server's two secrets: the operator's AI service key and a
 * server secret that keys session-token hashes. Each comes from an
 * environment variable or, better, a file (Docker and Kubernetes secrets
 * mount as files): FOO_FILE=/run/secrets/foo.
 *
 * Neither is ever put in AppConfig, logged, or sent to a browser. Once read,
 * they are removed from process.env so nothing started later (a worker, a
 * library reading the environment) can see them.
 */

export interface HostedSecrets {
  /** Read through a function so the value isn't sitting on a plain object that might be serialized. Null only for a keyless service. */
  apiKey(): string | null;
  serverSecret(): Buffer;
}

function read(env: NodeJS.ProcessEnv, names: string[]): string | null {
  for (const name of names) {
    const file = env[`${name}_FILE`];
    if (file) {
      const value = readFileSync(file, 'utf8').trim();
      if (value) return value;
      throw new Error(`${name}_FILE points to an empty file.`);
    }
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
}

/** The server secret alone, for the admin command (which never needs the API key). */
export function loadServerSecret(env: NodeJS.ProcessEnv = process.env): Buffer {
  const secret = read(env, ['PERFECT_SUIT_SECRET']);
  if (!secret || secret.length < 32) {
    throw new Error('Hosted mode needs PERFECT_SUIT_SECRET_FILE or PERFECT_SUIT_SECRET: at least 32 random characters (for example `openssl rand -base64 48`).');
  }
  return Buffer.from(secret, 'utf8');
}

/** Every variable that may hold a credential; all are removed from the environment once read. */
const SECRET_VARS = ['PERFECT_SUIT_AI_API_KEY', 'PERFECT_SUIT_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'PERFECT_SUIT_SECRET'];

export function loadHostedSecrets(
  env: NodeJS.ProcessEnv = process.env,
  scrub = env === process.env,
  ai: { provider: 'anthropic-api' | 'openai-compatible'; keyless?: boolean } = { provider: 'anthropic-api' },
): HostedSecrets {
  const apiKey =
    ai.provider === 'anthropic-api' ? read(env, ['PERFECT_SUIT_AI_API_KEY', 'PERFECT_SUIT_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY']) : read(env, ['PERFECT_SUIT_AI_API_KEY']);
  if (!apiKey && !ai.keyless) {
    throw new Error(
      ai.provider === 'anthropic-api'
        ? 'Hosted mode needs the Claude API key: set ANTHROPIC_API_KEY_FILE (recommended) or ANTHROPIC_API_KEY.'
        : 'Hosted mode needs the AI service’s key: set PERFECT_SUIT_AI_API_KEY_FILE (recommended) or PERFECT_SUIT_AI_API_KEY. (PERFECT_SUIT_AI_KEYLESS=1 for a service that needs none.)',
    );
  }
  if (apiKey && /\s/.test(apiKey)) throw new Error('The AI API key contains whitespace; check the secret.');
  const secretBytes = loadServerSecret(env);
  if (scrub) {
    for (const name of SECRET_VARS) delete env[name];
  }
  return {
    apiKey: () => apiKey,
    serverSecret: () => secretBytes,
  };
}

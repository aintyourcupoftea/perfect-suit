import { readFileSync } from 'node:fs';

/*
 * The hosted server's two secrets: the operator's Claude API key and a
 * server secret that keys session-token hashes. Each comes from an
 * environment variable or, better, a file (Docker and Kubernetes secrets
 * mount as files): FOO_FILE=/run/secrets/foo.
 *
 * Neither is ever put in AppConfig, logged, or sent to a browser. Once read,
 * they are removed from process.env so nothing started later (a worker, a
 * library reading the environment) can see them.
 */

export interface HostedSecrets {
  /** Read through a function so the value isn't sitting on a plain object that might be serialized. */
  apiKey(): string;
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

export function loadHostedSecrets(env: NodeJS.ProcessEnv = process.env, scrub = env === process.env): HostedSecrets {
  const apiKey = read(env, ['PERFECT_SUIT_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY']);
  if (!apiKey) {
    throw new Error('Hosted mode needs the Claude API key: set ANTHROPIC_API_KEY_FILE (recommended) or ANTHROPIC_API_KEY.');
  }
  if (/\s/.test(apiKey)) throw new Error('The Claude API key contains whitespace; check the secret.');
  const secretBytes = loadServerSecret(env);
  if (scrub) {
    for (const name of ['PERFECT_SUIT_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'PERFECT_SUIT_SECRET', 'ANTHROPIC_AUTH_TOKEN']) delete env[name];
  }
  return {
    apiKey: () => apiKey,
    serverSecret: () => secretBytes,
  };
}

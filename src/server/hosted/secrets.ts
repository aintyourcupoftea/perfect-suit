import { readFileSync } from 'node:fs';
import { PROVIDER_IDS, PROVIDER_NAMES, type ProviderId } from './oauth.ts';

/*
 * The hosted server's secrets: the operator's AI service key, a server
 * secret that keys session-token hashes and, when passes are sold online,
 * Dodo Payments' API key and webhook signing secret. Each comes from an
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
  /** Dodo Payments' API key and the key that signs its webhooks; null without online payment. */
  payments(): { apiKey: string; webhookKey: Buffer } | null;
  /** The OAuth client secret for a sign-in provider that is set up; null for any other. */
  oauthSecret(provider: ProviderId): string | null;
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
const SECRET_VARS = [
  'PERFECT_SUIT_AI_API_KEY',
  'PERFECT_SUIT_ANTHROPIC_API_KEY',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'OPENROUTER_API_KEY',
  'PERFECT_SUIT_SECRET',
  'PERFECT_SUIT_DODO_API_KEY',
  'PERFECT_SUIT_DODO_WEBHOOK_SECRET',
  'DODO_PAYMENTS_API_KEY',
  'DODO_PAYMENTS_WEBHOOK_KEY',
  ...PROVIDER_IDS.map((id) => `PERFECT_SUIT_${id.toUpperCase()}_CLIENT_SECRET`),
];

/** Each sign-in provider that has a client id needs its secret, and a secret without an id is a mistake worth stopping for. */
function loadOAuthSecrets(env: NodeJS.ProcessEnv, wanted: readonly ProviderId[]): Partial<Record<ProviderId, string>> {
  const out: Partial<Record<ProviderId, string>> = {};
  for (const id of PROVIDER_IDS) {
    const name = `PERFECT_SUIT_${id.toUpperCase()}_CLIENT_SECRET`;
    const value = read(env, [name]);
    if (!wanted.includes(id)) {
      if (value) throw new Error(`${name} is set, but PERFECT_SUIT_${id.toUpperCase()}_CLIENT_ID isn’t: set both to offer ${PROVIDER_NAMES[id]} sign-in, or remove the secret.`);
      continue;
    }
    if (!value) throw new Error(`${PROVIDER_NAMES[id]} sign-in needs its client secret: set ${name}_FILE (recommended) or ${name}.`);
    if (/\s/.test(value)) throw new Error(`The ${PROVIDER_NAMES[id]} client secret contains whitespace; check the secret.`);
    out[id] = value;
  }
  return out;
}

/**
 * The webhook signing secret as Dodo Payments shows it (Standard Webhooks:
 * "whsec_" and base64) becomes the HMAC key; the prefix is optional.
 */
export function webhookKey(secret: string): Buffer {
  const body = secret.startsWith('whsec_') ? secret.slice('whsec_'.length) : secret;
  const key = /^[A-Za-z0-9+/]+={0,2}$/.test(body) ? Buffer.from(body, 'base64') : Buffer.alloc(0);
  if (key.length < 16) throw new Error('PERFECT_SUIT_DODO_WEBHOOK_SECRET isn’t a webhook signing secret: copy the one that starts with whsec_ from your webhook’s page in Dodo Payments.');
  return key;
}

function loadPayments(env: NodeJS.ProcessEnv, wanted: boolean): { apiKey: string; webhookKey: Buffer } | null {
  const apiKey = read(env, ['PERFECT_SUIT_DODO_API_KEY']);
  const secret = read(env, ['PERFECT_SUIT_DODO_WEBHOOK_SECRET']);
  if (!wanted) {
    if (apiKey || secret) {
      throw new Error('A Dodo Payments key is set, but online payment isn’t: also set PERFECT_SUIT_DODO_MODE and PERFECT_SUIT_DODO_PRODUCT_14D, _1M and _3M, or remove the key.');
    }
    return null;
  }
  if (!apiKey) throw new Error('Online payment needs Dodo Payments’ API key: set PERFECT_SUIT_DODO_API_KEY_FILE (recommended) or PERFECT_SUIT_DODO_API_KEY.');
  if (/\s/.test(apiKey)) throw new Error('The Dodo Payments API key contains whitespace; check the secret.');
  if (!secret) {
    throw new Error('Online payment needs the webhook signing secret from Dodo Payments (whsec_…): set PERFECT_SUIT_DODO_WEBHOOK_SECRET_FILE (recommended) or PERFECT_SUIT_DODO_WEBHOOK_SECRET.');
  }
  return { apiKey, webhookKey: webhookKey(secret) };
}

export function loadHostedSecrets(
  env: NodeJS.ProcessEnv = process.env,
  scrub = env === process.env,
  ai: { provider: 'anthropic-api' | 'openai-compatible'; keyless?: boolean } = { provider: 'anthropic-api' },
  /** Online payment is set up (PERFECT_SUIT_DODO_MODE and products), so its two secrets are required; so is each sign-in provider's secret. */
  opts: { payments?: boolean; signInWith?: readonly ProviderId[] } = {},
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
  const payments = loadPayments(env, opts.payments ?? false);
  const oauth = loadOAuthSecrets(env, opts.signInWith ?? []);
  if (scrub) {
    for (const name of SECRET_VARS) delete env[name];
  }
  return {
    apiKey: () => apiKey,
    serverSecret: () => secretBytes,
    payments: () => payments,
    oauthSecret: (provider) => oauth[provider] ?? null,
  };
}

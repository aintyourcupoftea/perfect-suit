import { z } from 'zod';

const SAFE_INT = 9007199254740991;

/**
 * Convert a Zod schema to the draft-07 JSON Schema Claude Code validates
 * against. Zod's integer bounds (±2^53) carry no information for the model,
 * so they are stripped to keep the schema compact.
 */
export function toCliJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: 'draft-7', unrepresentable: 'any' }) as Record<string, unknown>;
  delete json.$schema;
  return prune(json) as Record<string, unknown>;
}

function prune(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(prune);
  if (node === null || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if ((key === 'minimum' && value === -SAFE_INT) || (key === 'maximum' && value === SAFE_INT)) continue;
    out[key] = prune(value);
  }
  return out;
}

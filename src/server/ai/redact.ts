/**
 * Remove credentials from text a provider sent back before it is logged.
 * Some services echo part of a rejected key ("Incorrect API key provided:
 * sk-proj-****abcd"), so the key itself, anything shaped like a key, bearer
 * tokens and masked fragments are all replaced.
 */
export function redactSecrets(text: string, secrets: Array<string | null | undefined> = []): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 6) out = out.split(s).join('[redacted]');
  }
  return out
    .replace(/\bBearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/\b(sk|rk|pk|gsk|xai|key)[-_][\w*.-]{6,}/gi, '[redacted]')
    .replace(/[*•]{3,}[\w-]{0,12}/g, '[redacted]')
    .replace(/\bAIza[\w-]{20,}/g, '[redacted]');
}

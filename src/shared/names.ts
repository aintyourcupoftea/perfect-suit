/**
 * Names written entirely in capitals ("JORDAN A. REYES") read as shouting in
 * body text; title-case them. Mixed-case names are left exactly as written.
 */
export function displayName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed !== trimmed.toUpperCase() || !/\p{Lu}/u.test(trimmed)) return trimmed;
  return trimmed
    .toLowerCase()
    .replace(/(^|[\s\-'’.])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase())
    .replace(/\bMc(\p{L})/gu, (_, ch: string) => `Mc${ch.toUpperCase()}`);
}

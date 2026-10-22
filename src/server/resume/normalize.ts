const BULLET_PREFIX = /^\s*(?:[•▪●◦‣∙·○■□➢➤►▶✓✔•‣⁃◦▪●]|[-*–—](?=\s))\s*/u;

/** Normalise extracted resume text without changing its wording. */
export function normalizeResumeText(raw: string): string {
  const lines = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[     ]/g, ' ')
    .replace(/[​‌‍﻿­]/g, '')
    .replace(/\t/g, ' ')
    .split('\n')
    .map((line) => {
      const collapsed = line.replace(/ {2,}/g, ' ').trim();
      return BULLET_PREFIX.test(collapsed) ? `• ${collapsed.replace(BULLET_PREFIX, '')}` : collapsed;
    });
  const out: string[] = [];
  for (const line of lines) {
    if (line === '' && (out.length === 0 || out[out.length - 1] === '')) continue;
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return out.join('\n');
}

export function countWords(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’.+#-]*/gu);
  return m ? m.length : 0;
}

/** Share of characters that are the Unicode replacement char or private-use glyphs. */
export function garbledRatio(text: string): number {
  if (text.length === 0) return 0;
  const bad = text.match(/[�-]/g)?.length ?? 0;
  return bad / text.length;
}

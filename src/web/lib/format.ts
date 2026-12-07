import type { Band, Decision, EngineStatus } from '../../shared/gap.ts';
import type { Importance, RequirementCategory } from '../../shared/job.ts';

export function fmtDate(iso: string | null | undefined, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString(undefined, opts);
}

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function fmtDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

export function suitNumber(index: number): string {
  return `No. ${String(index).padStart(3, '0')}`;
}

export const BAND_LABEL: Record<Band, string> = {
  strong: 'Strong match',
  stretch: 'Credible stretch',
  at_limit: 'At your limit',
  outside: 'Out of stock',
};

export const DECISION_LABEL: Record<Decision, string> = {
  eligible: 'Ready to tailor',
  needs_clarification: 'A few questions first',
  out_of_stock: 'Out of stock',
  blocked_prerequisite: 'Mandatory requirement not met',
  insufficient_data: 'Not enough to measure',
};

export const STATUS_LABEL: Record<EngineStatus, string> = {
  demonstrated: 'Demonstrated',
  partial: 'Partly evidenced',
  inferred: 'Implied, unconfirmed',
  unknown: 'Not in your profile',
  contradicted: 'Not met',
  user_confirmed: 'You confirmed',
  user_limited: 'You have some',
  user_denied: 'You don’t have this',
};

export const IMPORTANCE_LABEL: Record<Importance, string> = { required: 'Required', preferred: 'Preferred', bonus: 'Bonus' };

export const CATEGORY_LABEL: Record<RequirementCategory, string> = {
  mandatory_qualification: 'Mandatory qualification',
  technical_skill: 'Technical skill',
  experience: 'Experience',
  domain_knowledge: 'Domain knowledge',
  certification_education: 'Education / certification',
  soft_skill: 'Working style',
  other: 'Other',
};

export function greeting(now = new Date()): string {
  const h = now.getHours();
  if (h < 5) return 'Working late';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  return 'Good evening';
}

export { firstName } from '../../shared/names.ts';

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** What the system calls showing a folder: "Show in Finder", "Show in File Explorer", or "Open folder". */
export function revealLabel(platform: string | undefined): string {
  if (platform === 'darwin') return 'Show in Finder';
  if (platform === 'win32') return 'Show in File Explorer';
  return 'Open folder';
}

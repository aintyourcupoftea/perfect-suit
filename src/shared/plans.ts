/*
 * Passes for a hosted server. A pass is one payment for a fixed number of
 * days with everything included. It never renews by itself, and there is no
 * free trial: AI work needs a pass. Buying another pass while one is running
 * adds its days after the current one ends.
 */

export const PLAN_IDS = ['14d', '1m', '3m'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  id: PlanId;
  /** What people call it. */
  name: string;
  /** Exactly how long it lasts: a month is counted as 30 days, and the page says so. */
  days: number;
}

export const PLANS: readonly Plan[] = [
  { id: '14d', name: '14 days', days: 14 },
  { id: '1m', name: '1 month', days: 30 },
  { id: '3m', name: '3 months', days: 90 },
];

export const isPlanId = (value: unknown): value is PlanId => typeof value === 'string' && (PLAN_IDS as readonly string[]).includes(value);

export function planById(id: string): Plan | null {
  return PLANS.find((p) => p.id === id) ?? null;
}

/** A plan with the price people pay for it. */
export interface PlanOffer extends Plan {
  /** In the currency's main unit (12 means $12.00). */
  price: number;
  /** ISO 4217, e.g. USD. */
  currency: string;
}

/** What a pass is called: its plan's name, or its length for a pass the operator added by hand. */
export function passName(plan: string, days: number): string {
  return planById(plan)?.name ?? `${days} ${days === 1 ? 'day' : 'days'}`;
}

function digits(currency: string): number {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** A payment service's amount in the currency's smallest unit (cents for USD) as a main-unit amount. */
export function fromMinorUnits(amount: number, currency: string): number {
  return amount / 10 ** digits(currency);
}

function format(amount: number, currency: string, decimals: number, locale?: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(decimals)}`;
  }
}

/** "$12", "$6.50", "₹999": whole amounts without decimals, others with the currency's own. */
export function formatPrice(amount: number, currency: string, locale?: string): string {
  return format(amount, currency, Number.isInteger(amount) ? 0 : digits(currency), locale);
}

/** Price per day, for comparing passes: "$0.40", "¥36". */
export function formatPerDay(offer: PlanOffer, locale?: string): string {
  const d = digits(offer.currency);
  return format(Math.round((offer.price / offer.days) * 10 ** d) / 10 ** d, offer.currency, d, locale);
}

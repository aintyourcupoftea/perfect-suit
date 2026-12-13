import { describe, expect, it } from 'vitest';
import { formatPerDay, formatPrice, fromMinorUnits, isPlanId, passName, PLANS, type PlanOffer } from '../../src/shared/plans.ts';

const offer = (price: number, days: number, currency = 'USD'): PlanOffer => ({ id: '1m', name: 'x', days, price, currency });

describe('plans', () => {
  it('lasts 14, 30 and 90 days, and knows its own ids', () => {
    expect(PLANS.map((p) => [p.id, p.name, p.days])).toEqual([
      ['14d', '14 days', 14],
      ['1m', '1 month', 30],
      ['3m', '3 months', 90],
    ]);
    expect([isPlanId('1m'), isPlanId('year'), isPlanId(undefined), isPlanId(30)]).toEqual([true, false, false, false]);
    expect([passName('3m', 90), passName('days', 45), passName('days', 1)]).toEqual(['3 months', '45 days', '1 day']);
  });

  it('shows whole prices without decimals and others with the currency’s own', () => {
    expect(formatPrice(12, 'USD', 'en-US')).toBe('$12');
    expect(formatPrice(6.5, 'USD', 'en-US')).toBe('$6.50');
    expect(formatPrice(999, 'INR', 'en-IN')).toBe('₹999');
    expect(formatPrice(1.234, 'KWD', 'en-US')).toMatch(/1\.234$/);
    expect(formatPrice(5, 'NOT', 'en-US')).toMatch(/5/);
  });

  it('compares passes by their price per day', () => {
    expect([offer(7, 14), offer(12, 30), offer(29, 90)].map((o) => formatPerDay(o, 'en-US'))).toEqual(['$0.50', '$0.40', '$0.32']);
    expect(formatPerDay(offer(500, 14, 'JPY'), 'en-US')).toBe('¥36');
  });

  it('reads a payment service’s amount in the currency’s smallest unit', () => {
    expect(fromMinorUnits(1200, 'USD')).toBe(12);
    expect(fromMinorUnits(1200, 'JPY')).toBe(1200);
    expect(fromMinorUnits(1234, 'KWD')).toBe(1.234);
  });
});

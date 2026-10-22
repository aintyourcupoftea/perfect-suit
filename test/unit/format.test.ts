import { describe, expect, it } from 'vitest';
import { greeting } from '../../src/web/lib/format.ts';

const at = (h: number, m = 0): Date => new Date(2026, 9, 22, h, m);

describe('greeting', () => {
  it('turns to evening at five o’clock', () => {
    expect(greeting(at(16, 59))).toBe('Good afternoon');
    expect(greeting(at(17, 0))).toBe('Good evening');
    expect(greeting(at(17, 43))).toBe('Good evening');
  });

  it('covers the rest of the day', () => {
    expect(greeting(at(4, 30))).toBe('Working late');
    expect(greeting(at(5, 0))).toBe('Good morning');
    expect(greeting(at(12, 0))).toBe('Good afternoon');
    expect(greeting(at(23, 30))).toBe('Good evening');
  });
});

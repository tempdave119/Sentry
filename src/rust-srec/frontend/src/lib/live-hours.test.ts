import { describe, expect, it } from 'vitest';
import { formatLiveDuration } from './live-hours';

describe('formatLiveDuration', () => {
  it('returns a dash for missing or non-finite durations', () => {
    expect(formatLiveDuration(null, 'en')).toBe('—');
    expect(formatLiveDuration(undefined, 'en')).toBe('—');
    expect(formatLiveDuration(Number.NaN, 'en')).toBe('—');
  });

  it('formats seconds, minutes and hours', () => {
    expect(formatLiveDuration(45, 'en')).toBe('45s');
    expect(formatLiveDuration(125, 'en')).toBe('2m 5s');
    expect(formatLiveDuration(7_265, 'en')).toBe('2h 1m');
  });

  it('clamps negative values to zero', () => {
    expect(formatLiveDuration(-10, 'en')).toBe('0s');
  });
});

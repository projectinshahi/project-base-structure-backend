import { describe, expect, it } from 'vitest';
import { parseDuration } from './duration.js';

describe('parseDuration', () => {
  it('parses s/m/h/d', () => {
    expect(parseDuration('30s')).toBe(30_000);
    expect(parseDuration('15m')).toBe(900_000);
    expect(parseDuration('12h')).toBe(43_200_000);
    expect(parseDuration('7d')).toBe(604_800_000);
    expect(parseDuration('0s')).toBe(0);
  });

  it.each(['15', '1w', '-5m', '1.5h', ' 15m', ''])('rejects %j', (value) => {
    expect(() => parseDuration(value)).toThrow(/Invalid duration/);
  });
});

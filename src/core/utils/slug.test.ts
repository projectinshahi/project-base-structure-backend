import { describe, expect, it } from 'vitest';
import { slugify } from './slug.js';

describe('slugify', () => {
  it.each([
    ['Home & Garden', 'home-garden'],
    ['  Décor — Été  ', 'decor-ete'],
    ['Baby Products', 'baby-products'],
    ['---', ''],
  ])('%j → %j', (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });
});

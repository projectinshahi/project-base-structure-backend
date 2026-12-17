import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  dateRange,
  listQuery,
  orderBy,
  paging,
  queryBoolean,
  queryList,
  search,
} from './list-query.js';

const query = listQuery({
  sortable: ['name', 'createdAt'],
  defaultSort: '-createdAt',
  filters: { active: queryBoolean.optional(), tags: queryList(z.enum(['a', 'b'])).optional() },
});

describe('listQuery', () => {
  it('applies defaults', () => {
    expect(query.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      sort: { field: 'createdAt', direction: 'desc' },
      createdFrom: undefined,
      createdTo: undefined,
    });
  });

  it('parses query-string values', () => {
    const parsed = query.parse({
      page: '3',
      pageSize: '50',
      q: '  ada ',
      sort: 'name',
      active: 'false',
      tags: 'a,b',
      createdFrom: '2026-01-01',
      createdTo: '2026-01-31',
    });
    expect(parsed).toMatchObject({
      page: 3,
      pageSize: 50,
      q: 'ada',
      active: false,
      tags: ['a', 'b'],
    });
    expect(parsed.sort).toEqual({ field: 'name', direction: 'asc' });
    expect(parsed.createdFrom?.toISOString()).toBe('2026-01-01T00:00:00.000Z');
    // A bare date as the upper bound includes that whole day.
    expect(parsed.createdTo?.toISOString()).toBe('2026-01-31T23:59:59.999Z');
  });

  it('accepts repeated list parameters', () => {
    expect(query.parse({ tags: ['a', 'b'] }).tags).toEqual(['a', 'b']);
  });

  it.each([
    ['unknown parameter', { role: 'admin' }],
    ['page size over the maximum', { pageSize: '101' }],
    ['page 0', { page: '0' }],
    ['non-sortable field', { sort: 'password' }],
    ['invalid boolean', { active: 'yes' }],
    ['invalid list item', { tags: 'a,z' }],
    ['invalid date', { createdFrom: 'yesterday' }],
    ['inverted date range', { createdFrom: '2026-02-01', createdTo: '2026-01-01' }],
    ['overlong search', { q: 'x'.repeat(101) }],
  ])('rejects %s', (_name, input) => {
    expect(query.safeParse(input).success).toBe(false);
  });
});

describe('Prisma helpers', () => {
  it('pages, orders with a stable tie-breaker, searches and filters dates', () => {
    expect(paging({ page: 3, pageSize: 20 })).toEqual({ skip: 40, take: 20 });
    expect(orderBy({ field: 'name', direction: 'asc' })).toEqual([{ name: 'asc' }, { id: 'asc' }]);
    expect(search(undefined, ['name'])).toEqual({});
    expect(search('ada', ['name', 'email'])).toEqual({
      OR: [
        { name: { contains: 'ada', mode: 'insensitive' } },
        { email: { contains: 'ada', mode: 'insensitive' } },
      ],
    });
    const from = new Date('2026-01-01');
    expect(dateRange(undefined, undefined)).toBeUndefined();
    expect(dateRange(from, undefined)).toEqual({ gte: from });
  });
});

import { expect, it } from 'vitest';
import { directoryRows } from './admin-directory';

it('reads a capped directory in stable ranges until every record is present', async () => {
  const rows = Array.from({ length: 1005 }, (_, id) => ({ id: String(id) }));
  const starts: number[] = [];
  const result = await directoryRows(async (first, last) => {
    expect(last - first).toBe(499);
    starts.push(first);
    return { data: rows.slice(first, first + 17), count: rows.length, error: null };
  });
  expect(starts).toHaveLength(60);
  expect(starts.at(-1)).toBe(1003);
  expect(result).toEqual(rows);
});

it('allows an empty directory confirmed by the server', async () => {
  expect(await directoryRows(async () => ({ data: [], count: 0, error: null }))).toEqual([]);
});

it.each([
  { count: 2, data: [] },
  { count: 2, data: [{ id: 'a' }] },
  { count: 3, data: [{ id: 'b' }] },
  { count: null, data: [{ id: 'b' }] },
  { count: 2, data: [{ id: 'b' }, { id: 'c' }] },
])('rejects incomplete or inconsistent pages %j', async page => {
  await expect(directoryRows(async first => ({
    error: null, ...(first === 0 ? { count: 2, data: [{ id: 'a' }] } : page),
  }))).rejects.toThrow(/directory/);
});

it('propagates a page error instead of returning partial directory results', async () => {
  await expect(directoryRows(async () => ({
    data: null, count: null, error: new Error('Connection lost'),
  }))).rejects.toThrow('Connection lost');
});

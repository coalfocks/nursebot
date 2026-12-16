import { describe, expect, it } from 'vitest';
import { fetchAnalyticsAttempts } from './analyticsFetch';
import { createPagingMock, syntheticAttempts } from '../test/postgrestPagingMock';

const timeout = { code: '57014', message: 'canceling statement due to statement timeout' };
const options = { schoolId: 'alpha', includeTest: false };
const rows = [
  ...syntheticAttempts({ total: 1500, schoolId: 'alpha', tieAt: 1100, tieSize: 500, sandboxEvery: 10 }),
  ...syntheticAttempts({ total: 300, schoolId: 'other', tieAt: 0, tieSize: 0, idOffset: 4000 }),
];

describe('Analytics request resilience', () => {
  it.each([0, 1])('recovers from a statement timeout on page index %i without dropping records or changing scope', async (index) => {
    const { client, log } = createPagingMock({
      rows, pageError: (request, limit) => request >= index && Number(limit) > 250 ? timeout : null,
    });
    const result = await fetchAnalyticsAttempts(client, options);
    const expected = rows.filter(r => r.school_id === 'alpha' && !r.is_sandbox);
    expect(result.expectedCount).toBe(1350);
    expect(result.rows.map(r => r.id).sort()).toEqual(expected.map(r => r.id).sort());
    expect(log[index + 1].or).toBe(log[index].or);
    expect(log[index + 1].count).toBe(index === 0);
  });

  it('stops after a single reduced page fails, with no partial result', async () => {
    const { client, log } = createPagingMock({ rows, pageError: n => n ? timeout : null });
    await expect(fetchAnalyticsAttempts(client, options)).rejects.toEqual(timeout);
    expect(log).toHaveLength(3);
    expect(log[2].limit).toBeLessThan(log[1].limit!);
  });

  it.each([
    { code: '57014', message: 'canceling statement due to user request' },
    { code: '42501', message: 'permission denied' },
    { code: '57014', message: 'unknown' },
  ])('does not retry $message', async error => {
    const { client, log } = createPagingMock({ rows, pageError: () => error });
    await expect(fetchAnalyticsAttempts(client, options)).rejects.toEqual(error);
    expect(log).toHaveLength(1);
  });

  it('stops loading the old scope even if the transport delivered its first page', async () => {
    const controller = new AbortController();
    const { client, log } = createPagingMock({ rows, beforeRequest: () => controller.abort() });
    await expect(fetchAnalyticsAttempts(client, { ...options, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(log).toHaveLength(1);
  });
});

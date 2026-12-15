import { describe, expect, it, vi } from 'vitest';
import { classifyCreateSchoolResult, createSchoolViaAdminFunction, UNCONFIRMED_SCHOOL_MESSAGE } from './adminSchoolCreate';

const httpError = (status: number, body: unknown, raw = false) => ({
  message: 'Edge Function returned a non-2xx status code',
  context: new Response(raw ? String(body) : JSON.stringify(body), { status, headers: { 'Content-Type': raw ? 'text/html' : 'application/json' } }),
});

const expectUnconfirmed = (result: Awaited<ReturnType<typeof classifyCreateSchoolResult>>) => {
  expect(result.outcome).toBe('unconfirmed');
  if (result.outcome !== 'unconfirmed') return;
  expect(result.message).toBe(UNCONFIRMED_SCHOOL_MESSAGE);
  expect(result.message).not.toMatch(/nothing was saved/i);
  expect(result.message).toMatch(/could not confirm/i);
  expect(result.message).toMatch(/refresh/i);
  expect(result.message).toMatch(/check Schools/);
  expect(result.message).toMatch(/before trying again/i);
};

describe('classifyCreateSchoolResult', () => {
  it('confirmed success returns the school', async () => {
    const school = { id: 's1', name: 'Synthetic College', slug: 'synthetic-college' };
    await expect(classifyCreateSchoolResult({ data: { school, outcome: 'created' }, error: null })).resolves.toEqual({ outcome: 'created', school });
  });

  it('lost response (fetch rejected after the server committed) is UNCONFIRMED', async () => {
    const fetchError = { name: 'FunctionsFetchError', message: 'Failed to send a request to the Edge Function', context: new TypeError('Failed to fetch') };
    expectUnconfirmed(await classifyCreateSchoolResult({ data: null, error: fetchError }));
  });

  it.each([
    ['gateway timeout HTML', httpError(504, '<html>Gateway Timeout</html>', true)],
    ['bad gateway empty', httpError(502, '', true)],
    ['deployed v6 generic 500 (incident shape)', httpError(500, { error: 'Admin user operation failed', code: 'ADMIN_USER_OPERATION_FAILED' })],
    ['server says unconfirmed', httpError(500, { error: 'x', code: 'SCHOOL_CREATE_UNCONFIRMED', outcome: 'unconfirmed' })],
    ['SCHOOL_CREATE_FAILED without not_saved outcome', httpError(500, { error: 'School could not be created. Nothing was saved', code: 'SCHOOL_CREATE_FAILED' })],
    ['unknown 4xx code', httpError(408, { error: 'Request timeout', code: 'TIMEOUT' })],
    ['relay error', { name: 'FunctionsRelayError', message: 'Relay Error invoking the Edge Function', context: new Response('oops', { status: 500 }) }],
    ['plain error without context', new Error('network down')],
  ])('%s is UNCONFIRMED', async (_label, error) => {
    expectUnconfirmed(await classifyCreateSchoolResult({ data: null, error }));
  });

  it('2xx without a readable school is UNCONFIRMED (the transaction may have committed)', async () => {
    expectUnconfirmed(await classifyCreateSchoolResult({ data: 'not json', error: null }));
    expectUnconfirmed(await classifyCreateSchoolResult({ data: { message: 'School created' }, error: null }));
  });

  it('confirmed duplicate (409) keeps its specific message', async () => {
    const result = await classifyCreateSchoolResult({ data: null, error: httpError(409, { error: 'A school with this name or URL slug already exists', code: 'DUPLICATE_SCHOOL', outcome: 'not_saved' }) });
    expect(result).toEqual({ outcome: 'not_saved', code: 'DUPLICATE_SCHOOL', message: 'A school with this name or URL slug already exists' });
  });

  it('confirmed rollback (500 SCHOOL_CREATE_FAILED + not_saved) says nothing was saved', async () => {
    const result = await classifyCreateSchoolResult({ data: null, error: httpError(500, { error: 'School could not be created. Nothing was saved; you can try again or contact support.', code: 'SCHOOL_CREATE_FAILED', outcome: 'not_saved' }) });
    expect(result.outcome).toBe('not_saved');
    expect(result.outcome === 'not_saved' && result.message).toMatch(/Nothing was saved/);
  });

  it('confirmed validation/auth refusals are not_saved', async () => {
    for (const [status, code] of [[400, 'INVALID_SCHOOL_NAME'], [400, 'INVALID_SCHOOL_SLUG'], [401, 'AUTH_REQUIRED'], [401, 'AUTH_INVALID'], [403, 'SUPERADMIN_REQUIRED']] as const) {
      const result = await classifyCreateSchoolResult({ data: null, error: httpError(status, { error: 'refused', code }) });
      expect(result).toEqual({ outcome: 'not_saved', code, message: 'refused' });
    }
  });

  it('a 5xx carrying a 4xx-only code is still UNCONFIRMED', async () => {
    expectUnconfirmed(await classifyCreateSchoolResult({ data: null, error: httpError(500, { error: 'dup', code: 'DUPLICATE_SCHOOL' }) }));
  });
});

describe('createSchoolViaAdminFunction', () => {
  it('invoke rejecting (timeout/abort) is UNCONFIRMED and only create_school is called', async () => {
    const invoke = vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    expectUnconfirmed(await createSchoolViaAdminFunction(invoke, 'Synthetic College'));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('admin-user-management', { body: { action: 'create_school', name: 'Synthetic College' } });
  });
});

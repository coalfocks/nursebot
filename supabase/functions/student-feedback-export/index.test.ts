import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ auth: { getUser: vi.fn() }, from: vi.fn() }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.50.0', () => ({ createClient: () => client }));
type Handler = (req: Request) => Promise<Response>;
let handle: Handler;
const request = (method = 'GET') => handle(new Request('https://example.invalid/?student_id=other', {
  method, headers: { Authorization: 'Bearer synthetic' },
}));
const row = {
  id: 'first', completed_at: '2026-12-09T17:00:00Z', room: { room_number: '999' }, saved_number: '210',
  communication_score: 0, mdm_score: 4, communication_breakdown: { efficiency_deduction: { score: 0 } },
};
const profile = vi.fn();
const query = {
  select: vi.fn(), eq: vi.fn(), or: vi.fn(), order: vi.fn(), single: profile, range: vi.fn(),
};
beforeAll(async () => {
  vi.stubGlobal('Deno', { env: { get: () => 'local' }, serve: (fn: Handler) => { handle = fn; } });
  await import('./index.ts');
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  vi.resetAllMocks();
  client.auth.getUser.mockResolvedValue({ data: { user: { id: 'owner' } } });
  profile.mockResolvedValue({ data: { full_name: 'Learner & QA', role: 'student' } });
  client.from.mockReturnValue(query);
  for (const fn of [query.select, query.eq, query.or, query.order]) fn.mockReturnThis();
});

it('uses only the signed-in learner’s released classroom cases with completed feedback', async () => {
  query.range.mockResolvedValue({ data: [], count: 0 });
  const result = await request();
  expect(result.status).toBe(200);
  expect(query.eq).toHaveBeenCalledWith('student_id', 'owner');
  expect(query.eq).toHaveBeenCalledWith('is_sandbox', false);
  expect(query.eq).toHaveBeenCalledWith('status', 'completed');
  expect(query.eq).toHaveBeenCalledWith('feedback_status', 'completed');
  expect(query.or).toHaveBeenCalledWith(expect.stringMatching(/^effective_date.is.null,effective_date.lte\./));
  expect(result.headers.get('Cache-Control')).toContain('no-store');
  expect(await result.text()).toContain('Cases with completed feedback: 0');
});

it('follows short pages and keeps the historical room, distinct times, score zero and unscored result', async () => {
  query.range.mockResolvedValueOnce({ data: [row], count: 2 }).mockResolvedValueOnce({
    data: [{ ...row, id: 'second', completed_at: '2026-12-09T16:00:00Z', technical_incomplete: true,
      communication_score: null, mdm_score: null, communication_breakdown: { efficiency_deduction: { score: -2 } } }], count: 2,
  });
  const result = await request();
  expect(query.order).toHaveBeenCalledWith('id', { ascending: false });
  expect(query.range.mock.calls.map(call => call[0])).toEqual([0, 1]);
  const html = await result.text();
  expect(html.match(/<td>210<\/td>/g)).toHaveLength(2);
  expect(html).not.toContain('999');
  expect(html).toContain('17:00 UTC');
  expect(html).toContain('16:00 UTC');
  expect(html).toContain('<td>0</td>');
  expect(html).toContain('Not scored');
  expect(html).toContain('Raw average: 0.00 · Rounded rubric score: 0 · Cases used: 1');
  expect(html).toContain('Learner &amp; QA');
});

it('escapes the original number and falls back to the current room when none was saved', async () => {
  query.range.mockResolvedValue({ data: [{ ...row, saved_number: '<sample>' }, { ...row, id: 'b', saved_number: ' ' }], count: 2 });
  const html = await (await request()).text();
  expect(html).toContain('&lt;sample&gt;');
  expect(html).toContain('<td>999</td>');
});

it.each(['duplicate','changed','truncated','errored'])('refuses a partial download when the page is %s', async mode => {
  query.range.mockResolvedValueOnce({ data: [row], count: 2 }).mockResolvedValueOnce({
    data: mode === 'truncated' ? [] : [{ ...row, id: mode === 'duplicate' ? row.id : 'b' }],
    count: mode === 'changed' ? 3 : 2, error: mode === 'errored' ? new Error('internal detail') : null,
  });
  const result = await request();
  expect(result.status).toBe(500);
  expect(await result.text()).not.toMatch(/internal detail|<table>/);
});

it('denies other roles, signed-out requests and the old POST method before reading assignments', async () => {
  profile.mockResolvedValue({ data: { role: 'school_admin' } });
  expect((await request()).status).toBe(403);
  client.auth.getUser.mockResolvedValue({ data: { user: null } });
  expect((await request()).status).toBe(401);
  expect((await request('POST')).status).toBe(405);
  expect(client.from).not.toHaveBeenCalledWith('student_room_assignments');
});

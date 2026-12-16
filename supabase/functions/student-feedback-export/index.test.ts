import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const client = vi.hoisted(() => ({ auth: { getUser: vi.fn() }, from: vi.fn() }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.50.0', () => ({ createClient: () => client }));
type Handler = (req: Request) => Promise<Response>;
let handle: Handler;
const request = (method = 'GET') => handle(new Request('https://example.invalid/?student_id=other', {
  method, headers: { Authorization: 'Bearer synthetic' },
}));
const row = {
  id: 'first', feedback_status: 'completed', completed_at: '2026-12-09T17:00:00Z', room: { room_number: '999' }, saved_number: '210',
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
  expect(query.or).toHaveBeenCalledWith('feedback_status.eq.completed,communication_score.not.is.null,mdm_score.not.is.null');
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

it.each(['failed', 'processing', 'pending', null])('keeps existing scores separate when feedback is %s', async feedback_status => {
  query.range.mockResolvedValue({ count: 2, data: [
    { ...row, feedback_status, technical_incomplete: true, saved_number: '210',
      communication_breakdown: { efficiency_deduction: { score: -2 } } },
    { ...row, id: 'current', saved_number: '401', technical_incomplete: false },
  ] });
  const html = await (await request()).text();
  const [completed, saved] = html.split('Other saved scores');
  expect(completed).toContain('Cases with completed feedback: 1');
  expect(completed).toContain('<td>401</td>');
  expect(completed).not.toContain('<td>210</td>');
  expect(completed).toContain('Raw average: 0.00 · Rounded rubric score: 0 · Cases used: 1');
  expect(saved).toContain('<td>210</td>');
  expect(saved).toContain('<td>0</td>');
  expect(saved).toContain('<td>4</td>');
  expect(saved).not.toContain('<td>-2</td>');
});

it('preserves a real zero when a stale incomplete marker conflicts with a stored score', async () => {
  query.range.mockResolvedValue({ data: [{ ...row, technical_incomplete: true, mdm_score: null }], count: 1 });
  const html = await (await request()).text();
  expect(html).toContain('<td>0</td>');
  expect(html).not.toContain('Not scored');
  expect(html).not.toContain('Other saved scores');
});

it('omits failed rows without saved scores, keeps MDM alone and escapes the fallback room', async () => {
  query.range.mockResolvedValue({ data: [
    { ...row, saved_number: 'MISSING', feedback_status: 'failed', communication_score: null, mdm_score: null },
    { ...row, id: 'b', saved_number: null, room: { room_number: 'L&D' }, communication_score: null, mdm_score: 0, feedback_status: 'failed' },
  ], count: 2 });
  const html = await (await request()).text();
  expect(html).not.toContain('MISSING');
  expect(html).toContain('Cases with completed feedback: 0');
  expect(html).toContain('Other saved scores');
  expect(html).toContain('L&amp;D');
  expect(html).toContain('<td>0</td>');
  expect(html).not.toContain('Cases used: 1');
});

it('labels all ten score columns on narrow screens and retains table headings for print', async () => {
  query.range.mockResolvedValue({ data: [row], count: 1 });
  const html = await (await request()).text();
  expect(html).toContain('@media screen and (max-width:');
  expect(html).toContain('@media print');
  expect(html).toContain('td[colspan]');
  for (const label of ['Completed', 'Room', 'Communication', 'Medical decision making', 'Safety deduction']) {
    expect(html).toContain('content: "' + label + '"');
  }
  expect(html).toContain('<th>Safety</th>');
  expect(html).not.toContain('<script');
});

it('explains missing subsection scores once and shows averages only for observed sections', async () => {
  query.range.mockResolvedValueOnce({ data: [], count: 0 })
    .mockResolvedValueOnce({ data: [row], count: 1 });
  const empty = await (await request()).text();
  expect(empty).toContain('No subsection scores are available yet.');
  expect(empty).not.toContain('No rubric feedback available');
  expect(empty).not.toContain('<table>');
  const partial = await (await request()).text();
  expect(partial.match(/<article class="metric">/g)).toHaveLength(1);
  expect(partial).toContain('Efficiency Deduction');
  expect(partial).not.toContain('No rubric feedback available');
});

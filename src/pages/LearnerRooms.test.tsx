import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import MyCases from './MyCases';
import StudentDashboard from './StudentDashboard';

const db = vi.hoisted(() => ({
  user: 'owner', invoke: vi.fn(), select: vi.fn(), eq: vi.fn(), status: vi.fn(), effective: vi.fn(), read: vi.fn(),
}));
vi.mock('../stores/authStore', () => {
  const read = () => ({ user: { id: db.user } });
  return { useAuthStore: Object.assign(read, { getState: read }) };
});
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [{ name: 'Internal Medicine' }] }));
vi.mock('../lib/supabase', () => ({ supabase: {
  functions: { invoke: db.invoke },
  from: () => {
    const q = {
      select: db.select, eq: db.eq, in: db.status, or: db.effective, range: (offset: number, end: number) => ({abortSignal: () => db.read(offset, end)}), order: () => q,
    };
    return q;
  },
} }));

const card = (status: string, number: string, start: string | null = null) => ({
  id: status, status, window_start: start, saved_number: number,
  room: { room_number: '999', difficulty_level: 'Advanced', specialty: { name: 'Internal Medicine' } },
});
beforeEach(() => {
  vi.resetAllMocks();
  db.user = 'owner';
  for (const fn of [db.select, db.eq, db.status, db.effective]) fn.mockReturnThis();
});
afterEach(cleanup);

it('opens the overview for assigned rooms, resumes bedside and keeps case clues out of the cards', async () => {
  db.read.mockResolvedValueOnce({ data: [card('assigned', '204')], count: 2 })
    .mockResolvedValueOnce({ data: [card('bedside', '402')], count: 2 });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: /Room 204.*Open case/i })).toHaveAttribute('href', '/assignment/assigned');
  expect(screen.getByRole('link', { name: /Room 402.*Resume case/i })).toHaveAttribute('href', '/assignment/bedside');
  expect(screen.queryByText(/Internal Medicine|Advanced|999|Open nurse chat/)).toBeNull();
  expect(db.select.mock.calls[0][0]).not.toMatch(/\*|prompt|difficulty|specialt|diagnosis/);
  expect(db.eq).toHaveBeenCalledWith('is_sandbox', false);
  expect(db.eq).toHaveBeenCalledWith('student_id', 'owner');
  expect(db.status).toHaveBeenCalledWith('status', ['assigned', 'in_progress', 'bedside']);
  expect(db.effective).toHaveBeenCalledWith(expect.stringMatching(/^effective_date.is.null,effective_date.lte\./));
  expect(db.read.mock.calls[1][0]).toBe(1);
});
it('shows the schedule and preserves completed feedback and download access', async () => {
  db.read.mockResolvedValue({ data: [
    card('assigned', '210', '2099-01-01T00:00:00Z'),
    { ...card('completed', '401'), room: null },
    { ...card('in_progress', ''), saved_number: null },
  ], count: 3 });
  render(<MemoryRouter><MyCases /></MemoryRouter>);
  expect(await screen.findByText('Room 210')).toBeVisible();
  expect(screen.getByText(/Scheduled/)).toBeVisible();
  expect(screen.queryByRole('link', {name: /210/})).toBeNull();
  expect(screen.getByText('Room 999')).toBeVisible();
  expect(screen.queryByText(/Advanced|Medicine|Urgent Response Needed|General Practice/)).toBeNull();
  fireEvent.click(screen.getByRole('button', {name: /Completed/}));
  expect(screen.getByText('Room 401')).toBeVisible();
  expect(screen.getByRole('link', { name: /401/ })).toHaveAttribute('href', '/assignment/completed');
  expect(screen.getByRole('button', {name: /Download Feedback/i})).toBeEnabled();
});
it('distinguishes a failed load from an empty list and allows retry', async () => {
  db.read.mockResolvedValueOnce({error:new Error('private error')}).mockResolvedValueOnce({data:[],count:0});
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('alert')).not.toHaveTextContent('private error');
  fireEvent.click(screen.getByRole('button',{name:/retry/i}));
  expect(await screen.findByText(/No active cases/i)).toBeVisible();
});
it('ignores late results from the previous user', async () => {
  let finish!: (value: unknown) => void;
  db.read.mockReturnValueOnce(new Promise(resolve => {finish = resolve;}))
    .mockResolvedValueOnce({data:[card('assigned','201')],count:1});
  const ui = () => <MemoryRouter><MyCases /></MemoryRouter>;
  const {rerender} = render(ui());
  db.user = 'second';
  rerender(ui());
  expect(await screen.findByText('Room 201')).toBeVisible();
  await act(async () => finish({data:[card('assigned','204')],count:1}));
  expect(screen.queryByText('Room 204')).toBeNull();
  expect(screen.getByText('Room 201')).toBeVisible();
});
it('makes the scheduled link available only once the start is reached', async () => {
  vi.useFakeTimers();
  try {
    const start = new Date(Date.now() + 5000).toISOString();
    db.read.mockResolvedValueOnce({data:[card('assigned','301', start)],count:1});
    await act(async () => { render(<MemoryRouter><StudentDashboard /></MemoryRouter>); });
    expect(screen.getByText('Scheduled')).toBeVisible();
    act(() => { vi.advanceTimersByTime(4999); });
    expect(screen.queryByRole('link',{name:/301/})).toBeNull();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.getByRole('link',{name:/301/})).toHaveAttribute('href','/assignment/assigned');
  } finally {
    vi.useRealTimers();
  }
});
it('withholds a partial list when assignments change between pages', async () => {
  db.read.mockResolvedValue({ data: [card('assigned', '204')], count: 2 });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText('Room 204')).toBeNull();
  expect(db.read).toHaveBeenCalledTimes(2);
});

it('makes completed work easy to find from the dashboard without showing scores or prompts', async () => {
  db.read.mockResolvedValueOnce({ data: [], count: 0 });
  render(<MemoryRouter><StudentDashboard /></MemoryRouter>);
  expect(await screen.findByRole('link', { name: 'Completed cases' })).toHaveAttribute('href', '/cases?view=completed');
});

it('opens the requested history with released totals and distinguishable completion dates for repeats', async () => {
  db.read.mockResolvedValueOnce({ data: [
    { ...card('completed', '204'), id: 'newer', completed_at: '2026-12-07T16:00:00Z' },
    { ...card('completed', '204'), id: 'older', completed_at: '2026-11-07T16:00:00Z' },
    card('bedside', '402'),
  ], count: 3 });
  render(<MemoryRouter initialEntries={['/cases?view=completed']}><MyCases /></MemoryRouter>);
  expect(await screen.findByText('2 of 3 released cases completed')).toBeVisible();
  const progress = screen.getByRole('progressbar', { name: 'Released cases completed' });
  expect(progress).toHaveAttribute('value','2');
  expect(progress).toHaveAttribute('max','3');
  expect(db.select.mock.calls[0][0]).toContain('completed_at');
  expect(screen.getByRole('button', { name: 'Completed (2)' })).toHaveAttribute('aria-pressed','true');
  const links = screen.getAllByRole('link', { name: /Room 204.*View details/ });
  expect(links.map(link => link.getAttribute('href'))).toEqual(['/assignment/newer', '/assignment/older']);
  expect(links[0].getAttribute('aria-label')).not.toBe(links[1].getAttribute('aria-label'));
  expect([...document.querySelectorAll('time')].map(t => t.dateTime)).toEqual(['2026-12-07T16:00:00Z','2026-11-07T16:00:00Z']);
  fireEvent.click(screen.getByRole('button', { name: 'Active (1)' }));
  expect(screen.getByRole('link', { name: /Room 402.*Resume case/ })).toBeVisible();
});

it('shows the completed list first when all released cases are done without inventing missing dates', async () => {
  db.read.mockResolvedValueOnce({ data: [card('completed', '209'), { ...card('completed', '501'), id: 'bad-date', completed_at: 'invalid' }], count: 2 });
  render(<MemoryRouter><MyCases /></MemoryRouter>);
  expect(await screen.findByText('2 of 2 released cases completed')).toBeVisible();
  expect(screen.getByText('Room 209')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Download Feedback' })).toBeEnabled();
  expect(screen.queryByText(/Invalid Date|1970/)).toBeNull();
  expect(document.querySelector('time')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Active (0)' }));
  expect(screen.getByText(/No active cases/)).toBeVisible();
});

it('does not report completion on empty or inconsistent results', async () => {
  db.read.mockResolvedValueOnce({ data: [card('completed', '209')], count: 0 })
    .mockResolvedValueOnce({ data: [], count: 0 });
  render(<MemoryRouter><MyCases /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toBeVisible();
  fireEvent.click(screen.getByRole('button', {name: /retry/i}));
  expect(await screen.findByText(/No active cases/)).toBeVisible();
  expect(screen.queryByText(/released cases completed/)).toBeNull();
  expect(screen.queryByRole('progressbar')).toBeNull();
});

it('uses the authenticated GET endpoint and downloads the report returned as HTML', async () => {
  db.read.mockResolvedValue({ data: [card('completed', '210')], count: 1 });
  db.invoke.mockResolvedValue({ data: '<!doctype html><p>Room 210</p>', error: null });
  const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    render(<MemoryRouter><MyCases /></MemoryRouter>);
    const button = await screen.findByRole('button', { name: 'Download Feedback' });
    await act(async () => { fireEvent.click(button); });
    expect(db.invoke).toHaveBeenCalledWith('student-feedback-export', { method: 'GET' });
    expect(click).toHaveBeenCalledTimes(1);
    expect(await (create.mock.calls[0][0] as Blob).text()).toContain('Room 210');
  } finally {
    click.mockRestore();
    create.mockRestore();
  }
});

it('drops a delayed download after the account changes', async () => {
  db.read.mockResolvedValue({ data: [card('completed', '210')], count: 1 });
  let finish!: (value: {data: string}) => void;
  db.invoke.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    render(<MemoryRouter><MyCases /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Download Feedback' }));
    expect(screen.getByRole('button', { name: 'Downloading…' })).toBeDisabled();
    db.user = 'second';
    await act(async () => { finish({ data: '<p>First learner</p>' }); });
    expect(click).not.toHaveBeenCalled();
  } finally {
    click.mockRestore();
  }
});

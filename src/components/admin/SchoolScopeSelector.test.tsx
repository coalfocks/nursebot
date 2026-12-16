import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import SchoolScopeSelector from './SchoolScopeSelector';

const db = vi.hoisted(() => ({
  profile: { role: 'super_admin', school_id: 's1' },
  activeSchoolId: 's1' as string | null,
  setActiveSchoolId: vi.fn(),
  query: vi.fn(),
}));
vi.mock('../../stores/authStore', () => ({useAuthStore: () => db}));
vi.mock('../../lib/supabase', () => ({supabase: {
  from: () => ({ select: () => {
    const chain = { order: () => chain, range: db.query };
    return chain;
  } }),
}}));
const list = {data: [{id:'s1',name:'Training',display_name:'Training School'}],error:null,count:1};
beforeEach(() => {
  db.profile.role = 'super_admin';
  db.activeSchoolId = 's1';
  db.query.mockReset().mockResolvedValue(list);
  db.setActiveSchoolId.mockReset();
});

describe('school scope label', () => {
  it('does not show an all-school scope while the selected school is loading', async () => {
    let finish!: (v: typeof list) => void;
    db.query.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    render(<SchoolScopeSelector label="School scope" />);
    const picker = screen.getByRole('combobox');
    expect(picker).toBeDisabled();
    expect(picker).toHaveDisplayValue('Loading schools…');
    expect(screen.queryByText('All schools')).toBeNull();
    finish(list);
    await waitFor(() => expect(picker).toHaveDisplayValue('Training School'));
    expect(picker).toHaveAccessibleName('School scope');
    expect(db.setActiveSchoolId).not.toHaveBeenCalled();
  });
  it('allows retrying after failure without changing the selected scope', async () => {
    db.query.mockResolvedValueOnce({data:null,error:new Error('unavailable')});
    render(<SchoolScopeSelector />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load schools');
    expect(screen.getByRole('combobox')).toBeDisabled();
    expect(screen.queryByText('All schools')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Retry schools'}));
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveDisplayValue('Training School'));
    expect(db.setActiveSchoolId).not.toHaveBeenCalled();
    expect(db.query).toHaveBeenCalledTimes(2);
  });
  it('marks an unavailable saved school until a valid scope is explicitly chosen', async () => {
    db.activeSchoolId = 'retired';
    render(<SchoolScopeSelector />);
    await screen.findByText('Training School');
    const picker = screen.getByRole('combobox');
    expect(picker).toHaveDisplayValue('Selected school unavailable');
    expect(db.setActiveSchoolId).not.toHaveBeenCalled();
    fireEvent.change(picker, {target:{value:'s1'}});
    expect(db.setActiveSchoolId).toHaveBeenCalledWith('s1');
  });
  it('preserves all schools when the user really has no school filter', async () => {
    db.activeSchoolId = null;
    render(<SchoolScopeSelector />);
    await screen.findByText('Training School');
    expect(screen.getByRole('combobox')).toHaveDisplayValue('All schools');
    expect(db.setActiveSchoolId).not.toHaveBeenCalled();
  });
  it('keeps school admins pinned to the school on their profile', async () => {
    db.activeSchoolId = 's2';
    db.profile.role = 'school_admin';
    render(<SchoolScopeSelector />);
    await screen.findByText(/Training School/);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(db.setActiveSchoolId).not.toHaveBeenCalled();
  });
  it('shows no selector for students', () => {
    db.profile.role = 'student';
    render(<SchoolScopeSelector />);
    expect(screen.queryByRole('combobox')).toBeNull();
  });
});

it('distinguishes campuses with the same display name and preserves the actual selection', async () => {
  db.query.mockResolvedValueOnce({ data: [
    { id: 's1', name: 'West', display_name: 'College', slug: 'west' },
    { id: 's2', name: 'East', display_name: 'COLLEGE ', slug: 'east' },
  ], error: null, count: 2 });
  render(<SchoolScopeSelector />);
  const picker = screen.getByRole('combobox');
  await waitFor(() => expect(picker).toHaveDisplayValue('College (west)'));
  expect(screen.getByRole('option', { name: 'COLLEGE (east)' })).toHaveValue('s2');
  fireEvent.change(picker, { target: { value: 's2' } });
  expect(db.setActiveSchoolId).toHaveBeenCalledWith('s2');
});

it('keeps a newly created campus on the last page selectable when the server caps school lists', async () => {
  db.activeSchoolId = 's43';
  const rows = Array.from({ length: 43 }, (_, i) => ({
    id: 's' + (i + 1), name: 'Campus ' + (i + 1), slug: 'campus-' + (i + 1),
  }));
  db.query.mockImplementation(async (from: number) => ({
    data: rows.slice(from, from + 17), count: rows.length, error: null,
  }));
  render(<SchoolScopeSelector />);
  await waitFor(() => expect(screen.getByRole('combobox')).toHaveDisplayValue('Campus 43'));
  expect(screen.getAllByRole('option')).toHaveLength(44);
  expect(db.query.mock.calls.map(([from]) => from)).toEqual([0, 17, 34]);
  expect(db.setActiveSchoolId).not.toHaveBeenCalled();
});

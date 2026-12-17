import { act, fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConsultantPortal } from './ConsultantPortal';

const mocks = vi.hoisted(() => ({ history: vi.fn(), invoke: vi.fn(), select: vi.fn() }));
vi.mock('../lib/supabase', () => ({ supabase: {
  from: () => ({ select: (columns: string) => { mocks.select(columns); return ({ eq: () => ({ order: () => ({ order: mocks.history }) }) }); } }),
  functions: { invoke: mocks.invoke },
} }));
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

describe('consultant history recovery', () => {
  it('finishes loading when a consultant is selected while history is in flight', async () => {
    let resolve!: (value: unknown) => void;
    mocks.history.mockReturnValue(new Promise(done => { resolve = done; }));
    render(<ConsultantPortal assignmentId="assignment" open onClose={() => {}} />);
    fireEvent.change(screen.getByLabelText('Consultant audience'), { target: { value: 'adult' } });
    fireEvent.change(screen.getByLabelText('Consultant service'), { target: { value: 'adult-endocrinology' } });
    fireEvent.change(screen.getByLabelText('Consultant message'), { target: { value: 'Please help' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await act(async () => { resolve({ data: [], error: null }); });
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(screen.getByLabelText('Consultant service')).toHaveValue('adult-endocrinology');
  });

  it('keeps message chronology rather than sorting unrelated UUIDs', async () => {
    const base = { service_id: 'adult-endocrinology', service_label: 'Endocrinology', audience: 'adult', role: 'consultant' };
    mocks.history.mockResolvedValue({ data: [
      { ...base, id: 'z', content: 'Earlier response', created_at: '2026-01-01T00:00:00Z' },
      { ...base, id: 'a', content: 'Later response', created_at: '2026-01-02T00:00:00Z' },
    ], error: null });
    localStorage.setItem('consultant:selected:assignment', 'adult-endocrinology');
    render(<ConsultantPortal assignmentId="assignment" open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('Earlier response')).toBeInTheDocument());
    expect(mocks.select.mock.calls[0][0].split(', ')).toContain('created_at');
    const position = screen.getByText('Earlier response').compareDocumentPosition(screen.getByText('Later response'));
    expect(position & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('clears loading after history transport rejects', async () => {
    mocks.history.mockRejectedValue(new Error('Network unavailable'));
    render(<ConsultantPortal assignmentId="assignment" open onClose={() => {}} />);
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable'));
    fireEvent.change(screen.getByLabelText('Consultant audience'), { target: { value: 'adult' } });
    fireEvent.change(screen.getByLabelText('Consultant service'), { target: { value: 'adult-endocrinology' } });
    fireEvent.change(screen.getByLabelText('Consultant message'), { target: { value: 'Please help' } });
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });
});

it('opens the saved consult for review without offering a new request', async () => {
  mocks.history.mockResolvedValue({ data: [{
    service_id: 'adult-endocrinology', service_label: 'Endocrinology', audience: 'adult',
    role: 'consultant', id: 'old', content: 'Saved consult', created_at: '2026-01-01T00:00:00Z',
  }], error: null });
  localStorage.setItem('consultant:selected:assignment', 'adult-endocrinology');
  render(<ConsultantPortal assignmentId="assignment" open readOnly onClose={() => {}} />);
  expect(await screen.findByText('Saved consult')).toBeVisible();
  expect(screen.queryByLabelText('Consultant message')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it('keeps the selected consultant and message actions reachable on a short screen', async () => {
  mocks.history.mockResolvedValue({ data: [], error: null });
  const onClose = vi.fn();
  render(<ConsultantPortal assignmentId="assignment" open onClose={onClose} />);
  fireEvent.change(screen.getByLabelText('Consultant service'), { target: { value: 'adult-endocrinology' } });
  const message = screen.getByLabelText('Consultant message');
  fireEvent.change(message, { target: { value: 'Draft for the selected team' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  const modal = screen.getByRole('dialog', { name: 'Consultant Portal' });
  expect(modal).toHaveClass('app-viewport-shell');
  const scroller = message.closest('.overflow-y-auto');
  expect(scroller).toHaveClass('max-h-full');
  expect(scroller).toContainElement(screen.getByRole('button', { name: 'Send' }));
  const close = screen.getByRole('button', { name: 'Close consultant portal' });
  expect(close).toHaveClass('h-11', 'w-11');
  fireEvent.click(close);
  expect(onClose).toHaveBeenCalledOnce();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it('stops offering Send when a search excludes the current consultant, keeping each draft private to its service', async () => {
  mocks.history.mockResolvedValue({ data: [], error: null });
  render(<ConsultantPortal assignmentId="assignment" open onClose={vi.fn()} />);
  const service = screen.getByLabelText('Consultant service');
  const search = screen.getByLabelText('Search consultants');
  fireEvent.change(service, { target: { value: 'adult-endocrinology' } });
  fireEvent.change(screen.getByLabelText('Consultant message'), { target: { value: 'Endocrine draft' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
  fireEvent.change(search, { target: { value: 'Cardiology' } });
  expect(service).toHaveValue('');
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  fireEvent.change(service, { target: { value: 'adult-cardiology' } });
  expect(screen.getByLabelText('Consultant message')).toHaveValue('');
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.change(service, { target: { value: 'adult-endocrinology' } });
  expect(screen.getByLabelText('Consultant message')).toHaveValue('Endocrine draft');
  fireEvent.change(service, { target: { value: '' } });
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

it('keeps an in-flight history read from silently selecting a consultant behind a new search', async () => {
  let release!: (reply: unknown) => void;
  mocks.history.mockReturnValue(new Promise(resolve => { release = resolve; }));
  localStorage.setItem('consultant:selected:assignment', 'adult-endocrinology');
  render(<ConsultantPortal assignmentId="assignment" open onClose={vi.fn()} />);
  const search = screen.getByLabelText('Search consultants');
  fireEvent.change(search, { target: { value: 'Cardiology' } });
  await act(async () => release({ data: [{
    id: 'example', service_id: 'adult-endocrinology', audience: 'adult', role: 'consultant', content: 'Earlier reply',
  }], error: null }));
  fireEvent.change(search, { target: { value: '' } });
  expect(screen.getByLabelText('Consultant service')).toHaveValue('');
  expect(screen.queryByText('Earlier reply')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  expect(mocks.invoke).not.toHaveBeenCalled();
});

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

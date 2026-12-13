import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { OpeningNotesView } from './OpeningNotesView';
import type { OpeningNoteEntry } from '../lib/openingNotes';

const { api } = vi.hoisted(() => ({ api: { forAttempt: vi.fn(), get: vi.fn(), save: vi.fn() } }));
vi.mock('../lib/openingNotesApi', () => ({ openingNotesApi: api }));
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
const { OpeningNotesAttemptPanel } = await import('./OpeningNotesAttemptPanel');

const e = (id: string, over: Partial<OpeningNoteEntry>): OpeningNoteEntry => ({
  id, kind: 'earlier', discipline: 'Physician', timeKind: 'case_day', caseDay: 1, shiftLabel: null, title: `Title ${id}`, body: `Synthetic body ${id}`, planOnly: false, ...over,
});
const entries = [
  e('o', { kind: 'opening', discipline: 'Nursing', timeKind: 'shift', caseDay: null, shiftLabel: 'Day shift', title: 'Synthetic opening' }),
  e('d', { title: 'Synthetic completed visit' }),
  e('p', { title: 'Synthetic plan', planOnly: true }),
];

const assertReadOnly = (root: HTMLElement) => {
  expect(within(root).queryAllByRole('textbox')).toHaveLength(0);
  expect(within(root).queryAllByRole('checkbox')).toHaveLength(0);
  expect(within(root).queryAllByRole('combobox')).toHaveLength(0);
  expect(within(root).queryByRole('button', { name: /save|edit|delete|remove/i })).toBeNull();
};

describe('OpeningNotesView (learner, read-only)', () => {
  it('keeps plans apart from completed visits and expands entries in place', () => {
    render(<OpeningNotesView entries={entries} />);
    const view = screen.getByTestId('opening-notes-view');
    assertReadOnly(view);
    expect(within(screen.getByTestId('opening-note-opening')).getByText('Synthetic opening')).toBeTruthy();
    const plans = screen.getByTestId('opening-notes-plans');
    expect(within(plans).getByText('Synthetic plan')).toBeTruthy();
    expect(within(plans).getByText(/Plan — not yet done/)).toBeTruthy();
    expect(within(plans).queryByText('Synthetic completed visit')).toBeNull();
    const done = screen.getByTestId('opening-note-completed');
    expect(within(done).queryByText('Synthetic body d')).toBeNull();
    const toggle = within(done).getByRole('button');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(within(done).getByText('Synthetic body d')).toBeTruthy();
  });

  it('opens a larger full view with every entry expanded, still read-only, and closes on Escape', () => {
    render(<OpeningNotesView entries={entries} />);
    fireEvent.click(screen.getByRole('button', { name: /open full view/i }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.className).toMatch(/max-w-5xl/);
    for (const id of ['d', 'p']) expect(within(dialog).getByText(`Synthetic body ${id}`)).toBeTruthy();
    assertReadOnly(dialog);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows an empty state with no full-view button', () => {
    render(<OpeningNotesView entries={[]} />);
    expect(screen.getByText(/No opening notes/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /open full view/i })).toBeNull();
  });
});

describe('OpeningNotesAttemptPanel', () => {
  it("renders the attempt's frozen set read-only", async () => {
    api.forAttempt.mockResolvedValueOnce({ assignmentId: 'a1', frozen: true, caseStarted: true, version: 1, entries, entriesSha256: null, capturedAt: null });
    render(<OpeningNotesAttemptPanel accountId="u1" patientId="p1" roomId={4102} assignmentId="a1" />);
    await waitFor(() => expect(screen.getByTestId('opening-notes-view')).toBeTruthy());
    expect(api.forAttempt).toHaveBeenCalledWith('a1', expect.anything());
    expect(screen.getByText(/fixed when this case started/)).toBeTruthy();
    assertReadOnly(screen.getByTestId('opening-notes-view'));
  });
  it('shows an error (never an empty set) when the read fails', async () => {
    api.forAttempt.mockRejectedValueOnce(new Error('forbidden'));
    render(<OpeningNotesAttemptPanel accountId="u1" patientId="p1" roomId={4102} assignmentId="a9" />);
    await waitFor(() => expect(screen.getByTestId('opening-notes-error')).toBeTruthy());
    expect(screen.queryByText(/No opening notes/)).toBeNull();
  });
});

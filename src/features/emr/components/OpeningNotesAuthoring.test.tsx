import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { OpeningNoteEntry, OpeningNoteSet, OpeningNotesScope, PendingOpeningNotesSave } from '../lib/openingNotes';

const { api } = vi.hoisted(() => ({ api: { get: vi.fn(), save: vi.fn(), forAttempt: vi.fn() } }));
vi.mock('../lib/openingNotesApi', () => ({ openingNotesApi: api }));
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));
vi.mock('../../../hooks/useSchools', () => ({ useSchools: () => ({ schools: [], loading: false }) }));
const { OpeningNotesAuthoring } = await import('./OpeningNotesAuthoring');

// Fake server keyed by school + room + patient (each stage room is its own scope).
type Stored = { version: number; entries: OpeningNoteEntry[]; requestId: string | null };
let db: Map<string, Stored>;
let corruptReadback = false;
const k = (s: OpeningNotesScope) => `${s.schoolId}|${s.roomId}|${s.patientId}`;
const toSet = (s: OpeningNotesScope, st: Stored | undefined): OpeningNoteSet => ({
  ...s, setId: st ? `set-${k(s)}` : null, version: st?.version ?? 0, entries: st?.entries ?? [], entriesSha256: null, requestId: st?.requestId ?? null, updatedAt: null, replayed: false,
});

beforeEach(() => {
  db = new Map();
  corruptReadback = false;
  api.get.mockReset().mockImplementation(async (s: OpeningNotesScope) => {
    const set = toSet(s, db.get(k(s)));
    return corruptReadback ? { ...set, entries: set.entries.map((e) => ({ ...e, title: `${e.title} (changed)` })) } : set;
  });
  api.save.mockReset().mockImplementation(async (p: PendingOpeningNotesSave) => {
    const cur = db.get(k(p));
    if ((cur?.version ?? 0) !== p.baseVersion) return { ok: false, kind: 'conflict', message: 'Someone else saved first.' };
    const next = { version: p.baseVersion + 1, entries: p.entries, requestId: p.requestId };
    db.set(k(p), next);
    const set = toSet(p, next);
    return { ok: true, set, setId: set.setId, version: next.version };
  });
});

const schools = [{ id: 's1', label: 'Synthetic School 1' }, { id: 's2', label: 'Synthetic School 2' }];
const renderAuthoring = (roomId = 4102) =>
  render(<OpeningNotesAuthoring accountId="sa" patientId="p1" roomId={roomId} schools={schools} defaultSchoolId="s1" />);

const fillEntry = (editor: HTMLElement, title: string, body: string) => {
  fireEvent.change(within(editor).getByLabelText('Title'), { target: { value: title } });
  fireEvent.change(within(editor).getByLabelText('Note text'), { target: { value: body } });
};

const authorOpeningPlusPlan = async () => {
  await waitFor(() => expect(screen.getByTestId('opening-notes-start')).toBeTruthy());
  fireEvent.click(screen.getByTestId('opening-notes-start'));
  fillEntry(screen.getByTestId('opening-entry-editor-opening'), 'Synthetic opening', 'Synthetic placeholder text.');
  fireEvent.click(screen.getByTestId('opening-notes-add-earlier'));
  const earlier = screen.getByTestId('opening-entry-editor-earlier');
  fillEntry(earlier, 'Synthetic plan', 'Synthetic placeholder plan.');
  fireEvent.click(within(earlier).getByLabelText('Plan only'));
};

describe('OpeningNotesAuthoring (Super Admin)', () => {
  it('saves an opening entry plus a plan and reports saved only after a fresh readback', async () => {
    renderAuthoring();
    await authorOpeningPlusPlan();
    fireEvent.click(screen.getByTestId('opening-notes-save'));
    await waitFor(() => expect(screen.getByTestId('opening-notes-saved').textContent).toMatch(/Saved version 1 \(read back/));
    expect(api.save).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledTimes(2); // initial load + readback
    const [pending] = api.save.mock.calls[0] as [PendingOpeningNotesSave];
    expect(pending).toMatchObject({ schoolId: 's1', roomId: 4102, patientId: 'p1', baseVersion: 0 });
    expect(pending.entries.map((e) => [e.kind, e.discipline, e.planOnly])).toEqual([['opening', 'Nursing', false], ['earlier', 'Physician', true]]);
    // Learner preview of the saved version: plan in its own section.
    expect(within(screen.getByTestId('opening-notes-plans')).getByText('Synthetic plan')).toBeTruthy();
  });

  it('never shows "saved" when the readback differs from what was submitted', async () => {
    renderAuthoring();
    await authorOpeningPlusPlan();
    corruptReadback = true;
    fireEvent.click(screen.getByTestId('opening-notes-save'));
    await waitFor(() => expect(screen.getByTestId('vital-save-unconfirmed')).toBeTruthy());
    expect(screen.queryByTestId('opening-notes-saved')).toBeNull();
    expect(api.save).toHaveBeenCalledTimes(1);
  });

  it('blocks invalid drafts client-side (no write)', async () => {
    renderAuthoring();
    await waitFor(() => expect(screen.getByTestId('opening-notes-start')).toBeTruthy());
    fireEvent.click(screen.getByTestId('opening-notes-start'));
    fireEvent.click(screen.getByTestId('opening-notes-save'));
    expect(screen.getByTestId('opening-notes-errors').textContent).toMatch(/title is required/);
    expect(api.save).not.toHaveBeenCalled();
  });

  it('scopes reads and saves to the selected school; switching school drops the draft', async () => {
    renderAuthoring();
    await authorOpeningPlusPlan();
    fireEvent.change(screen.getByTestId('opening-notes-school'), { target: { value: 's2' } });
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith({ schoolId: 's2', roomId: 4102, patientId: 'p1' }, expect.anything()));
    await waitFor(() => expect(screen.getByTestId('opening-notes-start')).toBeTruthy());
    expect(screen.queryByTestId('opening-entry-editor-earlier')).toBeNull();
    await authorOpeningPlusPlan();
    fireEvent.click(screen.getByTestId('opening-notes-save'));
    await waitFor(() => expect(screen.getByTestId('opening-notes-saved')).toBeTruthy());
    expect((api.save.mock.calls[0] as [PendingOpeningNotesSave])[0]).toMatchObject({ schoolId: 's2', roomId: 4102, patientId: 'p1' });
    expect(db.has('s2|4102|p1')).toBe(true);
    expect(db.has('s1|4102|p1')).toBe(false);
  });

  it('keeps the draft on a version conflict and offers to load the saved version', async () => {
    renderAuthoring();
    await authorOpeningPlusPlan();
    db.set('s1|4102|p1', { version: 1, entries: [], requestId: 'other' });
    fireEvent.click(screen.getByTestId('opening-notes-save'));
    await waitFor(() => expect(screen.getByTestId('opening-notes-load-saved')).toBeTruthy());
    expect((within(screen.getByTestId('opening-entry-editor-opening')).getByLabelText('Title') as HTMLInputElement).value).toBe('Synthetic opening');
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  canonicalEntries,
  checkOpeningNotesSave,
  createPendingOpeningNotesSave,
  groupOpeningEntries,
  newOpeningEntry,
  recheckOpeningNotesSave,
  saveOpeningNotesWithConfirmation,
  validateOpeningEntries,
  type OpeningNoteEntry,
  type OpeningNoteSet,
  type OpeningNotesSaveDeps,
} from './openingNotes';

vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn() } }));
const { toOpeningNotesWriteResult } = await import('./openingNotesApi');

const scope = { schoolId: 's1', roomId: 4102, patientId: 'p1' };
const opening = (over: Partial<OpeningNoteEntry> = {}): OpeningNoteEntry => ({ ...newOpeningEntry('opening'), title: 'Synthetic opening', body: 'Synthetic placeholder.', ...over });
const earlier = (over: Partial<OpeningNoteEntry> = {}): OpeningNoteEntry => ({ ...newOpeningEntry('earlier'), title: 'Synthetic earlier', body: 'Synthetic placeholder.', ...over });
const setOf = (entries: OpeningNoteEntry[], version: number, requestId: string | null, over: Partial<OpeningNoteSet> = {}): OpeningNoteSet => ({
  ...scope, setId: 'set-1', version, entries, entriesSha256: null, requestId, updatedAt: null, replayed: false, ...over,
});

describe('opening notes validation and grouping', () => {
  it('accepts an opening Nursing entry plus earlier entries and a plan', () => {
    expect(validateOpeningEntries([opening(), earlier(), earlier({ planOnly: true })])).toEqual([]);
    expect(validateOpeningEntries([])).toEqual([]);
  });
  it('rejects a missing/second/non-Nursing opening, bad case day and empty text', () => {
    expect(validateOpeningEntries([earlier()]).join(' ')).toMatch(/Nursing opening/);
    expect(validateOpeningEntries([opening(), opening()]).join(' ')).toMatch(/Nursing opening/);
    expect(validateOpeningEntries([opening({ discipline: 'Physician' })]).join(' ')).toMatch(/Nursing opening/);
    expect(validateOpeningEntries([opening({ timeKind: 'case_day', caseDay: 366 })]).join(' ')).toMatch(/case day/);
    expect(validateOpeningEntries([opening({ body: '   ' })]).join(' ')).toMatch(/note text/);
  });
  it('canonical form trims text and nulls the unused timing field', () => {
    const [c] = canonicalEntries([opening({ title: '  T  ', timeKind: 'case_day', caseDay: 2, shiftLabel: 'Day shift' })]);
    expect(c.title).toBe('T');
    expect(c.shiftLabel).toBeNull();
    expect(c.caseDay).toBe(2);
  });
  it('keeps plans apart from completed entries', () => {
    const plan = earlier({ planOnly: true });
    const done = earlier();
    const g = groupOpeningEntries([opening(), done, plan]);
    expect(g.completed.map((e) => e.id)).toEqual([done.id]);
    expect(g.plans.map((e) => e.id)).toEqual([plan.id]);
  });
});

describe('opening notes saved readback', () => {
  const entries = [opening(), earlier({ planOnly: true })];
  const pendingFor = () => createPendingOpeningNotesSave({ scopeKey: 'k', scope, baseVersion: 0, entries });

  it('confirms only when a fresh read shows this request key, version base+1 and the same entries', () => {
    const p = { ...pendingFor(), returnedVersion: 1, returnedSetId: 'set-1' };
    expect(checkOpeningNotesSave(p, setOf(p.entries, 1, p.requestId), { requireResponseIdentity: true }).status).toBe('confirmed');
    expect(checkOpeningNotesSave(p, setOf(p.entries, 1, 'other'), { requireResponseIdentity: true }).status).toBe('unconfirmed');
    expect(checkOpeningNotesSave(p, setOf(p.entries, 2, p.requestId), { requireResponseIdentity: true }).status).toBe('unconfirmed');
    expect(checkOpeningNotesSave(p, setOf([p.entries[0]], 1, p.requestId), { requireResponseIdentity: true }).status).toBe('unconfirmed');
    expect(checkOpeningNotesSave(p, setOf(p.entries, 1, p.requestId, { roomId: 4101 }), { requireResponseIdentity: true }).status).toBe('unconfirmed');
  });
  it('a fresh read with the base version unchanged means "not recorded" (retry allowed)', () => {
    const p = { ...pendingFor(), returnedVersion: 1 };
    const r = checkOpeningNotesSave(p, setOf([], 0, null), { requireResponseIdentity: false });
    expect(r).toMatchObject({ status: 'unconfirmed', notRecorded: true });
  });

  const deps = (over: Partial<OpeningNotesSaveDeps>): OpeningNotesSaveDeps => ({
    write: vi.fn(), read: vi.fn(), isCurrent: () => true, timeoutMs: 50, ...over,
  });

  it('save writes once then confirms from a fresh read', async () => {
    const p = pendingFor();
    const write = vi.fn(async () => ({ ok: true as const, set: setOf(p.entries, 1, p.requestId), setId: 'set-1', version: 1 }));
    const read = vi.fn(async () => setOf(p.entries, 1, p.requestId));
    const out = await saveOpeningNotesWithConfirmation(p, deps({ write, read }));
    expect(out.status).toBe('confirmed');
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it('is never "saved" when the readback differs, times out, or the write fails ambiguously', async () => {
    const p = pendingFor();
    const ok = vi.fn(async () => ({ ok: true as const, set: setOf(p.entries, 1, p.requestId), setId: 'set-1', version: 1 }));
    expect((await saveOpeningNotesWithConfirmation(p, deps({ write: ok, read: async () => setOf([], 0, null) }))).status).toBe('unconfirmed');
    expect((await saveOpeningNotesWithConfirmation(p, deps({ write: ok, read: () => new Promise(() => {}) }))).status).toBe('unconfirmed');
    expect((await saveOpeningNotesWithConfirmation(p, deps({ write: () => new Promise(() => {}), read: vi.fn() }))).status).toBe('unconfirmed');
    expect((await saveOpeningNotesWithConfirmation(p, deps({ write: async () => ({ ok: false, kind: 'error', message: 'network' }), read: vi.fn() }))).status).toBe('unconfirmed');
  });
  it('a definite rejection is reported as rejected (draft kept by the caller)', async () => {
    const out = await saveOpeningNotesWithConfirmation(pendingFor(), deps({ write: async () => ({ ok: false, kind: 'conflict', message: 'x' }) }));
    expect(out).toMatchObject({ status: 'rejected', kind: 'conflict' });
  });
  it('recheck never writes; a stale scope touches nothing', async () => {
    const p = pendingFor();
    const write = vi.fn();
    const out = await recheckOpeningNotesSave(p, deps({ write, read: async () => setOf(p.entries, 1, p.requestId) }));
    expect(out.status).toBe('confirmed');
    expect(write).not.toHaveBeenCalled();
    expect((await saveOpeningNotesWithConfirmation(p, deps({ isCurrent: () => false }))).status).toBe('stale');
  });
});

describe('server error mapping', () => {
  it('maps conflict, forbidden, scope mismatch and not-found', () => {
    expect(toOpeningNotesWriteResult(null, { code: 'PT409', message: 'version_conflict' })).toMatchObject({ ok: false, kind: 'conflict' });
    expect(toOpeningNotesWriteResult(null, { code: '42501', message: 'forbidden' })).toMatchObject({ ok: false, kind: 'forbidden' });
    expect(toOpeningNotesWriteResult(null, { code: '22023', message: 'patient_room_mismatch' })).toMatchObject({ ok: false, kind: 'invalid' });
    expect(toOpeningNotesWriteResult(null, { code: 'PT404', message: 'room_not_found' })).toMatchObject({ ok: false, kind: 'invalid' });
    expect(toOpeningNotesWriteResult(null, { message: 'Failed to fetch' })).toMatchObject({ ok: false, kind: 'error' });
  });
});

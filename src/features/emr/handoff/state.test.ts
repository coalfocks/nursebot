import { describe, expect, it } from 'vitest';
import { addAction, advance, ensureSnapshot, harnessJumpTo, initialState, isFinished, loadState, saveState, signOutStage, stateKey } from './state';
import type { LearnerStageContent } from './types';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };
const content = (id: 'A' | 'B' | 'C'): LearnerStageContent => ({ stageId: id, openingNote: `note ${id}`, teamCare: [] });
const T0 = 1_000_000;

describe('handoff state machine', () => {
  it('starts on Stage A with nothing after it', () => {
    const s = initialState('p', T0);
    expect(s.currentIndex).toBe(0); expect(s.stages).toHaveLength(1);
  });
  it('records actions only on the open stage and ignores empty or oversized text', () => {
    let s = initialState('p', T0);
    s = addAction(s, 0, '  checked the line  ', T0 + 5000);
    expect(s.stages[0].actions).toEqual([{ id: 'act-0-1', atSec: 5, text: 'checked the line' }]);
    expect(addAction(s, 0, '   ', T0)).toBe(s);
    expect(addAction(s, 0, 'x'.repeat(501), T0)).toBe(s);
    expect(addAction(s, 1, 'wrong stage', T0)).toBe(s);
  });
  it('signs out once; the sign-out is then read-only and so is the action list', () => {
    let s = initialState('p', T0);
    expect(signOutStage(s, 0, 'ab', T0)).toBe(s); // too short
    s = signOutStage(s, 0, 'Handoff to next nurse', T0 + 90_000);
    expect(s.stages[0].signOut).toMatchObject({ text: 'Handoff to next nurse', atSec: 90 });
    expect(signOutStage(s, 0, 'A different sign-out', T0 + 99_000)).toBe(s); // second submit changes nothing
    expect(addAction(s, 0, 'late action', T0 + 100_000)).toBe(s);
  });
  it('advances exactly once, and only after sign-out', () => {
    const s0 = initialState('p', T0);
    expect(advance(s0, 0, T0)).toBe(s0); // not signed out yet
    const signed = signOutStage(s0, 0, 'sign-out A', T0);
    const b = advance(signed, 0, T0 + 1000);
    expect(b.currentIndex).toBe(1); expect(b.stages).toHaveLength(2); expect(b.stages[1].startedAtMs).toBe(T0 + 1000);
    expect(advance(b, 0, T0 + 2000)).toBe(b); // a second click on A's Continue
    expect(advance(b, 0, T0 + 2000).stages).toHaveLength(2);
    expect(advance(b, 1, T0)).toBe(b); // B is not signed out
  });
  it('cannot go past Stage C, and finishes when C is signed out', () => {
    let s = initialState('p', T0);
    for (let i = 0; i < 3; i++) { s = signOutStage(s, i, `sign-out ${i}`, T0); s = advance(s, i, T0); }
    expect(s.currentIndex).toBe(2); expect(s.stages).toHaveLength(3); expect(isFinished(s)).toBe(true);
    expect(advance(s, 2, T0)).toBe(s);
  });
  it('freezes stage content once and never overwrites it', () => {
    let s = initialState('p', T0);
    s = ensureSnapshot(s, 0, content('A'));
    expect(ensureSnapshot(s, 0, { ...content('A'), openingNote: 'edited later' })).toBe(s);
    expect(s.stages[0].snapshot?.openingNote).toBe('note A');
    expect(ensureSnapshot(s, 1, content('B'))).toBe(s); // a stage that is not open cannot be filled
  });
  it('survives a reload and rejects damaged or mismatched saved data', () => {
    const st = store();
    let s = initialState('p', T0); s = signOutStage(s, 0, 'sign-out A', T0); s = advance(s, 0, T0);
    saveState(st, s);
    expect(loadState(st, 'p')).toEqual(s);
    expect(loadState(st, 'other')).toBeNull();
    st.raw.set(stateKey('p'), '{not json'); expect(loadState(st, 'p')).toBeNull();
    // a saved object that claims Stage C with no earlier sign-outs is not trusted
    st.raw.set(stateKey('p'), JSON.stringify({ version: 1, patientId: 'p', currentIndex: 2, stages: [{ startedAtMs: 1, actions: [], signOut: null, snapshot: null }, { startedAtMs: 1, actions: [], signOut: null, snapshot: null }, { startedAtMs: 1, actions: [], signOut: null, snapshot: null }] }));
    expect(loadState(st, 'p')).toBeNull();
  });
  it('harness jump fills earlier stages and leaves later ones absent', () => {
    const s = harnessJumpTo('p', 1, T0, [content('A'), content('B')]);
    expect(s.currentIndex).toBe(1); expect(s.stages).toHaveLength(2);
    expect(s.stages[0].signOut?.text).toMatch(/Harness/); expect(s.stages[1].signOut).toBeNull();
  });
});

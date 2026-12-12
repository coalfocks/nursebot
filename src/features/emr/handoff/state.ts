import type { HandoffState, LearnerStageContent, StageProgress } from './types';
import { STAGE_IDS } from './types';

export interface KeyValueStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }

export const stateKey = (patientId: string) => `emr-handoff:state:${patientId}`;
export const MAX_ACTION_CHARS = 500;
export const MAX_SIGN_OUT_CHARS = 1500;
export const MIN_SIGN_OUT_CHARS = 3;

const LAST = STAGE_IDS.length - 1;
const fresh = (now: number): StageProgress => ({ startedAtMs: now, snapshot: null, actions: [], signOut: null });

export function initialState(patientId: string, now: number): HandoffState {
  return { version: 2, patientId, currentIndex: 0, stages: [fresh(now)] };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Reads saved progress. Anything that does not look right is treated as "no progress", never trusted. */
export function loadState(storage: KeyValueStorage, patientId: string): HandoffState | null {
  try {
    const raw = storage.getItem(stateKey(patientId));
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!isObj(s) || s.version !== 2 || s.patientId !== patientId || !Number.isInteger(s.currentIndex) || !Array.isArray(s.stages)) return null;
    const idx = s.currentIndex as number;
    if (idx < 0 || idx > LAST || s.stages.length !== idx + 1) return null;
    const ok = (s.stages as unknown[]).every((p, i) => isObj(p) && Number.isFinite(p.startedAtMs) && Array.isArray(p.actions)
      && (p.signOut === null || (isObj(p.signOut) && typeof p.signOut.text === 'string')) && (i === idx || p.signOut !== null));
    return ok ? (s as unknown as HandoffState) : null;
  } catch { return null; }
}

export function saveState(storage: KeyValueStorage, state: HandoffState): void {
  storage.setItem(stateKey(state.patientId), JSON.stringify(state));
}

const withStage = (state: HandoffState, index: number, patch: Partial<StageProgress>): HandoffState => ({
  ...state, stages: state.stages.map((p, i) => (i === index ? { ...p, ...patch } : p)),
});

export const isStageComplete = (state: HandoffState, index: number): boolean => state.stages[index]?.signOut != null;
export const isFinished = (state: HandoffState): boolean => state.currentIndex === LAST && isStageComplete(state, LAST);
export const elapsedSec = (state: HandoffState, index: number, now: number): number => Math.max(0, Math.floor((now - state.stages[index].startedAtMs) / 1000));

/*
 * Every transition below returns the SAME object when it does not apply (wrong stage, already done, empty text),
 * so repeating a click, a submit or a reload can never apply it twice.
 */

/** Freezes the opened stage's content and monitoring settings the first time it is seen. Later edits by an author do not touch it. */
export function ensureSnapshot(state: HandoffState, index: number, content: LearnerStageContent): HandoffState {
  if (index !== state.currentIndex || state.stages[index].snapshot) return state;
  return withStage(state, index, { snapshot: content });
}

export function addAction(state: HandoffState, index: number, text: string, now: number): HandoffState {
  const t = text.trim();
  const p = state.stages[index];
  if (index !== state.currentIndex || !p || p.signOut || t.length === 0 || t.length > MAX_ACTION_CHARS) return state;
  return withStage(state, index, { actions: [...p.actions, { id: `act-${index}-${p.actions.length + 1}`, atSec: elapsedSec(state, index, now), text: t }] });
}

/** Signing out completes the stage. It can happen once; the saved sign-out is read-only from then on. */
export function signOutStage(state: HandoffState, index: number, text: string, now: number): HandoffState {
  const t = text.trim();
  const p = state.stages[index];
  if (index !== state.currentIndex || !p || p.signOut || t.length < MIN_SIGN_OUT_CHARS || t.length > MAX_SIGN_OUT_CHARS) return state;
  return withStage(state, index, { signOut: { text: t, atSec: elapsedSec(state, index, now), signedAtMs: now } });
}

/** The single Continue. Moves on only from the stage the click was made on, only once it is signed out, only once. */
export function advance(state: HandoffState, fromIndex: number, now: number): HandoffState {
  if (fromIndex !== state.currentIndex || state.currentIndex >= LAST || !isStageComplete(state, fromIndex)) return state;
  return { ...state, currentIndex: state.currentIndex + 1, stages: [...state.stages, fresh(now)] };
}

/**
 * TEST HARNESS ONLY: puts progress at stage `target`, filling earlier stages with a placeholder sign-out.
 * The learner path never calls this; it is not reachable from the learner screens.
 */
export function harnessJumpTo(patientId: string, target: number, now: number, snapshots: LearnerStageContent[]): HandoffState {
  const t = Math.min(LAST, Math.max(0, target));
  const stages: StageProgress[] = [];
  for (let i = 0; i <= t; i++) {
    stages.push({
      startedAtMs: now - (t - i + 1) * 600_000,
      snapshot: snapshots[i] ?? null,
      actions: i < t ? [{ id: `act-${i}-1`, atSec: 60, text: '[Harness] placeholder learner action' }] : [],
      signOut: i < t ? { text: `[Harness] placeholder sign-out for Stage ${STAGE_IDS[i]}`, atSec: 540, signedAtMs: now - (t - i) * 600_000 } : null,
    });
  }
  return { version: 2, patientId, currentIndex: t, stages };
}

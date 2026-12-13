import type { AuthorConfig } from './types';

/**
 * When the fetal strip starts, per stage.
 *  off                            no fetal channels (e.g. postpartum)
 *  connected                      connected from the start of the stage
 *  order_connection               nothing until an order is placed AND the monitor is actually connected, in that order
 *  prerequisite_order_connection  nothing until a prerequisite event, then the order, then the actual connection, in that order
 */
export type FetalStartTiming = 'connected' | 'order_connection' | 'prerequisite_order_connection';
export type FetalStartMode = 'off' | FetalStartTiming;
export type FetalEvent = 'prerequisite' | 'order' | 'connect';

export const FETAL_MODE_LABELS: Record<FetalStartMode, string> = {
  off: 'Off (for example postpartum rooms)',
  connected: 'Already connected at the start of the stage',
  order_connection: 'After an order and the actual connection',
  prerequisite_order_connection: 'After a prerequisite event, then an order and the actual connection',
};

/** What has happened so far in one attempt, in attempt seconds. Saved with the attempt so a reload keeps it. */
export interface FetalConnectionState { prerequisiteAtSec: number | null; orderAtSec: number | null; connectedAtSec: number | null }
export const emptyFetalState = (): FetalConnectionState => ({ prerequisiteAtSec: null, orderAtSec: null, connectedAtSec: null });

/** Off is "fetal channels off"; the remembered timing is kept so switching back on restores it. */
export function fetalStartMode(config: Pick<AuthorConfig, 'fetalChannelsEnabled' | 'fetalStart'>): FetalStartMode {
  return config.fetalChannelsEnabled ? (config.fetalStart ?? 'connected') : 'off';
}

/** Second the learner's fetal strip begins, or null while it has not (so: no fetal data at all). */
export function fetalConnectedAt(mode: FetalStartMode, state: FetalConnectionState): number | null {
  if (mode === 'off') return null;
  if (mode === 'connected') return 0;
  return state.connectedAtSec;
}

export interface FetalEventResult { state: FetalConnectionState; applied: boolean; message: string }

/**
 * Applies one synthetic event. Events count only in order and only once: an event that arrives too early is refused,
 * not remembered, so nothing is ever backfilled. Returns the same state object when nothing changed.
 */
export function applyFetalEvent(mode: FetalStartMode, state: FetalConnectionState, event: FetalEvent, nowSec: number): FetalEventResult {
  const at = Math.max(0, Math.floor(nowSec));
  const refuse = (message: string): FetalEventResult => ({ state, applied: false, message });
  if (mode === 'off' || mode === 'connected') return refuse(mode === 'off' ? 'Ignored: fetal channels are off in this stage.' : 'Ignored: this stage is already connected from the start.');
  const needsPrerequisite = mode === 'prerequisite_order_connection';
  if (event === 'prerequisite') {
    if (!needsPrerequisite) return refuse('Ignored: this stage has no prerequisite event.');
    if (state.prerequisiteAtSec != null) return refuse('Already recorded.');
    return { state: { ...state, prerequisiteAtSec: at }, applied: true, message: `Prerequisite event recorded at ${at}s.` };
  }
  if (event === 'order') {
    if (needsPrerequisite && state.prerequisiteAtSec == null) return refuse('Ignored: the prerequisite event has not happened yet.');
    if (state.orderAtSec != null) return refuse('Already recorded.');
    return { state: { ...state, orderAtSec: at }, applied: true, message: `Order recorded at ${at}s.` };
  }
  if (state.orderAtSec == null) return refuse('Ignored: there is no order yet.');
  if (state.connectedAtSec != null) return refuse('Already connected.');
  return { state: { ...state, connectedAtSec: at }, applied: true, message: `Fetal monitor connected at ${at}s. The strip starts here; nothing before it is shown.` };
}

/* ---------- saved with the attempt ---------- */
export interface FetalStorage { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const fetalKey = (attemptId: string) => `emr-monitoring:fetal:${attemptId}`;
export const FETAL_CHANGED_EVENT = 'emr-monitoring:fetal-changed';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** Reads saved events. A saved state that breaks the order rules (connected without an order, etc.) is not trusted. */
export function loadFetalState(attemptId: string, storage: FetalStorage): FetalConnectionState {
  try {
    const raw = JSON.parse(storage.getItem(fetalKey(attemptId)) ?? 'null');
    if (!raw || typeof raw !== 'object') return emptyFetalState();
    const s: FetalConnectionState = { prerequisiteAtSec: num(raw.prerequisiteAtSec), orderAtSec: num(raw.orderAtSec), connectedAtSec: num(raw.connectedAtSec) };
    if (s.connectedAtSec != null && s.orderAtSec == null) return emptyFetalState();
    return s;
  } catch { return emptyFetalState(); }
}

export function saveFetalState(attemptId: string, storage: FetalStorage, state: FetalConnectionState): void {
  storage.setItem(fetalKey(attemptId), JSON.stringify(state));
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(FETAL_CHANGED_EVENT, { detail: { attemptId } }));
}

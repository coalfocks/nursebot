import type { AttemptClock, LearnerMark, OxygenTimelineEntry } from './types';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const clockKey = (attemptId: string) => `emr-monitoring:clock:${attemptId}`;
const marksKey = (attemptId: string) => `emr-monitoring:marks:${attemptId}`;
export const testOrdersKey = (attemptId: string) => `emr-monitoring:orders:${attemptId}`;

/**
 * Elapsed time is always `now - startedAt`, so hidden tabs (throttled timers), tab switches and reloads
 * cannot make it drift or restart. The start time is stored once per attempt and never rewritten while
 * the attempt runs. In production this value comes from the server's attempt record, not local storage.
 */
export function createAttemptClock(
  attemptId: string,
  storage: KeyValueStorage,
  now: () => number = Date.now,
  options: { startedAtMs?: number } = {},
): AttemptClock & { startedAtMs: number; shift(deltaSec: number): void; restart(): void } {
  const read = (): number | null => {
    const raw = storage.getItem(clockKey(attemptId));
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  let startedAtMs = read();
  if (startedAtMs == null) {
    startedAtMs = options.startedAtMs ?? now();
    storage.setItem(clockKey(attemptId), String(startedAtMs));
  }
  const clock = {
    attemptId,
    get startedAtMs() { return startedAtMs as number; },
    elapsedSec: () => Math.max(0, (now() - (startedAtMs as number)) / 1000),
    /** Preview tool only: move the clock forward so a tester can skip ahead. */
    shift(deltaSec: number) { startedAtMs = (startedAtMs as number) - deltaSec * 1000; storage.setItem(clockKey(attemptId), String(startedAtMs)); },
    restart() { startedAtMs = now(); storage.setItem(clockKey(attemptId), String(startedAtMs)); },
  };
  return clock;
}

export function loadMarks(attemptId: string, storage: KeyValueStorage): LearnerMark[] {
  try {
    const parsed = JSON.parse(storage.getItem(marksKey(attemptId)) ?? '[]');
    return Array.isArray(parsed)
      ? parsed.filter((m): m is LearnerMark => m && typeof m.id === 'string' && Number.isFinite(m.atSec) && typeof m.label === 'string')
      : [];
  } catch { return []; }
}

export function saveMarks(attemptId: string, storage: KeyValueStorage, marks: LearnerMark[]): void {
  storage.setItem(marksKey(attemptId), JSON.stringify(marks));
}

/** Preview-only synthetic orders placed from the test form, kept per attempt like marks. */
export function loadTestOrders(attemptId: string, storage: KeyValueStorage): OxygenTimelineEntry[] {
  try {
    const parsed = JSON.parse(storage.getItem(testOrdersKey(attemptId)) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((o): o is OxygenTimelineEntry => o && o.kind === 'ordered' && typeof o.id === 'string' && Number.isFinite(o.atSec) && o.support) : [];
  } catch { return []; }
}

export function saveTestOrders(attemptId: string, storage: KeyValueStorage, orders: OxygenTimelineEntry[]): void {
  storage.setItem(testOrdersKey(attemptId), JSON.stringify(orders));
}

export function formatElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}` : `${m}:${String(r).padStart(2, '0')}`;
}

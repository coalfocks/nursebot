/**
 * Client for the monitoring API. Learners get meta and samples that the SERVER has already clamped to its own clock for
 * their attempt; they never receive the settings, and the browser never tells the server what time it is.
 *
 * The feature is off unless VITE_EMR_MONITORING_API_URL is set at build time, so a build without it behaves exactly as before.
 */
import { supabase } from '../../../lib/supabase';
import type { AttemptClock, LearnerMeta, LearnerMonitoringSource, LearnerWindow, AuthorConfig } from './types';

export const monitoringApiBase = (): string | null => {
  const raw = import.meta.env.VITE_EMR_MONITORING_API_URL as string | undefined;
  return raw ? raw.replace(/\/+$/, '') : null;
};

export class MonitoringApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

async function token(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  const t = data.session?.access_token;
  if (!t) throw new MonitoringApiError(401, 'Sign in again to see monitoring.');
  return t;
}

export async function monitoringFetch<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const base = monitoringApiBase();
  if (!base) throw new MonitoringApiError(404, 'Monitoring is not enabled.');
  const res = await fetch(`${base}${path}`, {
    method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await token()}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON error body */ }
  if (!res.ok) {
    const message = (data as { message?: string; error?: string } | null)?.message ?? (data as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
    throw new MonitoringApiError(res.status, message, data);
  }
  return data as T;
}

/**
 * The attempt clock for a server-held attempt. It is the server's elapsed time at the last answer plus the time since that
 * answer arrived, so it keeps moving between requests and is corrected by every response. A reload cannot move it: the
 * first answer after a reload carries the server's number again.
 */
export function createServerAttemptClock(attemptId: string): AttemptClock & { sync(serverElapsedSec: number, ended?: boolean): void; hasSynced(): boolean } {
  let frozen = false; let base = 0; let at = typeof performance !== 'undefined' ? performance.now() : Date.now(); let synced = false;
  const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  return {
    attemptId,
    // Once the server says the case is completed the clock stops at the server's number; it does not run on locally.
    elapsedSec: () => (frozen ? base : base + (nowMs() - at) / 1000),
    sync(serverElapsedSec: number, ended = false) { if (Number.isFinite(serverElapsedSec)) { base = serverElapsedSec; at = nowMs(); synced = true; if (ended) frozen = true; } },
    hasSynced: () => synced,
  };
}

type MetaBody = LearnerMeta & { elapsedSec: number; ended?: boolean };
type WindowBody = LearnerWindow & { elapsedSec: number; ended?: boolean };

export function createServerLearnerSource(assignmentId: string, clock: ReturnType<typeof createServerAttemptClock>): LearnerMonitoringSource {
  const base = `/assignments/${encodeURIComponent(assignmentId)}`;
  return {
    async getMeta() {
      const m = await monitoringFetch<MetaBody>(`${base}/meta`, { method: 'POST', body: {} });
      clock.sync(m.elapsedSec, m.ended);
      const { enabled, fetalChannelsEnabled, oximetryEnabled } = m;
      return { enabled, fetalChannelsEnabled, oximetryEnabled };
    },
    async getWindow(request) {
      const w = await monitoringFetch<WindowBody>(`${base}/window`, { method: 'POST', body: { fromSec: request.fromSec, toSec: request.toSec } });
      clock.sync(w.elapsedSec, w.ended);
      const { elapsedSec: _elapsed, ended: _ended, ...window } = w; void _elapsed; void _ended;
      return window;
    },
  };
}

/* ---------- Super Admin ---------- */
export interface MonitoringRoomRow { room_id: number; room_number: string; has_config: boolean; config_version: number | null; enabled: boolean }
export const listMonitoringRooms = () => monitoringFetch<MonitoringRoomRow[]>('/rooms');
export const getMonitoringRoomConfig = (roomId: number) => monitoringFetch<{ config: AuthorConfig | null; version: number }>(`/rooms/${roomId}/config`);
export const saveMonitoringRoomConfig = (roomId: number, config: AuthorConfig, expectedVersion: number) =>
  monitoringFetch<{ version: number }>(`/rooms/${roomId}/config`, { method: 'PUT', body: { config, expectedVersion } });

export interface HarnessAttemptRow { assignment_id: string; learner_name: string; school_name: string; room_id: number; room_number: string; started_at: string; elapsed_sec: number; fetal_start: string; fetal_enabled: boolean; fetal_state: { prerequisiteAtSec: number | null; orderAtSec: number | null; connectedAtSec: number | null } }
export const listHarnessAttempts = () => monitoringFetch<HarnessAttemptRow[]>('/harness/attempts');
export const sendHarnessFetalEvent = (assignmentId: string, event: 'prerequisite' | 'order' | 'connect') =>
  monitoringFetch<{ applied: boolean; message: string }>(`/harness/assignments/${assignmentId}/fetal-event`, { method: 'POST', body: { event } });

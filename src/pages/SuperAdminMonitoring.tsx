import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate } from 'react-router-dom';
import AdminLayout from '../components/admin/AdminLayout';
import MonitoringAuthoring from '../features/emr/monitoring/MonitoringAuthoring';
import { defaultConfig } from '../features/emr/monitoring/config';
import { fetalStartMode } from '../features/emr/monitoring/fetalConnection';
import {
  getMonitoringRoomConfig, listHarnessAttempts, listMonitoringRooms, monitoringApiBase, saveMonitoringRoomConfig, sendHarnessFetalEvent,
  type HarnessAttemptRow, type MonitoringRoomRow,
} from '../features/emr/monitoring/serverApi';
import type { AuthorConfig } from '../features/emr/monitoring/types';
import { useAuthStore } from '../stores/authStore';
import { isSuperAdmin } from '../lib/roles';

/**
 * Super Admin: author the Monitoring settings for each room (the existing editor, now saving to the server), and a small
 * test harness for the conditional fetal start modes. Settings saved here reach learners only through NEW attempts:
 * an attempt that has already opened Monitoring keeps the settings it opened with.
 */
export default function SuperAdminMonitoring() {
  const { profile, user } = useAuthStore();
  const [rooms, setRooms] = useState<MonitoringRoomRow[] | null>(null);
  const [error, setError] = useState('');
  const versions = useRef<Record<string, number>>({});
  const allowed = isSuperAdmin(profile);

  useEffect(() => {
    if (!allowed || !monitoringApiBase()) return;
    listMonitoringRooms().then(setRooms).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [allowed]);

  const stages = useMemo(() => (rooms ?? []).map((r) => ({ id: String(r.room_id), label: `Room ${r.room_number}${r.has_config ? (r.enabled ? '' : ' (off)') : ' (not set up)'}` })), [rooms]);
  const loadConfig = useCallback(async (stageId: string): Promise<AuthorConfig> => {
    const { config, version } = await getMonitoringRoomConfig(Number(stageId));
    versions.current[stageId] = version;
    return config ?? defaultConfig();
  }, []);
  const saveConfig = useCallback(async (stageId: string, config: AuthorConfig) => {
    const { version } = await saveMonitoringRoomConfig(Number(stageId), config, versions.current[stageId] ?? 0);
    versions.current[stageId] = version;
  }, []);

  if (!user) return <Navigate to="/login" replace />;
  if (!allowed) return <Navigate to="/dashboard" replace />;
  return (
    <AdminLayout>
      <div className="mx-auto max-w-5xl space-y-8 p-6">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Monitoring settings by room</h1>
          <p className="mt-1 text-sm text-slate-600">Learners get these settings when they first open Monitoring for an assignment, and keep them for that attempt. New assignments and fresh attempts pick up what you save here.</p>
        </div>
        {!monitoringApiBase() && <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">The Monitoring API is not configured for this build.</p>}
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {rooms && stages.length === 0 && <p className="text-sm text-slate-600">No rooms yet.</p>}
        {rooms && stages.length > 0 && <MonitoringAuthoring profile={profile} stages={stages} loadConfig={loadConfig} saveConfig={saveConfig} />}
        <FetalHarness />
      </div>
    </AdminLayout>
  );
}

/** Test harness (Super Admin only): synthetic events for the conditional fetal start modes, on a learner's attempt. */
function FetalHarness() {
  const [rows, setRows] = useState<HarnessAttemptRow[] | null>(null);
  const [message, setMessage] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const refresh = useCallback(() => { listHarnessAttempts().then(setRows).catch((e) => setError(e instanceof Error ? e.message : String(e))); }, []);
  useEffect(() => { if (monitoringApiBase()) refresh(); }, [refresh]);
  const fire = async (id: string, event: 'prerequisite' | 'order' | 'connect') => {
    try { const r = await sendHarnessFetalEvent(id, event); setMessage((m) => ({ ...m, [id]: r.message })); refresh(); }
    catch (e) { setMessage((m) => ({ ...m, [id]: e instanceof Error ? e.message : String(e) })); }
  };
  const fmt = (v: number | null) => (v == null ? 'not yet' : `${Math.floor(v / 60)}:${String(Math.floor(v % 60)).padStart(2, '0')}`);
  return (
    <section className="space-y-3 rounded border-2 border-dashed border-amber-400 bg-amber-50 p-4" aria-label="Fetal start test harness" data-testid="fetal-harness-admin">
      <h2 className="text-sm font-semibold text-amber-900">Test harness: fetal strip events (not part of the learner EMR)</h2>
      <p className="text-xs text-amber-900">Lists attempts that have opened Monitoring. Events apply in order and once; an early press is refused and not remembered. The strip starts at the connection time, with no backfill.</p>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      {rows && rows.length === 0 && <p className="text-sm text-amber-900">No attempts yet. Open Monitoring as a learner first.</p>}
      <ul className="space-y-2">
        {(rows ?? []).map((r) => {
          const mode = r.fetal_enabled ? r.fetal_start : 'off';
          const conditional = mode === 'order_connection' || mode === 'prerequisite_order_connection';
          return (
            <li key={r.assignment_id} className="rounded border border-amber-300 bg-white p-2 text-sm" data-testid="harness-attempt">
              <p><strong>{r.learner_name}</strong> · {r.school_name} · Room {r.room_number} · fetal start: <code>{fetalStartMode({ fetalChannelsEnabled: r.fetal_enabled, fetalStart: r.fetal_start as never })}</code> · attempt at {fmt(r.elapsed_sec)}</p>
              <p className="text-xs text-slate-600">Prerequisite: {fmt(r.fetal_state.prerequisiteAtSec)} · Order: {fmt(r.fetal_state.orderAtSec)} · Connected: {fmt(r.fetal_state.connectedAtSec)}</p>
              {conditional ? (
                <div className="mt-1 flex flex-wrap gap-2">
                  {mode === 'prerequisite_order_connection' && <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire(r.assignment_id, 'prerequisite')}>1. Prerequisite event</button>}
                  <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire(r.assignment_id, 'order')}>Place fetal monitor order</button>
                  <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire(r.assignment_id, 'connect')}>Connect fetal monitor</button>
                </div>
              ) : <p className="text-xs text-slate-600">No events apply in this mode.</p>}
              {message[r.assignment_id] && <p role="status" className="mt-1 text-xs text-amber-900">{message[r.assignment_id]}</p>}
            </li>
          );
        })}
      </ul>
      <button type="button" className="text-xs underline" onClick={refresh}>Refresh</button>
    </section>
  );
}

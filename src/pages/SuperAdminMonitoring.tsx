import { useCallback, useEffect, useMemo, useState } from 'react';
import { Navigate } from 'react-router-dom';
import AdminLayout from '../components/admin/AdminLayout';
import MonitoringAuthoring, { FROZEN_AT_CASE_START, type VersionedConfig } from '../features/emr/monitoring/MonitoringAuthoring';
import { defaultConfig } from '../features/emr/monitoring/config';
import {
  getMonitoringRoomConfig, listMonitoringRooms, monitoringApiBase, saveMonitoringRoomConfig, type MonitoringRoomRow,
} from '../features/emr/monitoring/serverApi';
import type { AuthorConfig } from '../features/emr/monitoring/types';
import { useAuthStore } from '../stores/authStore';
import { isSuperAdmin } from '../lib/roles';

/**
 * Super Admin: author the Monitoring settings for each room (the existing editor, now saving to the server). Settings are frozen at Case Start for each attempt: a save reaches
 * NEW attempts only. Every read carries the config and its version together; a save sends the version the draft was read
 * at and the server refuses it (409) if the room changed since.
 */
export default function SuperAdminMonitoring() {
  const { profile, user } = useAuthStore();
  const [rooms, setRooms] = useState<MonitoringRoomRow[] | null>(null);
  const [error, setError] = useState('');
  const allowed = isSuperAdmin(profile);
  const userId = user?.id;

  useEffect(() => {
    // A different account starts from nothing: no rooms, errors or drafts carried over from the previous one.
    setRooms(null); setError('');
    if (!allowed || !userId || !monitoringApiBase()) return;
    let alive = true;
    listMonitoringRooms().then((r) => alive && setRooms(r)).catch((e) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => { alive = false; };
  }, [allowed, userId]);

  const stages = useMemo(() => (rooms ?? []).map((r) => ({ id: String(r.room_id), label: `Room ${r.room_number}${r.has_config ? (r.enabled ? '' : ' (off)') : ' (not set up)'}` })), [rooms]);
  // Config and version travel together from one response; nothing here caches a version per room.
  const loadConfig = useCallback(async (stageId: string): Promise<VersionedConfig> => {
    const { config, version } = await getMonitoringRoomConfig(Number(stageId));
    return { config: config ?? defaultConfig(), revision: version };
  }, []);
  const saveConfig = useCallback(async (stageId: string, config: AuthorConfig, baseRevision: number | null) => {
    if (config.telemetry && !(await getMonitoringRoomConfig(Number(stageId))).telemetrySupported) {
      throw new Error('Cardiac telemetry is not available on this server yet. Your draft is unchanged.');
    }
    const { version } = await saveMonitoringRoomConfig(Number(stageId), config, baseRevision ?? 0);
    return { revision: version };
  }, []);

  if (!user) return <Navigate to="/login" replace />;
  if (!allowed) return <Navigate to="/dashboard" replace />;
  return (
    <AdminLayout>
      <div className="mx-auto max-w-5xl space-y-8 p-6">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Monitoring settings by room</h1>
          <p className="mt-1 text-sm text-slate-600">{FROZEN_AT_CASE_START}</p>
        </div>
        {!monitoringApiBase() && <p role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">The Monitoring API is not configured for this build.</p>}
        {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
        {rooms && stages.length === 0 && <p className="text-sm text-slate-600">No rooms yet.</p>}
        {rooms && stages.length > 0 && <MonitoringAuthoring key={userId} accountKey={userId} profile={profile} stages={stages} loadConfig={loadConfig} saveConfig={saveConfig} />}
      </div>
    </AdminLayout>
  );
}

import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import type { VitalSigns } from './types';
import type { FlowsheetObservation } from './vitalFlowsheet';

export type Check = {
  minute: number; hr: number; sys: number; dia: number; rr: number; temp: number; sat: number;
  pain?: number; device?: string; flow?: number;
};
export type Plan = { revision: number; readings: Check[] };
export type Reached = { stage: string; ended: boolean; readings: (Check & { stage: string })[] };
export type StageFeed = { key: string; data?: Reached; failed?: boolean };
export const isLd05 = (room?: string) => /^L&D05[ABC]$/.test(room?.replace(/\s/g,'').toUpperCase() ?? '');

async function query<T>(name: string, args: Record<string, unknown>): Promise<T> {
  // These two functions postdate the generated Supabase types.
  const invoke = supabase.rpc as unknown as (name: string, args: Record<string,unknown>) =>
    PromiseLike<{ data: T | null; error: { code?: string } | null }>;
  const { data, error } = await invoke.call(supabase, name, args);
  if (error || !data) throw new Error(error?.code === 'PT409' ? 'Schedule changed. Refresh the chart to review.' : 'Could not verify the schedule. Refresh the chart before retrying.');
  return data;
}

export function stagePlan(room: number, patient: string, save?: Plan) {
  return query<Plan>('ld05_vital_plan', { p_room: room, p_patient: patient,
    ...(save && { p_revision: save.revision, p_readings: save.readings }) });
}

export function useStageFeed(key: string, room?: string, id?: number | null, patient?: string, assignment?: string | null) {
  const [feed, setFeed] = useState<StageFeed>();
  useEffect(() => {
    if (!isLd05(room) || !id || !patient || !assignment) return;
    let active = true, busy = false, ended = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      if (!active || busy || ended || document.hidden) return;
      clearTimeout(timer);
      busy = true;
      try {
        const data = await query<Reached>('ld05_reached_vitals', { p_room:id, p_patient:patient, p_assignment:assignment });
        if (!active) return;
        if (data.stage !== room?.trim().toUpperCase().slice(-1) || !Array.isArray(data.readings)) throw new Error();
        ended = data.ended;
        setFeed(old => old?.key === key && !old.failed && JSON.stringify(old.data) === JSON.stringify(data) ? old : { key, data });
      } catch {
        if (active) setFeed({ key, failed:true });
      } finally {
        busy = false;
        if (active && !ended) timer = setTimeout(load, 10000);
      }
    };
    void load();
    document.addEventListener('visibilitychange',load);
    return () => { active = false; clearTimeout(timer); document.removeEventListener('visibilitychange',load); };
  }, [key,room,id,patient,assignment]);
  return feed?.key === key ? feed : undefined;
}

// Stage minutes extend the chart's own opening time, never the browser's date.
// Prior stages use a separate read-only view because a new stage has its own clock.
export function reachedRows(feed: StageFeed | undefined, latest: VitalSigns | undefined, assignment?: string | null): FlowsheetObservation[] {
  const data = feed?.data;
  if (!data || !latest || !assignment || !Number.isFinite(Date.parse(latest.timestamp))) return [];
  return data.readings.filter(r => r.stage === data.stage).map(r => ({
    id: 'elapsed-' + assignment + '-' + r.minute, patientId: latest.patientId, assignmentId:assignment,
    timestamp: new Date(Date.parse(latest.timestamp) + r.minute * 60000).toISOString(),
    heartRate:r.hr, bloodPressureSystolic:r.sys, bloodPressureDiastolic:r.dia, respiratoryRate:r.rr,
    temperature:r.temp, temperatureRaw:r.temp, oxygenSaturation:r.sat, oxygenDevice:r.device, oxygenFlowLpm:r.flow,
    pain:r.pain, previous:[], corrected:false,
  }));
}

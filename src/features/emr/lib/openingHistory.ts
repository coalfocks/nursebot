import { supabase } from '../../../lib/supabase';
import type { MedicalOrder } from './types';

export type OpeningReport = { modality:string; title:string; report:string; minutes:number };
export type HistoryContent = { timing: Record<string,number>; reports: OpeningReport[] } | { stop:string };
export type History = { revision:number; stop?:string; reports?:OpeningReport[]; timing?:Record<string,number> };

export const inductionTitle = 'General - Oxytocin infusion for induction of labor';
export function inductionOrder(order: MedicalOrder, patient: string) {
  return order.patientId === patient && !order.deletedAt && !order.assignmentId && order.overrideScope !== 'assignment'
    && (order.roomId == null || [39,40,41].includes(order.roomId)) && order.category === 'General'
    && order.orderName === inductionTitle && order.status === 'Active' && order.priority === 'Routine'
    && order.instructions?.includes('IV oxytocin infusion per institution-approved labor induction protocol');
}

export function applyStop(rows: MedicalOrder[], patient: string, room: number, history: History) {
  if (room !== 41 || !history.stop) return rows;
  return rows.map(o => o.id === history.stop && inductionOrder(o,patient)
    ? { ...o, status:'Discontinued' as const, stageStop:true } : o);
}

export async function openingHistory(room:number, patient:string, assignment?:string,
  publish?:{revision:number; content:HistoryContent}, visible?:string[]): Promise<History> {
  const rpc = supabase.rpc as unknown as (name:string, params:Record<string,unknown>) =>
    PromiseLike<{data: History | null; error: {code?:string} | null}>;
  const {data,error} = await rpc.call(supabase,'emr_opening_history_for_case',{
    p_room:room, p_patient:patient, p_assignment:assignment ?? null,
    ...(visible && {p_visible:visible}),
    ...(publish && {p_revision:publish.revision, p_content:publish.content}),
  });
  if (error || !data || !Number.isInteger(data.revision)) throw new Error(
    error?.code === 'PT409' ? 'Chart changed. Reload to review.' : 'History unavailable. Reopen the chart to verify.');
  return data;
}

export async function publishHistory(room:number, patient:string, revision:number, content:HistoryContent) {
  const saved = await openingHistory(room,patient,undefined,{revision,content});
  const fresh = await openingHistory(room,patient);
  const equal = 'stop' in content ? fresh.stop === content.stop :
    fresh.reports?.length === content.reports.length &&
    content.reports.every((r,i)=>Object.entries(r).every(([k,v])=>fresh.reports?.[i]?.[k as keyof OpeningReport] === v)) &&
    Object.keys(fresh.timing ?? {}).length === Object.keys(content.timing).length &&
    Object.entries(content.timing).every(([k,v])=>fresh.timing?.[k]===v);
  if (saved.revision!==revision+1 || fresh.revision!==saved.revision || !equal)
    throw new Error('History could not be verified. Reopen the chart.');
  return fresh;
}

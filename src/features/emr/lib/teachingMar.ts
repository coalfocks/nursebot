import { supabase } from '../../../lib/supabase';

export interface TeachingMarEvent {
  medicationName: string | null;
  dose: string | null;
  unit: string | null;
  route: string | null;
  status: string | null;
  relativeOffsetHours: number | null;
}
export interface TeachingMarHistory {
  status: 'ready' | 'empty' | 'missing' | 'unavailable';
  source: 'published' | 'manual' | 'saved-unpublished' | null;
  events: TeachingMarEvent[];
}
export async function readTeachingMar(patientId: string, roomId: number): Promise<TeachingMarHistory> {
  const client = supabase as unknown as { rpc(name: string, args: Record<string, unknown>): Promise<{ data: unknown; error: unknown }> };
  const { data, error } = await client.rpc('get_school_teaching_mar', { p_patient_id: patientId, p_room_id: roomId });
  if (error) throw new Error('Teaching MAR could not be loaded.');
  const value = data as TeachingMarHistory | null;
  if (!value || !['ready', 'empty', 'missing', 'unavailable'].includes(value.status) || !Array.isArray(value.events)
      || ![null, 'published', 'manual', 'saved-unpublished'].includes(value.source)
      || value.events.some(event => !event || typeof event !== 'object' || typeof event.medicationName !== 'string')
      || (value.status === 'ready' && (value.events.length === 0 || value.source === null))
      || (value.status !== 'ready' && value.events.length !== 0)) {
    throw new Error('Teaching MAR was not confirmed.');
  }
  return value;
}

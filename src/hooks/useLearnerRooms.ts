import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

const active = ['assigned', 'in_progress', 'bedside'];

async function readRooms(owner: string, history: boolean, signal: AbortSignal) {
  // A card only needs the original room number, never the entire scenario or prompts.
  const page = (offset: number, now: string) => supabase.from('student_room_assignments')
    .select('id,status,completed_at,window_start,window_end,saved_number:scenario_baseline->>room_number,room:room_id(room_number)', { count: 'exact' })
    .eq('student_id', owner).eq('is_sandbox', false)
    .in('status', history ? [...active, 'completed'] : active)
    .or('effective_date.is.null,effective_date.lte.' + now)
    .order('created_at', { ascending: false }).order('id', { ascending: false })
    .range(offset, offset + 249).abortSignal(signal);
  const now = new Date().toISOString();
  const rows: NonNullable<Awaited<ReturnType<typeof page>>['data']> = [];
  const seen = new Set<string>();
  let total: number | undefined;
  do {
    const { data, count, error } = await page(rows.length, now);
    if (error || !data || count == null || signal.aborted) throw new Error('Room list unavailable');
    total ??= count;
    if (count !== total || rows.length + data.length > total || (!data.length && rows.length < total)) throw new Error('Room list changed');
    for (const row of data) {
      if (seen.has(row.id)) throw new Error('Duplicate assignment');
      seen.add(row.id);
      rows.push(row);
    }
  } while (rows.length < total);
  return rows;
}

type Rooms = Awaited<ReturnType<typeof readRooms>>;
type Snapshot = { key: string; rows: Rooms | null };

export function useLearnerRooms(owner: string | undefined, history: boolean) {
  const [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const key = JSON.stringify([owner, history, retry]);
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    const publish = (rows: Rooms | null) => {
      if (!controller.signal.aborted) setSnapshot({ key, rows });
    };
    void readRooms(owner, history, controller.signal).then(publish, () => publish(null));
    return () => controller.abort();
  }, [key, owner, history]);
  return { rows: snapshot?.key === key ? snapshot.rows : undefined, retry: () => setRetry(n => n + 1) };
}

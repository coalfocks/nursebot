import { useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '../../lib/supabase';

type Entry = { patient: string; rooms: number[]; label: string; dob: string; age: number; months?: number; expected?: number; kg?: number };
type Result = { patient: string; dob: string; kg: number | null };
type Preview = { entries: Entry[]; rows: Result[] };

async function check(entries: Entry[], apply: boolean): Promise<Result[]> {
  const { data, error } = await (supabase as unknown as SupabaseClient).rpc('enroll_teaching_charts',
    { p_charts: entries, p_apply: apply });
  if (error || !Array.isArray(data) || !entries.length || data.length !== entries.length) throw new Error('Invalid response');
  return entries.map(e => {
    const row = data.find(r => r.patient === e.patient);
    if (!row?.dob || (e.kg != null && row.kg !== e.kg)) throw new Error('Chart did not match');
    return row;
  });
}

export function CourseCharts({ refresh }: { refresh: () => Promise<void> }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  async function inspect(file?: File) {
    if (!file || lock.current) return;
    lock.current = true;
    setPreview(null);
    setPending(true);
    setStatus('Checking linked rooms and current measurements…');
    try {
      if (file.size > 100000) throw new Error();
      const entries: Entry[] = JSON.parse(await file.text());
      if (!Array.isArray(entries) || !entries.every(e => typeof e.label === 'string' && Array.isArray(e.rooms)
        && typeof e.patient === 'string' && Number.isInteger(e.age))) throw new Error();
      const rows = await check(entries, false);
      setPreview({ entries, rows });
      setStatus(entries.length + ' charts verified · ' + entries.filter(e => e.kg != null).length + ' weight corrections');
    } catch {
      setStatus('Preview unavailable. Check the reviewed file, chart links, and prior enrollment. No changes saved.');
    } finally { lock.current = false; setPending(false); }
  }
  async function apply() {
    if (!preview || lock.current) return;
    lock.current = true;
    setPending(true);
    setStatus('Applying reviewed changes…');
    setPreview(null);
    try {
      const result = await check(preview.entries, true);
      setStatus('Automatic birthdays enabled for ' + result.length + ' charts. Check the updated EMR.');
      await refresh();
    } catch {
      setStatus('Save could not be confirmed. Reopen the charts before trying again.');
    } finally { lock.current = false; setPending(false); }
  }
  return <details className="mb-5 rounded-lg border border-slate-200 bg-white p-4 text-sm">
    <summary className="cursor-pointer font-semibold text-slate-800">Automatic birthdays for teaching cases</summary>
    <p className="my-3 max-w-3xl text-slate-600">New cases keep the authored age at case start. Earlier attempts keep their previous chart details. Changes apply to the shared teaching charts across schools.</p>
    <label className="block font-medium">Preview reviewed chart file
      <input className="ml-3" type="file" accept=".json" disabled={pending}
        onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; void inspect(file); }} />
    </label>
    {status && <p role="status" className="mt-2 text-slate-700">{status}</p>}
    {preview && <>
      <div className="my-3 max-h-72 overflow-auto">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-slate-100"><tr>{['Rooms','Age','Prior DOB','New DOB today','Weight (kg)'].map(h => <th key={h} className="p-2">{h}</th>)}</tr></thead>
          <tbody>{preview.entries.map((e,i) => <tr key={e.patient} className="border-b">
            <td className="p-2">{e.label}</td><td>{e.months ? e.months + ' mo' : e.age + ' y'}</td>
            <td>{e.dob}</td><td>{preview.rows[i].dob}</td><td>{e.kg != null ? e.expected + ' → ' + e.kg : 'Unchanged'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <button type="button" className="rounded-md bg-teal-800 px-4 py-2 text-white" onClick={apply}>Apply to {preview.entries.length} shared charts</button>
      <button type="button" className="ml-4" onClick={() => { setPreview(null); setStatus(''); }}>Cancel preview</button>
    </>}
  </details>;
}

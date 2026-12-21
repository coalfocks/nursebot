import { useMemo, useState } from 'react';
import type { AuthorConfig } from './types';
import type { Segment, Telemetry } from './telemetry';
import { makeStrip } from './telemetry';
import { TelemetryStrip } from './TelemetryStrip';
import { sampleStage } from './engine';
import { formatElapsed } from './clock';

const control = 'mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1.5 text-sm';
export function TelemetryEditor({ plan, duration, change }: {
  plan: Telemetry; duration: number; change: (next: Telemetry) => void;
}) {
  const rows = plan.segments;
  function update(i: number, patch: Partial<Segment>) {
    change({ segments: rows.map((r,index) => i === index ? { ...r,...patch } : r) });
  }
  const next = Math.min(rows[rows.length - 1].atSec + 60, duration - 1);
  return <fieldset className="rounded-md border border-slate-200 p-4">
    <legend className="px-1 text-sm font-semibold">Cardiac telemetry · simulated lead II</legend>
    <p className="text-sm text-slate-600">Set the opening rhythm and rate to match the case. Learners see the tracing and rate only. Changes start at the case time you specify.</p>
    {rows.map((s,i) => <div key={i} className="mt-3 grid items-end gap-3 sm:grid-cols-[1fr_2fr_1fr_5rem]">
      <label className="text-xs">Start (seconds)<input type="number" min={0} max={duration-1} disabled={!i} className={control} value={Number.isFinite(s.atSec)?s.atSec:''} onChange={e=>update(i,{atSec:e.target.valueAsNumber})} /></label>
      <label className="text-xs">Rhythm<select className={control} value={s.rhythm} onChange={e=>update(i,{rhythm:e.target.value as Segment['rhythm']})}>
        <option value="sinus">Sinus</option><option value="irregular">Atrial fibrillation</option><option value="ectopy">Sinus with intermittent PVCs</option>
      </select></label>
      <label className="text-xs">Rate (bpm)<input type="number" min={35} max={180} className={control} value={Number.isFinite(s.bpm)?s.bpm:''} onChange={e=>update(i,{bpm:e.target.valueAsNumber})} /></label>
      {i>0 && <button type="button" className="text-sm text-rose-800 underline" onClick={()=>change({segments:rows.filter((_,index)=>i!==index)})}>Remove</button>}
    </div>)}
    <button type="button" disabled={rows.length>=24 || !(next > rows[rows.length-1].atSec)} className="mt-3 rounded border border-teal-700 px-3 py-1 text-sm text-teal-800 disabled:opacity-40" onClick={()=>change({segments:[...rows,{...rows[rows.length-1],atSec:next}]})}>Add rhythm change</button>
  </fieldset>;
}

export function TelemetryPreview({ config }: { config: AuthorConfig }) {
  const [second, setSecond] = useState(6);
  const end = Math.min(config.stageDurationSec, second);
  const data = useMemo(() => {
    const from = Math.max(0, end - 6);
    return { ...sampleStage(config, from, end), ecg: makeStrip(config, from, end) };
  }, [config, end]);
  return <div className="space-y-3">
    <TelemetryStrip data={data} />
    <label className="flex flex-wrap items-center gap-2 text-sm">Preview through {formatElapsed(end)}
      <input type="range" aria-label="Preview telemetry time" min={0} max={config.stageDurationSec} value={end} className="min-w-32 flex-1" onChange={e=>setSecond(e.target.valueAsNumber)} />
    </label>
    <div className="flex flex-wrap gap-2">{config.telemetry?.segments.map(s=><button type="button" key={s.atSec} onClick={()=>setSecond(s.atSec + 6)} className="rounded border bg-white px-2 py-1 text-sm">{formatElapsed(s.atSec)} · {s.bpm} bpm</button>)}</div>
  </div>;
}

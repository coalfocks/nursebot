import { useEffect, useRef, useState } from 'react';
import { stagePlan, type Check, type Plan, type StageFeed } from '../lib/stageVitals';

const fields = [
  ['minute','Case minute',1,1440], ['hr','HR',20,250], ['sys','SBP',40,300], ['dia','DBP',20,200],
  ['rr','RR',2,80], ['temp','Temp (°F)',80,115], ['sat','SpO₂ (%)',50,100], ['pain','Pain',0,10], ['flow','O₂ L/min',0,80],
] as const;
const button = 'rounded border bg-white px-3 py-1 text-sm text-teal-900 disabled:opacity-50';
const input = 'block w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm';

export function EarlierChecks({ feed }: { feed?: StageFeed }) {
  if (!feed?.data) return null;
  const earlier = feed.data.readings.filter(r => r.stage !== feed.data?.stage);
  return earlier.length ? <details className="rounded border border-slate-200 p-2 text-sm" open>
    <summary className="cursor-pointer font-medium">Prior observations ({earlier.length})</summary>
    <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
      <thead><tr>{['Stage','Elapsed','BP','HR','RR','Temp °F','SpO₂','O₂ support','Pain'].map(t=><th key={t} className="pr-3">{t}</th>)}</tr></thead>
      <tbody>{earlier.map(r=><tr key={r.stage+r.minute} className="border-t">
        <td>{r.stage}</td><td>{r.minute ? '+' + r.minute + ' min' : 'Opening'}</td>
        <td>{r.sys ?? '—'}/{r.dia ?? '—'}</td><td>{r.hr ?? '—'}</td><td>{r.rr ?? '—'}</td>
        <td>{r.temp ?? '—'}</td><td>{r.sat == null ? '—' : r.sat + '%'}</td><td>{[r.device,r.flow != null ? r.flow+' L/min' : ''].filter(Boolean).join(' · ') || '—'}</td><td>{r.pain ?? '—'}</td>
      </tr>)}</tbody>
    </table></div>
  </details> : null;
}

export function StageVitalSchedule({ room, name, patient }: { room:number; name:string; patient:string }) {
  const [open,setOpen] = useState(false);
  const [mounted,setMounted] = useState(false);
  return <div className="rounded border border-teal-200 bg-teal-50 p-3">
    <button type="button" className="text-sm font-semibold text-teal-950" aria-expanded={open}
      onClick={()=>{setMounted(true); setOpen(!open);}}>{open ? '−' : '+'} Schedule automatic checks · {name}</button>
    {mounted && <div hidden={!open}><PlanEditor room={room} patient={patient} /></div>}
  </div>;
}

function PlanEditor({ room, patient }: { room:number; patient:string }) {
  const [plan,setPlan] = useState<Plan>();
  const [draft,setDraft] = useState<Partial<Check>[]>([]);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const lock = useRef(false);
  const [retry,setRetry] = useState(0);
  useEffect(()=>{
    let current = true;
    stagePlan(room,patient).then(p=>{ if(current){ setPlan(p); setDraft(p.readings); } })
      .catch(()=>{ if(current) setMessage('Schedule unavailable.'); });
    return ()=>{ current=false; };
  },[room,patient,retry]);
  if (!plan) return <p role="status">{message || 'Loading schedule…'}
    {message && <button type="button" className={button} onClick={()=>{ setMessage(''); setRetry(v=>v+1); }}>Retry</button>}
  </p>;
  const change = (rows: Partial<Check>[]) => { setDraft(rows); setMessage(''); };
  const save = async () => {
    if (lock.current) return;
    const sorted = [...draft].sort((a,b)=>Number(a.minute)-Number(b.minute));
    if (sorted.some((r,i)=>!Number.isInteger(r.minute) || (i && sorted[i-1].minute === r.minute) ||
        Number(r.dia)>=Number(r.sys) || fields.some(([key,,min,max])=>{
          const n = r[key];
          return n == null ? key!=='pain' && key!=='flow' : !Number.isFinite(n) || n<min || n>max;
        }))) {
      setMessage('Check the required values, blood pressures and unique whole minutes.'); return;
    }
    lock.current = true; setBusy(true);
    try {
      const saved = await stagePlan(room,patient,{revision:plan.revision,readings:sorted as Check[]});
      const fresh = await stagePlan(room,patient);
      if (fresh.revision !== saved.revision || fresh.revision !== plan.revision + 1 ||
          fresh.readings.length !== sorted.length || fresh.readings.some((r,i)=>
            [...fields.map(([k])=>k),'device' as const].some(k=>r[k] !== sorted[i][k]))) {
        throw new Error('Schedule changed. Refresh the chart to verify.');
      }
      setPlan(fresh); setDraft(fresh.readings); setMessage('Verified for future attempts.');
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Reopen to check the schedule.'); }
    finally { lock.current=false; setBusy(false); }
  };
  return <fieldset disabled={busy} className="mt-2 min-w-0 space-y-3 text-sm">
    <p>Use Add observation for opening history. Enter minutes from the start of this stage for new checks. Readings appear automatically. Assign A, B and C together to carry opening vitals and reached checks into the next stage. Pain, device and flow are optional.</p>
    {draft.map((row,i)=><div className="grid grid-cols-3 items-end gap-2 rounded bg-white p-2 md:grid-cols-6" key={i}>
      {fields.map(([key,label,min,max])=><label key={key} className="text-xs">{label}
        <input type="number" min={min} max={max} step={key==='minute' ? 1 : 'any'} className={input} value={row[key] ?? ''}
          onChange={e=>change(draft.map((v,j)=>j===i ? {...v,[key]:e.target.value==='' ? undefined : e.target.valueAsNumber} : v))} />
      </label>)}
      <label className="col-span-2 text-xs">Device<input className={input} maxLength={48} value={row.device ?? ''}
        onChange={e=>change(draft.map((v,j)=>j===i ? {...v,device:e.target.value || undefined} : v))} /></label>
      <button type="button" className="text-rose-800 underline" onClick={()=>change(draft.filter((_,j)=>j!==i))}>Remove</button>
    </div>)}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={button} disabled={draft.length>=48} onClick={()=>change([...draft,{}])}>Add timed check</button>
      <button type="button" className={button} onClick={()=>change(plan.readings)}>Discard edits</button>
      <button type="button" className="rounded bg-teal-800 px-3 py-1 text-white disabled:opacity-50" disabled={JSON.stringify(draft)===JSON.stringify(plan.readings)} onClick={()=>void save()}>
        {busy ? 'Saving…' : 'Save for future attempts'}
      </button>
      <span role="status">{message}</span>
    </div>
  </fieldset>;
}

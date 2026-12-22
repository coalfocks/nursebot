import { StudySnapshot } from './StudySnapshot';
import { snapshotForReport } from '../lib/studySnapshot';
import { useState } from 'react';
import { publishHistory, type History, type OpeningReport } from '../lib/openingHistory';
import type { ImagingStudy } from '../lib/types';
import { imagingDisplayTime } from '../lib/imagingDisplayTime';
import { Button } from './ui/Button';

const field = 'block mt-1 w-full border border-slate-300 bg-white rounded px-2 py-1 text-sm';
export function PriorReports({rows,room}:{rows:OpeningReport[];room?:number|null}) {
  return <>{rows.map((r,i)=>{
    const frame=snapshotForReport(room,r.report);
    return <section key={i} className="rounded-lg border border-slate-200 bg-white">
    <header className="flex flex-wrap justify-between items-center gap-2 border-b bg-slate-50 p-4">
      <div><h3 className="font-semibold">{r.title}</h3><span className="text-sm text-slate-600">{r.modality}</span></div>
      <span className="text-sm font-medium text-teal-800">{imagingDisplayTime(false,true,r.minutes)}</span>
    </header>
    <div className="p-4"><h4 className="text-sm text-slate-600 font-semibold">Radiology Read</h4>
      <p className="mt-2 text-sm whitespace-pre-wrap break-words">{r.report}</p>
      {frame && <div className="mt-3"><StudySnapshot key={frame.url} frame={frame}/></div>}</div>
  </section>;})}</>;
}

export function EditHistory({room,patient,history,studies,onSaved}:{
  room:number; patient:string; history:History; studies:ImagingStudy[]; onSaved:(v:History)=>void;
}) {
  const [draft,setDraft] = useState<OpeningReport[]>(history.reports ?? []);
  const [timing,setTiming] = useState(history.timing ?? {});
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const earlier = studies.filter(s=>s.status?.toLowerCase()==='completed' && !s.assignmentId && s.overrideScope!=='assignment' && s.report?.trim());
  const change = (i:number,patch:Partial<OpeningReport>) => {
    setMessage('');
    setDraft(draft.map((r,j)=>i===j?{...r,...patch}:r));
  };
  const save = async () => {
    if (busy) return;
    const valid = (n:number)=>Number.isInteger(n) && n>0 && n<=44640;
    if (draft.some(r=>r.title.trim().length<2 || r.report.trim().length<5 || !valid(r.minutes)) ||
      Object.values(timing).some(m=>!valid(m))) {
      setMessage('Enter a study title, report and whole minutes before case start.');return;
    }
    setBusy(true);
    try {
      const fresh = await publishHistory(room,patient,history.revision,{timing,reports:draft});
      onSaved(fresh);
      setMessage('Saved and verified for future attempts.');
    } catch { setMessage('Save unconfirmed. Reopen this chart and check the history before retrying.'); }
    finally { setBusy(false); }
  };
  return <details className="rounded border border-teal-200 bg-teal-50 p-3 text-sm">
    <summary className="cursor-pointer font-medium text-teal-900">Edit imaging history</summary>
    <fieldset disabled={busy} className="mt-2 space-y-3">
      <p>Enter simulated minutes before case start. Learners see elapsed time. Only new attempts use these changes.</p>
      {earlier.map((s,i)=><label key={s.id} className="flex flex-wrap gap-3 items-center justify-between">
        {s.orderName||s.studyType} · {s.report?.trim().slice(0,65)}
        <input type="number" className="border rounded w-24 py-1 px-2" aria-label={'Study '+(i+1)+' minutes ago'}
          value={timing[s.id]??''} min={1} max={44640} onChange={e=>{
            const next={...timing};
            if(!e.target.value) delete next[s.id]; else next[s.id]=e.target.valueAsNumber;
            setTiming(next);setMessage('');
          }}/></label>)}
      {draft.map((r,i)=><div key={i} className="rounded bg-white p-3 space-y-2">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
          <label>Modality<select className={field} value={r.modality} onChange={e=>change(i,{modality:e.target.value})}>
            {['X-ray','CT','MRI','Ultrasound','EKG'].map(m=><option key={m}>{m}</option>)}</select></label>
          <label>Study title<input className={field} value={r.title} maxLength={120} onChange={e=>change(i,{title:e.target.value})}/></label>
          <label>Minutes ago<input type="number" className={field} min={1} max={44640} value={r.minutes||''} onChange={e=>change(i,{minutes:e.target.valueAsNumber||0})}/></label>
        </div>
        <label>Completed report<textarea className={field} rows={4} maxLength={3000} value={r.report} onChange={e=>change(i,{report:e.target.value})}/></label>
        <button type="button" className="text-red-800 underline" onClick={()=>{setDraft(draft.filter((_,j)=>j!==i));setMessage('');}}>Remove from draft</button>
      </div>)}
      <div className="flex gap-2 flex-wrap items-center">
        <Button type="button" variant="outline" size="sm" disabled={draft.length>=8} onClick={()=>{setDraft([...draft,{title:'',modality:'X-ray',minutes:0,report:''}]);setMessage('');}}>Add prior report</Button>
        <Button type="button" size="sm" disabled={JSON.stringify(draft)===JSON.stringify(history.reports??[]) && JSON.stringify(timing)===JSON.stringify(history.timing??{})} onClick={()=>void save()}>Save imaging history</Button>
        <span role="status">{message}</span>
      </div>
    </fieldset>
  </details>;
}

export function PostpartumStop({patient,order,reload}:{patient:string;order:string;reload:()=>void}) {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  async function save(){
    if(busy)return;
    setBusy(true);
    try {
      await publishHistory(41,patient,0,{stop:order});
      reload();
    } catch {setError(true);}
  }
  return <div className="rounded bg-teal-50 p-3 text-sm">
    <p>L&amp;D 05 C · The induction infusion was stopped before the postpartum assessment. Preserve the original order in A and B.</p>
    <Button type="button" size="sm" disabled={busy} onClick={()=>void save()}>Mark induction stopped for future 05 C attempts</Button>
    {error && <p role="alert">Reopen the chart to verify the order status.</p>}
  </div>;
}

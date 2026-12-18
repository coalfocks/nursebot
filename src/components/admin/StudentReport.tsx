import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Printer, X } from 'lucide-react';
import { readReports, type ReportSelection, type reportFor } from '../../lib/studentReport';
import './student-report.css';

type Report = ReturnType<typeof reportFor>;
const dateLabel = (date: string | null) => date && Number.isFinite(Date.parse(date))
  ? new Date(date).toLocaleDateString('en-US',{month:'short', day:'numeric',year:'numeric'}) : '—';
const value = (n: number | null) => n == null ? '—' : n.toFixed(2) + ' / 5';

function Highlights({title,items}:{title:string;items:Report['strengths']}) {
  return <section><h3>{title}</h3>
    {items.length ? <ul>{items.map(({text,room,count})=><li key={text}><span>{text}</span>
      <small>{count>1 ? count+' attempts' : room}</small></li>)}</ul> : <p>No saved comments yet.</p>}
  </section>;
}

function Sheet({ report:r, date }:{ report:Report; date:string }) {
  return <article className="student-summary">
    <header><span>Nurse Althea &nbsp; / &nbsp; Simulation report</span><span>{date}</span></header>
    <h2>{r.name}</h2>
    <dl>
      <div><dt>Attempts completed</dt><dd>{r.completed} of {r.cases.length}</dd></div>
      <div><dt>Communication</dt><dd>{value(r.communication.mean)}</dd><small>{r.communication.n} scored</small></div>
      <div><dt>Clinical reasoning</dt><dd>{value(r.reasoning.mean)}</dd><small>{r.reasoning.n} scored</small></div>
    </dl>
    <h3>Overall feedback</h3>
    <p>Highlights from saved reviews, with recurring observations first.</p>
    <div className="summary-notes">
      <Highlights title="Strengths" items={r.strengths} />
      <Highlights title="Next steps" items={r.improvements} />
    </div>
    <h3>Classroom cases at the current school</h3>
    <p>Each attempt appears separately. A dash marks missing data. Only scores with completed feedback count toward averages.</p>
    {r.cases.length ? <table>
      <thead><tr className="summary-repeat"><th colSpan={5}>{r.name} · Scores out of 5</th></tr><tr><th>Case</th><th>Completed</th><th>Status</th><th>Communication</th><th>Clinical reasoning</th></tr></thead>
      <tbody>{r.cases.map(c=><tr key={c.id}><th scope="row">{c.room}</th><td>{c.done ? dateLabel(c.date) : '—'}</td>
        <td>{c.label}</td><td>{c.communication ?? '—'}</td><td>{c.reasoning ?? '—'}</td></tr>)}</tbody>
    </table> : <p>No classroom cases assigned at this school.</p>}
    <footer>Confidential student record &nbsp; · &nbsp; {r.name}</footer>
  </article>;
}

export function StudentReport({selection,close}:{selection:ReportSelection[];close:()=>void}) {
  const [reports,setReports]=useState<Report[] | null>(null);
  const [error,setError]=useState(false);
  const dialog=useRef<HTMLDialogElement>(null);
  const [date]=useState(()=>dateLabel(new Date().toISOString()));
  useEffect(()=>{
    const node=dialog.current!;
    node.showModal?.();
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{controller.abort();setError(true)},60000);
    readReports(selection,controller.signal).then(result=>{
      if(!controller.signal.aborted)setReports(result);
    }).catch(()=>{if(!controller.signal.aborted)setError(true)}).finally(()=>window.clearTimeout(timer));
    return ()=>{controller.abort();window.clearTimeout(timer);node.close?.()};
  },[selection]);
  return createPortal(<dialog ref={dialog} className="summary-dialog" aria-label="Student summaries" onCancel={close}>
    <nav><strong>Student summaries · {selection.length}</strong>
      {reports && <button type="button" onClick={()=>window.print()}><Printer size={16}/>Print or save PDF</button>}
      <button type="button" aria-label="Close summaries" onClick={close}><X size={18}/></button>
    </nav>
    {error ? <p role="alert">Could not verify all cases. Close this preview and reload the roster before printing.</p>
      : reports ? reports.map(r=><Sheet key={r.id} report={r} date={date}/>)
      : <p role="status">Checking case records…</p>}
  </dialog>,document.body);
}

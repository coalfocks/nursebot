import { useEffect, useState } from 'react';
import { FileText, ExternalLink } from 'lucide-react';
import './StudyChoice.css';

export const edition = 'cu-2026-03-25';
export type Choice = { version:string; revision:number; reviewed:boolean; enabled:boolean };
type Props = {
  account:string;
  read:()=>Promise<Choice>;
  save:(enabled:boolean,signature:string|null,revision:number)=>Promise<Choice>;
  documentUrl:string;
  onSaved?:(value:Choice)=>void;
};
export function StudyChoice(props:Props) {
  return <ChoicePanel key={props.account} {...props}/>;
}
function ChoicePanel({read,save,documentUrl,onSaved}:Props) {
  const [choice,setChoice]=useState<Choice>();
  const [editing,edit]=useState(false);
  const [typed,type]=useState('');
  const [confirm,check]=useState(false);
  const [error,setError]=useState(false);
  const [busy,setBusy]=useState(false);
  const [retry,reload]=useState(0);
  const [notice,say]=useState('');
  useEffect(()=>{
    let live=true;
    setChoice(undefined);
    setError(false);
    read().then(value=>{
      if (!live) return;
      if (value.version!==edition) setError(true);
      else setChoice(value);
    }).catch(()=>{if(live)setError(true);});
    return ()=>{ live=false; };
  },[read,retry]);
  function cancel(){type('');check(false);edit(false);}
  async function commit(enable:boolean){
    if (!choice || busy || error || (enable && (!documentUrl || !typed.trim() || !confirm))) return;
    setBusy(true);
    say('');
    try {
      const saved=await save(enable,enable?typed.trim():null,choice.revision);
      if (saved.enabled!==enable || !saved.reviewed || saved.version!==edition ||
          saved.revision!==choice.revision+1) throw Error();
      setChoice(saved);
      say(enable?'Feedback is on.':'Feedback is off.');
      onSaved?.(saved);
    } catch {setError(true);setChoice(undefined);}
    finally {cancel();setBusy(false);}
  }
  return <section className="cu-choice" aria-label="Feedback and research">
    <div className="cu-title"><h2>Feedback and research</h2>
      <strong>{choice ? choice.enabled?'On':'Off' : error?'Unconfirmed':'Checking…'}</strong>
    </div>
    <p>You can complete every assigned case and take optional surveys either way. Your choice does not affect your grade.</p>
    <div className="cu-options">
      <p><b>Off</b> Your school can see that you completed a case. You won’t receive automated feedback. Your case work won’t be retained for review or research.</p>
      <p><b>On</b> You get automated feedback. The study team can use your de-identified nurse messages, mock orders, progress notes and timestamps for research.</p>
    </div>
    <div className="cu-actions">
      {documentUrl && <a href={documentUrl} target="_blank" rel="noopener noreferrer"><FileText aria-hidden size={17}/>Creighton study information (PDF)<ExternalLink aria-hidden size={14}/></a>}
      {choice && !editing && <button type="button" className="cu-primary" disabled={busy || (!choice.enabled && !documentUrl)}
        onClick={()=>{say(''); if(choice.enabled)void commit(false);else edit(true);}}>
        {choice.enabled?'Turn off feedback':'Review and turn on'}
      </button>}
    </div>
    {error && <div role="alert">We couldn’t confirm your saved choice. Check again before continuing.
      <button type="button" onClick={()=>reload(v=>v+1)}>Check again</button></div>}
    {editing && <form onSubmit={e=>{e.preventDefault();void commit(true);}}>
      <label className="cu-check"><input type="checkbox" checked={confirm} disabled={busy} onChange={e=>check(e.target.checked)}/>
        <span>I have read the Creighton information sheet and agree to optional automated feedback and the research use described in it.</span>
      </label>
      <label>Type your full name<input type="text" autoComplete="off" value={typed} maxLength={160}
        onChange={e=>type(e.target.value)} disabled={busy}/></label>
      <p>Your typed name is your signature. It stays separate from case materials.</p>
      <div className="cu-actions"><button type="button" onClick={cancel} disabled={busy}>Cancel</button>
        <button type="submit" className="cu-primary" disabled={busy||!confirm||!typed.trim()}>Sign and turn on</button></div>
    </form>}
    {choice && !choice.reviewed && <button type="button" disabled={busy} onClick={()=>void commit(false)}>Continue without feedback</button>}
    <div role="status">{busy?'Saving…':notice}</div>
    <small>Turning on applies to new cases only. You can turn it off at any time in Profile Settings. Data already combined into anonymous study results may not be removable.</small>
  </section>;
}

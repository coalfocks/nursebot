import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { StudyChoice, edition, type Choice } from './StudyChoice';

const rpc = supabase.rpc.bind(supabase) as unknown as (
  name:'my_study_choice'
)=>PromiseLike<{data:Choice|null;error:unknown}>;
async function getChoice(){
  const {data,error}=await rpc('my_study_choice');
  if(error||!data||data.version!==edition||!Number.isInteger(data.revision)||
     typeof data.reviewed!=='boolean'||typeof data.enabled!=='boolean')throw Error('Choice unavailable');
  return data;
}
async function studyRequest(account:string,params:Record<string,unknown>){
  const {data,error}=await supabase.functions.invoke('study-choice',{body:{account,version:edition,...params}});
  if(error||!data)throw Error('Study settings unavailable');
  return data;
}
export function StudySettings({account,firstVisit=false}:{account:string;firstVisit?:boolean}){
  const [closed,hide]=useState(false);
  const [read]=useState(()=>async()=>{
    const value=await getChoice();
    if(firstVisit&&value.reviewed)hide(true);
    return value;
  });
  const [documentUrl,setUrl]=useState('');
  const [fileError,setFileError]=useState(false);
  const [reload,retry]=useState(0);
  useEffect(()=>{
    if(closed)return;
    let current=true;
    let url='';
    setFileError(false);
    studyRequest(account,{action:'document'}).then(data=>{
      if(!current)return;
      if(!(data instanceof Blob)||!data.size)throw Error();
      url=URL.createObjectURL(new Blob([data],{type:'application/pdf'}));
      setUrl(url);
    }).catch(()=>{ if(current)setFileError(true); });
    return ()=>{current=false;if(url)URL.revokeObjectURL(url);};
  },[account,closed,reload]);
  if(closed)return null;
  const saveChoice=(enabled:boolean,signature:string|null,revision:number)=>studyRequest(account,
    {action:'choose',enabled,signature,attested:enabled,revision}) as Promise<Choice>;
  const form=<>{fileError && <div role="alert">The information sheet is unavailable. <button type="button" onClick={()=>retry(x=>x+1)}>Retry PDF</button></div>}<StudyChoice account={account} read={read} save={saveChoice} documentUrl={documentUrl}
    onSaved={()=>{if(firstVisit)hide(true);}}/></>;
  if(!firstVisit)return form;
  return <div className="fixed inset-0 z-[100] overflow-auto bg-slate-950/50 p-4">
    <div role="dialog" aria-label="Study information" aria-modal="true"
      className="mx-auto my-6 max-w-xl rounded-xl bg-white p-6 shadow-xl">
      <h1 className="text-lg font-semibold">Creighton research information</h1>
      {form}
      <button type="button" className="text-sm underline" onClick={()=>hide(true)}>Return to my course without signing</button>
    </div>
  </div>;
}

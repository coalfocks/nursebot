import { useId, useRef, useState } from 'react';
import { Expand, X } from 'lucide-react';

export function StudySnapshot({frame}:{frame:{url:string;caption:string}}) {
  const dialog=useRef<HTMLDialogElement>(null);
  const label=useId();
  const [failed,setFailed]=useState(false);
  if(failed) return <p role="status">Image could not load. The report is available.</p>;
  return <>
    <button type="button" onClick={()=>dialog.current?.showModal()} aria-label={'Enlarge '+frame.caption}
      className="group flex items-center text-left rounded-md overflow-hidden border border-slate-300 hover:border-teal-700 focus-visible:ring-2 focus-visible:ring-teal-600 bg-white">
      <img src={frame.url} alt="" loading="lazy" onError={()=>setFailed(true)} className="w-28 h-24 bg-black object-contain"/>
      <span className="px-3 text-sm text-slate-800">{frame.caption}
        <span className="block text-xs text-slate-500 mt-1">Synthetic snapshot</span>
      </span>
      <Expand size={16} className="mr-3 text-teal-800 shrink-0" aria-hidden/>
    </button>
    <dialog ref={dialog} aria-labelledby={label}
      className="m-auto max-w-[96vw] w-fit p-0 bg-black rounded-lg overflow-hidden text-white backdrop:bg-black/75">
      <figure><img src={frame.url} alt={frame.caption} loading="lazy" className="block max-w-[95vw] max-h-[76dvh] object-contain mx-auto"/>
        <figcaption id={label} className="flex items-center justify-between gap-3 bg-slate-900 px-4 py-2 text-sm">
          <span>{frame.caption}<span className="block text-xs text-slate-300">Synthetic snapshot</span></span>
          <button type="button" onClick={()=>dialog.current?.close()} aria-label="Close snapshot"
            className="p-2 rounded hover:bg-slate-700 focus-visible:ring-2"><X size={20}/></button>
        </figcaption>
      </figure>
    </dialog>
  </>;
}

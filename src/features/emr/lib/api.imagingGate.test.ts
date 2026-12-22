import { beforeEach, expect, it, vi } from 'vitest';
const { from } = vi.hoisted(() => ({from:vi.fn()}));
vi.mock('../../../lib/supabase', () => ({supabase:{from}}));
import { emrApi } from './api';
let instructions = '';
let failedTable = ''; 
beforeEach(() => {
  failedTable = "";
  from.mockImplementation((table:string) => {
    const data = table === 'rooms' ? {continues_from:null} : table === 'medical_orders' ? [{order_name:'X-ray',instructions,assignment_id:'a',room_id:59,override_scope:'assignment'}] : [{id:'film',patient_id:'p',order_name:'Portable AP chest — line position',study_type:'X-ray',status:'Completed',report:'Saved source',assignment_id:null,room_id:null,override_scope:'baseline'}];
    const chain:Record<string,unknown>={};
    for (const m of ['select','eq','is','order']) chain[m]=()=>chain;
    chain.maybeSingle=()=>Promise.resolve({data,error:table === failedTable ? {message:"unavailable"} : null});
    chain.then=(resolve:(v:unknown)=>unknown)=>Promise.resolve({data,error:table === failedTable ? {message:"unavailable"} : null}).then(resolve);
    return chain;
  });
});
it('reopening reveals exactly the saved chest study after a scoped chest request',async()=>{
  instructions='Portable AP chest radiograph after central line placement';
  expect((await emrApi.listImagingStudies('p','a',59)).map(s=>s.id)).toEqual(['film']);
});
it('an unrelated X-ray does not unlock the saved chest study',async()=>{
  instructions='Left wrist pain';
  expect(await emrApi.listImagingStudies('p','a',59)).toEqual([]);
});

it.each(['imaging_studies','medical_orders'])('strict reuse read refuses an unavailable %s query', async table => {
  failedTable=table;
  await expect(emrApi.listImagingStudies('p','a',59,true)).rejects.toThrow(/unavailable/);
});

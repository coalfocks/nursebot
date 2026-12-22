import { expect, it, vi } from 'vitest';
import { applyStop, inductionTitle, publishHistory } from './openingHistory';
import type { MedicalOrder } from './types';

const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../../../lib/supabase',()=>({supabase:{rpc}}));
it('only projects the exact approved postpartum order without mutating the original',()=>{
  const order = {id:'base',patientId:'patient',category:'General',status:'Active',priority:'Routine',
    orderName:inductionTitle, instructions:'IV oxytocin infusion per institution-approved labor induction protocol'} as MedicalOrder;
  const history={revision:1,stop:'base'};
  const rows=[order,{...order,id:'other'}];
  for(const room of [39,40]) expect(applyStop(rows,'patient',room,history)).toBe(rows);
  expect(applyStop(rows,'patient',41,history).map(o=>o.status)).toEqual(['Discontinued','Active']);
  for(const extra of [{assignmentId:'learner'}, {patientId:'elsewhere'}, {priority:'STAT'}, {orderName:'Postpartum oxytocin'}, {roomId:50}]) {
    const changed={...order,...extra} as MedicalOrder;
    expect(applyStop([changed],'patient',41,history)[0]).toBe(changed);
  }
  expect(order.status).toBe('Active');
});
it('requires matching history after publishing',async()=>{
  rpc.mockResolvedValueOnce({data:{revision:2,stop:'id'}}).mockResolvedValueOnce({data:{revision:2,stop:'different'}});
  await expect(publishHistory(41,'patient',1,{stop:'id'})).rejects.toThrow(/verified/);
});

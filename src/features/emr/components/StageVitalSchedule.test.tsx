import { afterEach, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { EarlierChecks, StageVitalSchedule } from './StageVitalSchedule';
import { reachedRows, useStageFeed } from '../lib/stageVitals';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase:{ rpc } }));
const r = { minute:3, hr:82, sys:112, dia:68, rr:18, temp:98.6, sat:97 };
const data = { stage:'B', ended:false, readings:[{ ...r, stage:'A' },{ ...r, stage:'B', hr:84 }] };
afterEach(()=>{ vi.useRealTimers(); rpc.mockReset(); });

it('separates inherited readings from the current stage and uses elapsed minutes', () => {
  const feed = { key:'chart',data };
  render(<EarlierChecks feed={feed}/>);
  expect(screen.getByText('82')).toBeTruthy();
  expect(screen.queryByText('84')).toBeNull();
  const rows = reachedRows(feed,{ id:'t',patientId:'p',timestamp:'2025-01-01T00:00:00Z' },'b');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ timestamp:'2025-01-01T00:03:00.000Z', heartRate:84, assignmentId:'b' });
  expect(reachedRows(feed,undefined,'b')).toEqual([]);
});

it('refreshes automatically, stops after completion and isolates a switch', async () => {
  vi.useFakeTimers();
  rpc.mockResolvedValueOnce({ data:{...data,readings:[]} }).mockResolvedValueOnce({ data:{ ...data,ended:true } });
  const { result,rerender } = renderHook((key:string)=>useStageFeed(key,'L&D 05 B',40,'p',key),{initialProps:'b'});
  await act(()=>vi.advanceTimersByTimeAsync(0));
  expect(result.current?.data?.readings).toEqual([]);
  await act(()=>vi.advanceTimersByTimeAsync(30000));
  expect(result.current?.data?.readings).toEqual(data.readings);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc).toHaveBeenCalledWith('ld05_reached_vitals',{p_room:40,p_patient:'p',p_assignment:'b'});
  rpc.mockImplementation(()=>new Promise(()=>{}));
  rerender('new');
  expect(result.current).toBeUndefined();
});

it('requires complete rows and verifies a fresh read of the exact revision', async () => {
  const saved={ data:{ revision:2,readings:[r] } };
  rpc.mockResolvedValueOnce({ data:{ revision:1,readings:[] } }).mockResolvedValueOnce(saved).mockResolvedValueOnce(saved);
  render(<StageVitalSchedule room={39} name="L&D 05 A" patient="p"/>);
  fireEvent.click(screen.getByText(/Schedule automatic/));
  fireEvent.click(await screen.findByText('Add timed check'));
  fireEvent.click(screen.getByText('Save for future attempts'));
  expect(rpc).toHaveBeenCalledTimes(1);
  for(const [name,value] of Object.entries({ 'Case minute':3,HR:82,SBP:112,DBP:68,RR:18,'Temp (°F)':98.6,'SpO₂ (%)':97 })){
    fireEvent.change(screen.getByLabelText(name),{target:{value:String(value)}});
  }
  fireEvent.click(screen.getByText('Save for future attempts'));
  expect(await screen.findByText('Verified for future attempts.')).toBeTruthy();
  expect(rpc).toHaveBeenNthCalledWith(2,'ld05_vital_plan',{p_room:39,p_patient:'p',p_revision:1,p_readings:[r]});
  expect(rpc).toHaveBeenCalledTimes(3);
});

it('keeps the unsaved minute when the author collapses and reopens the editor', async () => {
  rpc.mockResolvedValue({data:{revision:0,readings:[]}});
  render(<StageVitalSchedule room={39} name="L&D 05 A" patient="p"/>);
  const toggle=screen.getByText(/Schedule automatic/);
  fireEvent.click(toggle);
  fireEvent.click(await screen.findByText('Add timed check'));
  fireEvent.change(screen.getByLabelText('Case minute'),{target:{value:'8'}});
  fireEvent.click(toggle);
  fireEvent.click(toggle);
  expect(screen.getByLabelText('Case minute')).toHaveValue(8);
  expect(rpc).toHaveBeenCalledTimes(1);
});

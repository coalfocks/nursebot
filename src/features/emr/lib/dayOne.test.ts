import { expect,it } from 'vitest';
import { dayOneView } from './dayOne';
import type { FlowsheetObservation } from './vitalFlowsheet';

it('shortens only the recognized day-one import and leaves its original rows intact',()=>{
  const minutes=[64000,360,300,255,240,210,180,150,144,120,90,30,0];
  const rows:FlowsheetObservation[]=minutes.map((m,i)=>({
    id:String(i),patientId:'p',timestamp:new Date(100000000000-m*60000).toISOString(),previous:[],corrected:false,
    heartRate:m?108:138,bloodPressureSystolic:m?94:95,bloodPressureDiastolic:m?58:60,respiratoryRate:24,
    pain:[5,0,1,2,1,5,4,3,1,2,2,1,1][i],temperature:m?98.6:102,oxygenSaturation:m?99:98,
  }));
  // One imported reading is labelled 2h 24m with the final 34.703s suppressed.
  rows[8].timestamp=new Date(100000000000-8640000-34703).toISOString();
  expect(dayOneView(rows,57).map(r=>r.id)).toEqual(['0','4','11','12']);
  expect(rows).toHaveLength(13);
  const original = rows[8].timestamp;
  rows[8].timestamp = new Date(Date.parse(original)+5000).toISOString();
  expect(dayOneView(rows,57)).toBe(rows);
  rows[8].timestamp=original;
  expect(dayOneView([...rows, rows[5]],57)).toHaveLength(14);
  expect(dayOneView(rows,58)).toBe(rows);
  rows[5].assignmentId='another';
  expect(dayOneView(rows,57)).toBe(rows);
  rows[5].assignmentId=null;
  rows[5].pain=4;
  expect(dayOneView(rows,57)).toBe(rows);
});

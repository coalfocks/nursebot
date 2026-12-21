import { expect, it } from 'vitest';
import { routineHistory, trendSeries, oxygenAtCollection, collectionLabel, collectionTimeline, nextOpenOffset, priorCollectionTime, stageMonitoring, vitalSchedule } from './vitalSchedule';
import type { MedicalOrder } from './types';

const patient = { id: 'p', roomId: 1 };
const order = (instructions: string, override: Partial<MedicalOrder> = {}): MedicalOrder => ({
  id: '1', roomId: 1, patientId: 'p', orderTime: '', orderedBy: '', orderName: 'Assessment',
  category: 'Nursing', priority: 'Routine', status: 'Active', instructions, ...override,
});

it.each([1, 2, 4, 8, 12, 24])('recognizes a q%ih check separately from reassessments', hours => {
  expect(vitalSchedule([order('Check vital signs q' + hours + 'h and as needed')], patient))
    .toEqual({ label: 'q' + hours + 'h', hours, extra:true });
});

it('uses the current active order for this chart only', () => {
  const old = 'Check VS q2h';
  expect(vitalSchedule([
    order(old, {roomId:2}), order(old, {patientId:'other'}), order(old, {deletedAt:'deleted'}),
    order(old, {status:'Discontinued'}), order(old, {category:'Medication'}),
    order('Strict intake/output and vital signs every4hours; wound care. Use separate access during transfusion.'),
    order('Vital signs before transfusion and every 15 min')
  ], patient)).toEqual({label:'q4h', hours:4, extra:true});
});

it('keeps the regular schedule alongside a separate reassessment or glucose check', () => {
  expect(vitalSchedule([order('CIWA-Ar and vital signs every 4 hours, and reassess 1 hour after medication.')], patient))
    .toEqual({label:'q4h', hours:4, extra:true});
  expect(vitalSchedule([order('Vital signs and neurologic checks every4hours. Glucose every 6 hours.')], patient))
    .toEqual({label:'q4h', hours:4, extra:false});
});

it('preserves each-shift, protocol and ambiguous schedules', () => {
  expect(vitalSchedule([order('Vital signs and alertness assessment each shift')], patient).label).toBe('Each shift');
  expect(vitalSchedule([order('Vital signs per ED protocol')], patient).label).toBe('Per protocol');
  expect(vitalSchedule([order('Vitals q4h'), order('VS q8h')], patient).hours).toBeUndefined();
  expect(vitalSchedule([order('Glucose every 6 hours')], patient).hours).toBeUndefined();
  expect(vitalSchedule([order('Vitals every 4 hours', { orderName:'Postpartum care' })], {...patient,room:'L&D 04 A'}).hours).toBe(4);
  expect(vitalSchedule([order('Vitals per protocol', { orderName:'Labor induction' })], {...patient,room:'L&D 05 C'}).label).toBe('Review active orders');
});

it('allows irregular intervals without creating calendar labels or filling skipped readings', () => {
  const time = '2025-12-01T10:23:00Z';
  const anchor = Date.parse(time);
  expect(collectionLabel(priorCollectionTime('0.5', anchor)!, time)).toBe('30m earlier');
  expect(collectionLabel(priorCollectionTime('1.25', anchor, true)!, time)).toBe('1h 15m later');
  expect(nextOpenOffset(4, anchor, [time, '2025-12-01T06:23:00Z'])).toBe('8');
  for (const input of ['',time,'-1','abc']) expect(priorCollectionTime(input, anchor)).toBeNull();
});

it('keeps distinct intervals in disconnected series without showing calendar gaps', () => {
  const rows = ['2024-01-01T07:15Z','2024-01-01T11:15Z','2024-01-01T11:15Z','2025-06-01T12:00Z',
    '2026-06-01T09:00Z','2026-06-01T11:00Z'].map((timestamp,i)=>({id:String(i),timestamp}));
  const expected = ['Prior series 1 · start','Prior series 1 +4h · 1','Prior series 1 +4h · 2',
    'Prior series 2 · start','2h earlier','Latest'];
  for (const list of [rows,[...rows].reverse()]) {
    const timeFor = collectionTimeline(list,rows[5].timestamp);
    expect(rows.map(timeFor)).toEqual(expected);
    expect(timeFor({id:'invalid'})).toBe('Time unavailable');
  }
});

it('separates postpartum monitoring from induction without changing past, learner or sibling orders', () => {
  const c = {id:'p', roomId:41,room:'L&D 05 C'};
  const item = order("Order for: Labor induction and gestational hypertension monitoring\nRequested action: Continuous electronic fetal and uterine monitoring. Maternal vital signs and blood pressure per labor protocol; assess headache, visual changes, RUQ/epigastric pain and dyspnea. Notify OB promptly for sustained BP >=160 systolic or >=110 diastolic, abnormal fetal tracing or new preeclampsia symptoms. Maintain IV access, intake/output, clear liquid diet while in labor, activity with assistance.",
    {roomId:41, orderName:'Nursing - Labor induction and gestational hypertension monitoring'});
  const shown = stageMonitoring([item], c);
  expect(shown[0].instructions).toContain('postpartum');
  expect(shown[0].instructions).toContain('>=160 systolic or >=110 diastolic');
  expect(shown[0].instructions).not.toMatch(/fetal|labor protocol/i);
  expect(vitalSchedule(shown,c).label).toBe('Per protocol');
  expect(stageMonitoring([item],c,'a','2026-12-20')[0]).toEqual(shown[0]);
  for (const before of [undefined,'invalid','2026-12-10']) expect(stageMonitoring([item],c,'a',before)[0]).toBe(item);
  for (const room of ['L&D 05 A','L&D 05 B']) expect(stageMonitoring([item],{...c,room})[0]).toBe(item);
  for (const other of [{roomId:22},{assignmentId:'a'},{patientId:'q'},{instructions:'Customized'},{instructions:item.instructions+' Notify OB immediately for SBP > 160'},{priority:'STAT' as const},{status:'Discontinued' as const}]) {
    const source = {...item,...other};
    expect(stageMonitoring([source],c)[0]).toBe(source);
  }
  expect(item.instructions).toContain('fetal');
});

it('keeps imported series distinct and uses elapsed seconds, including brief rechecks', () => {
  const latest = '2026-01-01T06:00:00Z';
  const anchor = Date.parse(latest);
  const windows = trendSeries([
    { id: 'event', timestamp: latest }, { id: 'old', timestamp: '2024-01-01T00:00:00Z' },
    { id: 'routine', timestamp: priorCollectionTime('4', anchor)! },
    { id: 'repeat', timestamp: priorCollectionTime('30', anchor, false, 'minutes')! },
    { id: 'missing' },
  ], latest);
  expect(windows.map(w => w.name)).toEqual(['Current series','Prior series 1']);
  expect(windows[0].points.map(p => p.seconds)).toEqual([0, 12600, 14400]);
  expect(windows[0].points.map(p => p.label)).toEqual(['4h earlier','30m earlier','Latest']);
  expect(priorCollectionTime('15', anchor, true, 'minutes')).toBe('2026-01-01T06:15:00.000Z');
  expect(oxygenAtCollection({})).toBe('');
  expect(oxygenAtCollection({ oxygenFlowLpm: 0 })).toBe('0 L/min');
  expect(oxygenAtCollection({ oxygenDevice: 'Nasal cannula', oxygenFlowLpm: 2 })).toBe('Nasal cannula · 2 L/min');
});

it('never respaces duplicate, untimed or attempt data, or merges separate windows', () => {
  const rows = [0, 30, 60, 90, 60000].map((m,i) => ({ id:String(i), timestamp:new Date(100000000000 - m * 60000).toISOString() }));
  const proposal = routineHistory(rows);
  expect(proposal.map(p => (100000000000 - Date.parse(p.timestamp)) / 60000)).toEqual([0,30,240,480]);
  expect(proposal.map(p => p.changed)).toEqual([false,false,true,true]);
  expect(routineHistory([...rows, rows[1]])).toEqual([]);
  expect(routineHistory([...rows, { id:'m', timestamp:'' }])).toEqual([]);
  expect(routineHistory(rows.map(r=>({...r, assignmentId:'att'})))).toEqual([]);
});

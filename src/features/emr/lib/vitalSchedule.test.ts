import { expect, it } from 'vitest';
import { collectionLabel, nextOpenOffset, priorCollectionTime, vitalSchedule } from './vitalSchedule';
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
  expect(vitalSchedule([order('Vitals every 4 hours', { orderName:'Postpartum care' })], {...patient,room:'L&D 04 A'}).hours).toBeUndefined();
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

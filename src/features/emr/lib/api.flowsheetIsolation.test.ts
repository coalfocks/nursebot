import { beforeEach, describe, expect, it, vi } from 'vitest';

// Attempt reads go through the server cutoff RPC; an unknown attempt start fails closed (never "show everything").
const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from, rpc } }));

import { AttemptStartUnavailableError, emrApi, FlowsheetReadError } from './api';
import { acquireChartVitals, getChartVitalsRead, releaseChartVitals, retryChartVitals } from './chartVitalsRead';
import { resolveWeightFromRead } from './patientWeight';

const EDIT_AT = '2026-12-13T03:00:00Z';
const legacy = { id: 't1', patient_id: 'p', room_id: 7, override_scope: 'room', timestamp: '2026-12-12T08:00:00Z', heart_rate: 112, deleted_at: null };
const edit = { ...legacy, id: 't1c', heart_rate: 130, corrects_vital_id: 't1', effective_from: EDIT_AT, version: 2, flowsheet_exact_room: true };

type Result = { data: unknown; error: unknown };
const thenable = (result: Result) => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'order']) q[m] = vi.fn(() => q);
  q.maybeSingle = vi.fn(() => q);
  q.abortSignal = vi.fn(() => q);
  q.then = (resolve: (r: Result) => unknown, reject?: (e: unknown) => unknown) => Promise.resolve(result).then(resolve, reject);
  return q;
};

const setup = ({ start, rows = [legacy, edit] }: { start: Result; rows?: unknown[] }) => {
  const queries: Record<string, ReturnType<typeof thenable>[]> = {};
  from.mockImplementation((table: string) => {
    const q =
      table === 'rooms'
        ? thenable({ data: { continues_from: null }, error: null })
        : table === 'student_room_assignments'
          ? thenable(start)
          : thenable({ data: rows, error: null });
    (queries[table] ??= []).push(q);
    return q;
  });
  const rpcQuery = thenable({ data: rows, error: null });
  rpc.mockReturnValue(rpcQuery);
  return { queries, rpcQuery };
};

beforeEach(() => vi.resetAllMocks());

describe('emrApi.listFlowsheetVitals attempt isolation', () => {
  it('attempt views read through the server cutoff RPC with attempt + patient + room, and pass the abort signal', async () => {
    const { rpcQuery, queries } = setup({ start: { data: { case_started_at: '2026-12-13T04:00:00Z' }, error: null } });
    const controller = new AbortController();
    const out = await emrApi.listFlowsheetVitals('p', 'att-1', 7, { signal: controller.signal });
    expect(rpc).toHaveBeenCalledWith('emr_vitals_flowsheet_attempt_rows', { p_assignment_id: 'att-1', p_patient_id: 'p', p_room_id: 7 });
    expect(rpcQuery.abortSignal).toHaveBeenCalledWith(controller.signal);
    expect(queries.student_room_assignments[0].abortSignal).toHaveBeenCalledWith(controller.signal);
    expect(queries.vital_signs).toBeUndefined(); // no direct table read for an attempt
    expect(out.map((r) => r.id)).toEqual(['t1c']);
  });

  it('attempt start failed to load -> AttemptStartUnavailableError (never falls back to showing later edits)', async () => {
    setup({ start: { data: null, error: { message: 'timeout' } } });
    await expect(emrApi.listFlowsheetVitals('p', 'att-1', 7)).rejects.toBeInstanceOf(AttemptStartUnavailableError);
    expect(await emrApi.listVitals('p', 'att-1', 7)).toEqual([]); // Overview / Vitals tab: fail closed
  });

  it('attempt row missing -> AttemptStartUnavailableError', async () => {
    setup({ start: { data: null, error: null } });
    await expect(emrApi.listFlowsheetVitals('p', 'att-1', 7)).rejects.toBeInstanceOf(AttemptStartUnavailableError);
  });

  it('attempt not started (NULL case start) -> only legacy rows even if the server returned an edit', async () => {
    setup({ start: { data: { case_started_at: null }, error: null } });
    const out = await emrApi.listFlowsheetVitals('p', 'att-1', 7);
    expect(out.map((r) => r.id)).toEqual(['t1']);
  });

  it('attempt started before the edit -> client filter hides the edit even if the server returned it (defence in depth)', async () => {
    setup({ start: { data: { case_started_at: '2026-12-13T01:00:00Z' }, error: null } });
    const out = await emrApi.listFlowsheetVitals('p', 'att-1', 7);
    expect(out.map((r) => r.id)).toEqual(['t1']);
    expect(out[0].heartRate).toBe(112);
  });

  it('save calls carry patient and room so the server can reject a mismatch', async () => {
    rpc.mockReturnValue(thenable({ data: null, error: { code: '22023', message: 'patient_room_mismatch' } }));
    const result = await emrApi.correctFlowsheetVital({ vitalId: 't1', patientId: 'p', roomId: 7, baseVersion: 1, values: { heart_rate: 1 } });
    expect(rpc).toHaveBeenCalledWith('emr_vitals_flowsheet_correct', expect.objectContaining({ p_patient_id: 'p', p_room_id: 7, p_vital_id: 't1' }));
    expect(result).toEqual({ ok: false, kind: 'invalid', message: expect.stringMatching(/does not belong to this patient/) });
  });
});

describe('weight when loading the vitals for a staged assignment', () => {
  const start = { data: { case_started_at: '2026-12-13T04:00:00Z' }, error: null };
  const current = { data: { continues_from: 6 }, error: null };
  const first = { data: { continues_from: null }, error: null };
  const priorWeight = { ...legacy, room_id: 5, weight: 18 };
  const scope = { patientId: 'p', assignmentId: 'att-1', roomId: 7 };
  const lineage = (end: Result) => {
    from.mockReturnValueOnce(thenable(current)).mockReturnValueOnce(thenable(end));
  };

  it.each([
    ['unavailable', { data: null, error: { message: 'timeout' } }],
    ['missing', { data: null, error: null }],
    ['missing link field', { data: {}, error: null }],
    ['cyclic', { data: { continues_from: 7 }, error: null }],
  ] as const)('keeps the stale record weight hidden for prior stage (%s) and recovers on retry', async (_, end) => {
    setup({ start, rows: [priorWeight, { ...edit, room_id: 5, weight: 19 }] });
    lineage(end);
    const key = acquireChartVitals(scope);
    try {
      const settled = async () => {
        await vi.waitFor(() => expect(getChartVitalsRead(key)?.status).not.toBe('loading'));
        return resolveWeightFromRead(24, getChartVitalsRead(key)!);
      };
      expect(await settled()).toEqual({ status: 'unavailable' });
      lineage({ data: { continues_from: 5 }, error: null });
      from.mockReturnValueOnce(thenable(first));
      retryChartVitals(key);
      expect(await settled()).toMatchObject({ status: 'known', source: 'vitals', kg: 18 });
    } finally {
      releaseChartVitals(key);
    }
  });

  it('keeps the authoring view from presenting an incomplete sequence as empty vitals', async () => {
    setup({ start, rows: [priorWeight] });
    lineage({ data: null, error: null });
    await expect(emrApi.listFlowsheetVitals('p', undefined, 7)).rejects.toBeInstanceOf(FlowsheetReadError);
  });

  it.each([null, {}, 'not a row list'])('treats a malformed successful response (%j) as unavailable', async data => {
    setup({ start });
    rpc.mockReturnValueOnce(thenable({ data, error: null }));
    await expect(emrApi.listFlowsheetVitals('p', 'att-1', 7)).rejects.toBeInstanceOf(FlowsheetReadError);
  });

  it.each([
    { ...legacy, patient_id: 'other' },
    { ...legacy, id: null },
    { ...legacy, timestamp: 'not a date' },
  ])('rejects a partial or mismatched row instead of publishing the rest of the list', async invalid => {
    setup({ start, rows: [legacy, invalid] });
    await expect(emrApi.listFlowsheetVitals('p', 'att-1', 7)).rejects.toBeInstanceOf(FlowsheetReadError);
  });

  it.each([{}, { case_started_at: 'invalid' }])('requires an explicit null or a valid start time', async data => {
    setup({ start: { data, error: null } });
    await expect(emrApi.listFlowsheetVitals('p', 'att-1', 7)).rejects.toBeInstanceOf(AttemptStartUnavailableError);
  });

  it('preserves the record fallback after an explicitly empty list and successful room lookup', async () => {
    setup({ start, rows: [] });
    const rows = await emrApi.listFlowsheetVitals('p', 'att-1', 7);
    expect(resolveWeightFromRead(24, { status: 'ok', rows })).toEqual({ status: 'known', source: 'patient', kg: 24 });
  });
});


describe('day-one display, room 402', () => {
  // The real mixed-unit import includes a sub-minute offset invisible in the time labels.
  const offsets = [64000,360,300,255,240,210,180,150,144,120,90,30,0];
  const rows = offsets.map((minutes,i) => ({
    id:'check-'+i, patient_id:'p', room_id:57, override_scope:'room',
    timestamp:new Date(1700000000000-minutes*60000-(i===8 ? 34703 : 0)).toISOString(),
    temperature:i===0 ? 99 : i===8 ? 98.6 : i===12 ? 102 : 37,
    heart_rate:i===0 ? 120 : i===12 ? 138 : 108,
    blood_pressure_systolic:i===0 || i===12 ? 95 : 94,
    blood_pressure_diastolic:i===0 || i===12 ? 60 : 58,
    oxygen_saturation:i===0 || i===12 ? 98 : 99,
    respiratory_rate:i===0 ? 22 : 24,
    pain:[5,0,1,2,1,5,4,3,1,2,2,1,1][i],
  }));
  const start = { data:{case_started_at:'2026-12-22T12:00:00Z'}, error:null };
  it.each([true,false,null])('respects the server decision %s without changing the original list', async enabled=>{
    setup({start,rows});
    rpc.mockImplementation((name:string) => name==='emr_day_one_display_enabled'
      ? thenable({data:enabled,error:enabled==null ? {code:'timeout'} : null})
      : thenable({data:rows,error:null}));
    const attempt = await emrApi.listFlowsheetVitals('p','current',57);
    expect(rpc).toHaveBeenCalledWith('emr_day_one_display_enabled',{p_patient:'p',p_assignment:'current'});
    expect(attempt.map(r=>r.id)).toEqual((enabled ? [0,4,11,12] : offsets.map((_,i)=>i)).map(i=>'check-'+i));
    expect(attempt.at(-1)).toMatchObject({heartRate:138,temperature:102});
    expect(await emrApi.listFlowsheetVitals('p',undefined,57)).toHaveLength(13);
  });
});

describe('prospective admission history', () => {
  const end = Date.parse('2025-04-02T00:00:00Z');
  const points = new Map([
    [0,[1755,100,100,67,20,95]], [32,[960,88,109,72,17,98]],
    [40,[720,83,110,75,16,99]], [48,[480,90,115,79,19,97]],
    [55,[240,90,115,79,19,97]], [58,[60,95,118,82,22,95]], [59,[0,128,108,76,20,95]],
  ]);
  const original = Array.from({length:60},(_,i)=>{
    const [m,hr,sys,dia,rr,sat] = points.get(i) ?? [i<32 ? 1755-24*i : i<48 ? (64-i)*30 : i<55 ? 480-32*(i-48) : (59-i)*60, 92,113,79,17,96];
    return { id:'import-'+i, patient_id:'p', room_id:34, override_scope:'room',
      heart_rate:hr, blood_pressure_systolic:sys, blood_pressure_diastolic:dia,
      temperature:i===0 ? 99.7 : 100.3, respiratory_rate:rr, oxygen_saturation:sat,
      timestamp:new Date(end-60000*m).toISOString() };
  });
  const start = { data:{case_started_at:'2026-12-21T11:00:00Z'}, error:null };
  it.each([true,false,null])('shortens only an explicitly verified import (%s)', async enabled=>{
    const rows = structuredClone(original);
    setup({start,rows});
    rpc.mockImplementation((name:string) => name==='emr_admission_display_enabled'
      ? thenable({data:enabled,error:enabled===null ? {code:'timeout'} : null})
      : thenable({data:rows,error:null}));
    const view = await emrApi.listFlowsheetVitals('p','att',34);
    expect(rpc).toHaveBeenCalledWith('emr_admission_display_enabled',
      {p_patient:'p',p_assignment:'att',p_sources:original.map(r=>r.id)});
    expect(view).toHaveLength(enabled ? 7 : 60);
    if (enabled) {
      expect(view.map(r=>(end-Date.parse(r.timestamp))/60000)).toEqual([1200,960,720,480,240,30,0]);
      expect(view[0]).toMatchObject({heartRate:100,temperature:99.7});
      expect(view.at(-1)).toMatchObject({heartRate:128,temperature:100.3});
    }
    expect(await emrApi.listFlowsheetVitals('p',undefined,34)).toHaveLength(60);
    expect(rows).toEqual(original);
    rows[40].heart_rate=147;
    expect(await emrApi.listFlowsheetVitals('p','att',34)).toHaveLength(60);
    rows[40].heart_rate=83;
    rows.splice(15,1);
    expect(await emrApi.listFlowsheetVitals('p','att',34)).toHaveLength(59);
  });
});

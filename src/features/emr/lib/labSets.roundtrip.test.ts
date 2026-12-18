import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabResult } from './types';

/**
 * Minimal in-memory stand-in for the PostgREST chains emrApi uses on
 * lab_results (select/update/insert with eq/is/in filters).
 */
const { db, from } = vi.hoisted(() => {
  const db: { rows: Record<string, unknown>[]; nextId: number; returnedTime?: unknown } = { rows: [], nextId: 1 };
  const from = (table: string) => {
    if (table === 'rooms') {
      const rooms = {
        select: () => rooms,
        eq: () => rooms,
        maybeSingle: async () => ({ data: { continues_from: null }, error: null }),
      };
      return rooms;
    }
    if (table !== 'lab_results') throw new Error(`unexpected table ${table}`);
    let updatePayload: Record<string, unknown> | null = null;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => {
        filters.push((row) => row[column] === value);
        return query;
      },
      is: (column: string, value: unknown) => {
        filters.push((row) => (row[column] ?? null) === value);
        return query;
      },
      in: (column: string, values: unknown[]) => {
        filters.push((row) => values.includes(row[column]));
        return query;
      },
      update: (payload: Record<string, unknown>) => {
        updatePayload = payload;
        return query;
      },
      insert: async (rows: Record<string, unknown>[]) => {
        rows.forEach((row) => db.rows.push({
          id: `row-${db.nextId++}`,
          deleted_at: null,
          record_version: 1,
          relative_offset_hours: null,
          baseline_relative_offset_hours: null,
          ...row,
        }));
        return { error: null };
      },
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => {
        const matched = db.rows.filter((row) => filters.every((filter) => filter(row)));
        if (updatePayload) matched.forEach((row) => Object.assign(row, updatePayload));
        return Promise.resolve({ data: matched.map((row) => ({
          ...row,
          ...(updatePayload && 'returnedTime' in db ? { baseline_relative_offset_hours: db.returnedTime } : {}),
        })), error: null }).then(resolve, reject);
      },
    };
    return query;
  };
  return { db, from };
});

vi.mock('../../../lib/supabase', () => ({ supabase: { from, rpc: vi.fn() } }));

import { emrApi } from './api';
import { groupBaselineLabSets, joinBaselineSet, parseBaselineOffsetInput, showsPerResultTiming } from './labSets';
import { buildLabDisplayColumns, formatLabDisplayColumnLabel } from './labDisplayTime';

const PATIENT = 'patient-1';

const authored = (testName: string, value: number, setId: string, offset: number, time: string): LabResult => ({
  id: `draft-${testName}`,
  patientId: PATIENT,
  assignmentId: null,
  roomId: null,
  overrideScope: 'baseline',
  testName,
  value,
  unit: 'u',
  referenceRange: 'ref',
  status: 'Normal',
  collectionTime: time,
  resultTime: time,
  orderedBy: 'Super Admin',
  baselineSetId: setId,
  baselineRelativeOffsetHours: offset,
});

const reopen = (assignmentId?: string) => emrApi.listLabResults(PATIENT, assignmentId, null);
const snapshot = (labs: LabResult[]) =>
  Object.fromEntries(labs.map((lab) => [lab.testName, { value: lab.value, collectionTime: lab.collectionTime, resultTime: lab.resultTime }]));

describe('historical lab sets save/reopen round trip', () => {
  beforeEach(() => {
    db.rows = [];
    db.nextId = 1;
  });

  it('keeps two independently timed sets, their panels and results across save and reopen', async () => {
    const t12 = '2026-12-08T09:00:00.000Z';
    const t18 = '2026-12-08T09:05:00.000Z';

    // 12-hours-prior set with a CBC panel, then a separate 18-hours-prior BMP set.
    expect(await emrApi.addLabResults([
      authored('WBC', 14.2, 'set-12', 12, t12),
      authored('Hemoglobin', 9.1, 'set-12', 12, t12),
    ], null)).toEqual({ ok: true });
    expect(await emrApi.addLabResults([
      authored('Sodium', 131, 'set-18', 18, t18),
      authored('Potassium', 5.6, 'set-18', 18, t18),
    ], null)).toEqual({ ok: true });

    // Add a second panel to the existing 12-hours-prior set.
    let sets = groupBaselineLabSets(await reopen());
    const set12 = sets.find((set) => set.setId === 'set-12')!;
    const lactate = joinBaselineSet(
      [authored('Lactate', 4.1, 'ignored', 0, '2026-12-08T10:00:00.000Z')],
      { setId: set12.setId!, storedTime: set12.storedTime, offsetHours: set12.offsetHours },
    );
    expect(await emrApi.addLabResults(lactate, null)).toEqual({ ok: true });

    // A lab ordered during the simulation (assignment scope).
    expect(await emrApi.addLabResults([{
      ...authored('Sodium', 128, '', 0, '2026-12-08T12:30:00.000Z'),
      id: 'runtime-na',
      overrideScope: 'assignment',
      assignmentId: 'assignment-1',
      roomId: 3,
      baselineSetId: undefined,
      baselineRelativeOffsetHours: undefined,
    }], 3)).toEqual({ ok: true });

    const beforeRelabel = snapshot(await reopen());

    // Relabel the 18h set via the header text; label-only change.
    const parsed = parseBaselineOffsetInput('1 day prior');
    expect(parsed).toEqual({ ok: true, hours: 24 });
    expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT, 'set-18', parsed.ok ? parsed.hours : null, sets.find(s => s.setId === 'set-18')!.labs.map(l => l.id))).toBe(true);

    const reopened = await reopen('assignment-1');
    sets = groupBaselineLabSets(reopened);
    expect(sets.map((set) => ({
      setId: set.setId,
      label: set.label,
      tests: set.labs.map((entry) => `${entry.testName}=${entry.value}`).sort(),
    }))).toEqual([
      { setId: 'set-18', label: '1 day prior', tests: ['Potassium=5.6', 'Sodium=131'] },
      { setId: 'set-12', label: '12 hours prior', tests: ['Hemoglobin=9.1', 'Lactate=4.1', 'WBC=14.2'] },
    ]);

    // Stored values and timestamps are unchanged by the relabel.
    const baselineOnly = reopened.filter((entry) => entry.overrideScope === 'baseline');
    expect(snapshot(baselineOnly)).toEqual(beforeRelabel);
    expect(Object.keys(beforeRelabel).sort()).toEqual(['Hemoglobin', 'Lactate', 'Potassium', 'Sodium', 'WBC']);
    expect(baselineOnly.find((entry) => entry.testName === 'Lactate')?.collectionTime).toBe(t12);

    // Learner grid: one header per set, runtime lab keeps per-result timing.
    const { columns } = buildLabDisplayColumns(reopened);
    expect(columns.map((column) => formatLabDisplayColumnLabel(column, reopened, true, '2026-12-08T13:30:00.000Z')))
      .toEqual(['1 day prior', '12 hours prior', '1 hour prior']);
    const runtime = reopened.find((entry) => entry.overrideScope === 'assignment')!;
    expect(showsPerResultTiming(runtime)).toBe(true);
    expect(reopened.filter((entry) => entry.overrideScope === 'baseline').some(showsPerResultTiming)).toBe(false);
  });

  it('renders a legacy chart identically and only adds set metadata when an admin relabels it', async () => {
    const legacyTime = '2000-01-01T00:00:00.000Z';
    db.rows.push(
      { id: 'legacy-1', patient_id: PATIENT, assignment_id: null, room_id: null, override_scope: 'baseline', test_name: 'WBC', value: 11, value_type: 'numeric', collection_time: legacyTime, result_time: legacyTime, baseline_set_id: null, baseline_relative_offset_hours: null, relative_offset_hours: 36, deleted_at: null, record_version: 1 },
      { id: 'legacy-2', patient_id: PATIENT, assignment_id: null, room_id: null, override_scope: 'baseline', test_name: 'Sodium', value: 138, value_type: 'numeric', collection_time: legacyTime, result_time: legacyTime, baseline_set_id: null, baseline_relative_offset_hours: null, relative_offset_hours: 36, deleted_at: null, record_version: 1 },
    );

    let sets = groupBaselineLabSets(await reopen());
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ setId: null, label: '36 hours prior' });

    const assigned = await emrApi.assignLegacyBaselineSet(PATIENT, legacyTime, 48, ['legacy-1','legacy-2']);
    expect(assigned).toEqual(expect.any(String));

    sets = groupBaselineLabSets(await reopen());
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ setId: assigned, label: '2 days prior' });
    expect(db.rows.map((row) => [row.id, row.value, row.collection_time, row.result_time, row.relative_offset_hours])).toEqual([
      ['legacy-1', 11, legacyTime, legacyTime, 36],
      ['legacy-2', 138, legacyTime, legacyTime, 36],
    ]);
  });
});

it('does not confirm a set update when zero rows are returned', async()=>{
  db.rows=[];
  expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT,'missing',12,['missing-id'])).toBe(false);
});
it('rejects a partial or different set receipt, even for the same patient', async()=>{
  db.rows=[];
  const time='2026-12-08T09:00:00.000Z';
  await emrApi.addLabResults([authored('WBC',12,'known',12,time)],null);
  const [saved]=await reopen();
  expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT,'known',14,[saved.id,'missing'])).toBe(false);
  expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT,'known',15,['not-this-row'])).toBe(false);
  expect((await reopen())[0].baselineRelativeOffsetHours).toBe(12);
  expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT,'known',16,[saved.id])).toBe(true);
});


it.each([
  [null, 'bad', false],
  [null, null, true],
  [0, '', false],
  [0, '  ', false],
  [0, false, false],
  [0, 0, true],
  [12, '12.00', true],
  [18, '12', false],
] as const)('checks an offset of %s against the returned time %s', async (offset, receipt, expected) => {
  db.rows = [];
  await emrApi.addLabResults([authored('WBC', 12, 'known', 12, '2026-12-08T09:00:00.000Z')], null);
  const [saved] = await reopen();
  db.returnedTime = receipt;
  try {
    expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT, 'known', offset, [saved.id])).toBe(expected);
  } finally {
    delete db.returnedTime;
  }
});

it.each([-1, 1.5, 721, Infinity, NaN])('keeps the last set time on invalid input %s', async hours => {
  db.rows = [];
  await emrApi.addLabResults([authored('WBC', 12, 'known', 12, '2026-12-08T09:00:00.000Z')], null);
  const [saved] = await reopen();
  expect(await emrApi.updateBaselineSetRelativeOffset(PATIENT, 'known', hours, [saved.id])).toBe(false);
  expect((await reopen())[0].baselineRelativeOffsetHours).toBe(12);
});

describe('authored panels with no collection timestamp', () => {
  const legacy = (id: string, hours: number | null, result: string | null = null) => ({
    id, patient_id: PATIENT, override_scope: 'baseline', test_name: id, value: 1,
    collection_time: null, result_time: result, relative_offset_hours: hours,
  });
  it.each([null, '2026-11-02T15:45:00Z'])('relabels only the reviewed group, result time %s', async resultTime => {
    db.rows = [
      legacy('a', 18, resultTime), legacy('b', 18, resultTime), legacy('c', 12, resultTime),
      { ...legacy('order', 18, resultTime), source_order_id: 'order-1' },
      { ...legacy('attempt', 18, resultTime), assignment_id: 'assignment-1' },
      { ...legacy('other', 18, resultTime), patient_id: 'other-patient' },
    ];
    const untouched = structuredClone(db.rows.slice(2));
    const id = await emrApi.assignLegacyBaselineSet(PATIENT, {
      resultTime, savedHours: null, legacyHours: 18,
    }, 10, ['a', 'b']);
    expect(id).toBeTruthy();
    const rows = await reopen();
    expect(rows.filter(l => l.baselineSetId === id).map(l=>l.id).sort()).toEqual(['a','b']);
    expect(db.rows[0]).toMatchObject({collection_time:null,result_time:resultTime,baseline_relative_offset_hours:10});
    expect(db.rows.slice(2)).toEqual(untouched);
  });

  it('refuses an unreviewed addition to an untimed panel', async () => {
    db.rows = [legacy('a', null), legacy('b', null)];
    const before = structuredClone(db.rows);
    expect(await emrApi.assignLegacyBaselineSet(PATIENT, {
      resultTime:null, savedHours:null, legacyHours:null,
    }, 12, ['a'])).toBeNull();
    expect(db.rows).toEqual(before);
  });
});

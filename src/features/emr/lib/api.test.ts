import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MedicalOrder } from './types';

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));

vi.mock('../../../lib/supabase', () => ({ supabase: { from, rpc } }));

import { emrApi } from './api';

const orderRow = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'server-order-id',
  patient_id: 'patient-1',
  assignment_id: null,
  room_id: 3,
  override_scope: 'room',
  category: 'Medication',
  order_name: 'Aspirin',
  frequency: null,
  route: 'PO',
  dose: '81 mg',
  priority: 'Routine',
  status: 'Active',
  ordered_by: 'Nurse',
  order_time: '2026-10-02T21:00:00.000Z',
  scheduled_time: null,
  instructions: null,
  deleted_at: null,
  record_version: 2,
  ...overrides,
});

const noteRow = (overrides: Partial<Record<string, unknown>> = {}) => ({
  id: 'server-note-id',
  patient_id: 'patient-1',
  assignment_id: null,
  room_id: 3,
  override_scope: 'room',
  note_type: 'Progress',
  title: 'Persisted note',
  content: 'Persisted content',
  author: 'Nurse',
  timestamp: '2026-10-02T21:00:00.000Z',
  signed: false,
  deleted_at: null,
  record_version: 2,
  ...overrides,
});

const builder = (result: { data: unknown; error: unknown }) => {
  const chain = {
    insert: vi.fn(() => chain),
    update: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    select: vi.fn(() => chain),
    maybeSingle: vi.fn(async () => result),
  };
  return chain;
};

const readableBuilder = (result: { data: unknown; error: unknown }) => {
  const chain = {
    eq: vi.fn(() => chain),
    in: vi.fn(() => chain),
    is: vi.fn(() => chain),
    select: vi.fn(() => chain),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return chain;
};

const draftOrder: MedicalOrder = {
  id: 'optimistic-id',
  patientId: 'patient-1',
  roomId: 3,
  overrideScope: 'room',
  category: 'Medication',
  orderName: 'Aspirin',
  route: 'PO',
  dose: '81 mg',
  priority: 'Routine',
  status: 'Active',
  orderedBy: 'Nurse',
  orderTime: '2026-10-02T21:00:00.000Z',
  recordVersion: 1,
};

describe('emrApi versioned note/order mutations', () => {
  beforeEach(() => {
    from.mockReset();
    rpc.mockReset();
  });

  it('shows one reclassified evaluation on a newer attempt and the original category on an earlier attempt', async () => {
    const evaluation = noteRow({ id: 'ed-evaluation', title: 'ED Evaluation', room_id: null, override_scope: 'baseline' });
    const otherNote = noteRow({ id: 'other-note', title: 'Separate progress note' });
    const notesResult = { data: [evaluation, otherNote], error: null };
    const notesChain = {
      select: vi.fn(() => notesChain),
      eq: vi.fn(() => notesChain),
      is: vi.fn(() => notesChain),
      order: vi.fn(async () => notesResult),
    };
    from.mockImplementation((table: string) => table === 'clinical_notes'
      ? notesChain
      : builder({ data: { continues_from: null }, error: null }));
    rpc.mockImplementation(async (name: string, args: { p_assignment_id?: string }) => ({
      data: name === 'get_room_opening_history_and_physical' && args.p_assignment_id === 'new-attempt'
        ? {
            id: evaluation.id, sourceNoteId: evaluation.id, sourceRecordVersion: evaluation.record_version,
            patientId: evaluation.patient_id, title: evaluation.title, content: evaluation.content,
            author: evaluation.author, timestamp: evaluation.timestamp, revision: 'revision-1',
          }
        : null,
      error: null,
    }));
    const newer = await emrApi.listChartNotes('patient-1', 'new-attempt', 3, false);
    const earlier = await emrApi.listChartNotes('patient-1', 'earlier-attempt', 3, false);

    expect(newer.filter(({ id }) => id === evaluation.id)).toEqual([
      expect.objectContaining({ id: evaluation.id, type: 'H&P', content: evaluation.content, author: evaluation.author, timestamp: evaluation.timestamp }),
    ]);
    expect(newer.find(({ id }) => id === otherNote.id)?.type).toBe('Progress');
    expect(earlier.find(({ id }) => id === evaluation.id)?.type).toBe('Progress');
  });

  it('keeps the pre-existing prior-stage input contract for generation', async () => {
    const notesResult = { data: [noteRow()], error: null };
    const notesChain = {
      select: vi.fn(() => notesChain),
      eq: vi.fn(() => notesChain),
      is: vi.fn(() => notesChain),
      order: vi.fn(async () => notesResult),
    };
    from.mockImplementation((table: string) => table === 'rooms'
      ? builder({ data: { continues_from: null }, error: null })
      : notesChain);
    rpc.mockResolvedValue({
      data: [{
        sourceAssignmentId: 'assignment-a',
        sourceRoomId: 3,
        sourceStage: 'A',
        authoredCapturedAt: '2026-10-02T20:00:00.000Z',
        sourceCompletedAt: '2026-10-02T21:30:00.000Z',
        content: 'Frozen authored predecessor context.',
      }],
      error: null,
    });

    const notes = await emrApi.listChartNotes('patient-1', 'assignment-b', 3);

    expect(notes.map((note) => note.title)).toEqual(['Prior stage A clinical context', 'Persisted note']);
    expect(rpc).toHaveBeenCalledWith('get_assignment_chain_prior_stage_context_for_assignment', {
      p_target_assignment_id: 'assignment-b',
    });
  });

  it.each(['get_room_opening_nurse_note', 'get_room_opening_history_and_physical'])(
    'reports incomplete data from %s to the chart and retains separate signed notes', async (reader) => {
      const chain = {
        select: () => chain, eq: () => chain, is: () => chain,
        order: async () => ({ data: [noteRow()], error: null }),
      };
      from.mockImplementation((table: string) => table === 'rooms'
        ? builder({ data: { continues_from: null }, error: null }) : chain);
      for (const response of [{data:null,error:{code:'503'}},{data:{patientId:'different'},error:null}]) {
        rpc.mockImplementation(async (name: string) => name === reader ? response : {data:null,error:null});
        const partial = vi.fn();
        const visible = await emrApi.listChartNotes('patient-1', undefined, 3, false, partial);
        expect(partial).toHaveBeenCalledOnce();
        expect(visible.map(n => n.title)).toEqual(['Persisted note']);
      }
    },
  );

  it.each(['ready', 'hidden', 'unavailable', 'disabled', 'offline'] as const)(
    'retains signed progress and the opening nurse note with %s prior-stage access',
    async mode => {
      const notesChain = {
        select: vi.fn(() => notesChain), eq: vi.fn(() => notesChain), is: vi.fn(() => notesChain),
        order: vi.fn(async () => ({ data: [noteRow()], error: null })),
      };
      from.mockImplementation((table: string) => {
        if (table === 'rooms') return builder({data: {continues_from: null}, error: null});
        if (table === 'student_room_assignments') return builder({
          data: {id: 'assignment-c', room_id: 3, student_progress_note: 'Current stage C'}, error: null,
        });
        return notesChain;
      });
      const prior = 'get_assignment_chain_prior_stage_context_for_assignment';
      const frozen = ['A','B'].map((stage, index) => ({
        sourceAssignmentId: 'source-' + stage, sourceRoomId: index + 1, sourceStage: stage,
        sourceCompletedAt: '2026-10-02T2' + (index+2) + ':00:00Z', content: 'Frozen ' + stage,
      }));
      rpc.mockImplementation(async (name: string) => {
        if (name === 'get_room_opening_nurse_note') return {
          data:{id:'opening-id',patientId:'patient-1',title:'Current handoff',content:'Opening C'},error:null,
        };
        if (name !== prior) return {data:null,error:null};
        if (mode === 'offline') throw new Error('connection interrupted');
        if (mode === 'unavailable') return {data:null,error:{code:'PGRST202',message:'Could not find the function'}};
        return {data:frozen,error:mode === 'hidden' ? {code:'42501'} : null};
      });
      const incomplete = vi.fn();
      const notes=await emrApi.listChartNotes('patient-1','assignment-c',3,mode !== 'disabled',incomplete);
      expect(notes.map(note=>note.title)).toEqual(['Progress Note','Current handoff',
        ...(mode === 'ready' ? ['Prior stage B clinical context','Prior stage A clinical context'] : []),'Persisted note']);
      expect(notes[0]).toMatchObject({signed:true,content:'Current stage C'});
      expect(notes[1]).toMatchObject({signed:true,content:'Opening C'});
      expect(rpc.mock.calls.filter(([name])=>name===prior)).toEqual(mode === 'disabled' ? [] :
        [[prior,{p_target_assignment_id:'assignment-c'}]]);
      if (mode === 'ready') expect(notes.slice(2,4).map(note=>note.content)).toEqual(['Frozen B','Frozen A']);
      expect(incomplete).toHaveBeenCalledTimes(mode === 'offline' ? 1 : 0);
    },
  );

  it.each(['notes-error', 'notes-rejected', 'progress-rejected', 'lineage-rejected', 'normal'] as const)(
    'keeps independently readable notes and permits a clean retry after %s', async failure => {
      let retry = false;
      const baseline = {
        select: () => baseline, eq: () => baseline, is: () => baseline,
        order: async () => {
          if (!retry && failure === 'notes-rejected') throw new Error('offline');
          if (!retry && failure === 'notes-error') {
            return { data: [noteRow({ title: 'Unconfirmed' })], error: { code: '503' } };
          }
          return { data: [noteRow(), noteRow({ id: 'future', room_id: 4, title: 'Later room' })], error: null };
        },
      };
      from.mockImplementation((table: string) => {
        if (table === 'clinical_notes') return baseline;
        const query = builder({ data: table === 'rooms' ? { continues_from: null } : {
          id: 'current', room_id: 3, student_progress_note: 'Current progress',
        }, error: null });
        if (!retry && ((table === 'student_room_assignments' && failure === 'progress-rejected') ||
            (table === 'rooms' && failure === 'lineage-rejected'))) query.maybeSingle.mockRejectedValue(new Error('offline'));
        return query;
      });
      rpc.mockImplementation(async (name: string) => {
        if (name === 'get_assignment_chain_prior_stage_context_for_assignment') {
          return { data: [{ sourceAssignmentId:'prior-a', sourceStage:'A', content:'Prior context' }], error:null };
        }
        const hp = name === 'get_room_opening_history_and_physical';
        return { data:{ id: name, revision: '1', patientId:'patient-1', title: hp ? 'Admission' : 'Nursing', content:'Saved' }, error:null };
      });
      const incomplete = vi.fn();
      const read = () => emrApi.listChartNotes('patient-1','current',3,true,incomplete);
      const titles = ['Progress Note','Admission','Nursing','Persisted note','Prior stage A clinical context'];
      const result = await read();
      expect(result.map(n => n.title)).toEqual(titles.filter(t =>
        !(t === 'Progress Note' && failure === 'progress-rejected') &&
        !(t === 'Persisted note' && failure.startsWith('notes-'))));
      expect(incomplete).toHaveBeenCalledTimes(failure === 'normal' ? 0 : 1);
      incomplete.mockClear();
      retry = true;
      expect((await read()).map(n => n.title)).toEqual(titles);
      expect(incomplete).not.toHaveBeenCalled();
    },
  );

  it('projects the captured exact-room opening note alongside a completed attempt note', async () => {
    const notesChain = {
      select: vi.fn(() => notesChain),
      eq: vi.fn(() => notesChain),
      is: vi.fn(() => notesChain),
      order: vi.fn(async () => ({ data: [noteRow()], error: null })),
    };
    from.mockImplementation((table: string) => {
      if (table === 'rooms') return builder({ data: { continues_from: null }, error: null });
      if (table === 'student_room_assignments') return builder({
        data: { id: 'assignment-b', room_id: 3, student_progress_note: 'Learner progress' }, error: null,
      });
      return notesChain;
    });
    rpc.mockImplementation(async (name: string) => name === 'get_room_opening_nurse_note'
      ? { data: { id: 'opening-id', patientId: 'patient-1', title: 'Nurse handoff', content: 'Chart opening.' }, error: null }
      : { data: [], error: null });

    const notes = await emrApi.listChartNotes('patient-1', 'assignment-b', 3);

    expect(notes.map((note) => note.title)).toEqual(['Progress Note', 'Nurse handoff', 'Persisted note']);
    expect(notes[1]).toMatchObject({ type: 'Nurse', signed: true, openingNurseNote: true, content: 'Chart opening.' });
    expect(rpc).toHaveBeenCalledWith('get_room_opening_nurse_note', {
      p_room_id: 3, p_patient_id: 'patient-1', p_assignment_id: 'assignment-b',
    });
  });

  it('appends only server-gated prior-stage context to the active assignment', async () => {
    const notesResult = { data: [noteRow()], error: null };
    const notesChain = {
      select: vi.fn(() => notesChain),
      eq: vi.fn(() => notesChain),
      is: vi.fn(() => notesChain),
      order: vi.fn(async () => notesResult),
    };
    from.mockImplementation((table: string) => table === 'rooms'
      ? builder({ data: { continues_from: null }, error: null })
      : notesChain);
    rpc.mockResolvedValue({
      data: [{
        sourceAssignmentId: 'assignment-a',
        sourceRoomId: 3,
        sourceStage: 'A',
        authoredCapturedAt: '2026-10-02T20:00:00.000Z',
        sourceCompletedAt: '2026-10-02T21:30:00.000Z',
        content: 'Frozen authored predecessor context.',
      }],
      error: null,
    });

    const notes = await emrApi.listClinicalNotes('patient-1', 'assignment-b', 3);

    expect(notes.map((note) => note.title)).toEqual(['Prior stage A clinical context', 'Persisted note']);
    expect(rpc).toHaveBeenCalledWith('get_assignment_chain_prior_stage_context_for_assignment', {
      p_target_assignment_id: 'assignment-b',
    });
  });

  it.each(['unavailable','missing','cycle','rejected'] as const)(
    'flags an incomplete lab history when an earlier room is %s and keeps the current results', async problem => {
      const incomplete = vi.fn();
      rpc.mockResolvedValue({data:null,error:null});
      const linked = builder({data:{continues_from:2},error:null});
      const earlier = builder({
        data: problem === 'cycle' ? {continues_from:3} : null,
        error: problem === 'unavailable' ? {message:'prior stage unavailable'} : null,
      });
      if (problem === 'rejected') earlier.maybeSingle.mockRejectedValueOnce(new Error('offline'));
      let stages=0;
      let queries=0;
      from.mockImplementation((table:string) => {
        if (table==='rooms') return ++stages===1 ? linked : earlier;
        const current = {id:'current',patient_id:'patient-1',assignment_id:'mine',room_id:3,
          override_scope:'assignment',test_name:'Sodium',value:134,source_order_id:'ordered'};
        return readableBuilder({data:++queries===3 ? [current] : [],error:null});
      });
      const result = await emrApi.listLabResults('patient-1','mine',3,incomplete);
      expect(incomplete).toHaveBeenCalledOnce();
      expect(result.map(r=>r.id)).toEqual(['current']);
    },
  );

  it('reports a failed lab query while keeping a successful order query', async () => {
    rpc.mockResolvedValue({data:null,error:null});
    const error = vi.fn();
    const failed = readableBuilder({data:null,error:null});
    failed.then = () => { throw new Error('history timeout'); };
    from.mockReturnValueOnce(failed).mockReturnValueOnce(readableBuilder({data:[
      {id:'order-result',patient_id:'patient-1',assignment_id:'mine',override_scope:'assignment',test_name:'K',value:4.2}
    ],error:null}));
    const labs=await emrApi.listLabResults('patient-1','mine',null,error);
    expect(error).toHaveBeenCalledOnce();
    expect(labs.map(l=>l.id)).toEqual(['order-result']);
  });

  it('uses the pinned opening lab history alongside the attempt results and retains the baseline for older attempts', async () => {
    const shared = {
      id: 'old-shared', patient_id: 'patient-1', override_scope: 'baseline', test_name: 'Hemoglobin',
      value: 12.2, unit: 'g/dL', collection_time: '2000-01-01T00:00:00Z', status: 'Normal',
    };
    const ordered = {
      id: 'real-order-result', patient_id: 'patient-1', assignment_id: 'new-attempt',
      room_id: 3, override_scope: 'assignment', test_name: 'Hemoglobin', source_order_id: 'order-1',
      value: 8.4, unit: 'g/dL', collection_time: '2026-12-09T13:01:00Z', status: 'Abnormal',
    };
    from.mockImplementation((table: string) => table === 'rooms'
      ? builder({ data: { continues_from: null }, error: null })
      : readableBuilder({ data: [shared, ordered], error: null }));
    rpc.mockImplementation(async (_name: string, args: { p_assignment_id: string }) => ({
      data: args.p_assignment_id === 'new-attempt' ? {
        revision: 'revision', patientId: 'patient-1', sets: [{
          id: 'postpartum', timeLabel: 'Prior postpartum sample',
          results: [{ id: 'hemoglobin', testName: 'Hemoglobin', value: '9.8', unit: 'g/dL' }],
        }],
      } : null, error: null,
    }));

    const fresh = await emrApi.listLabResults('patient-1', 'new-attempt', 3);
    expect(fresh).toEqual(expect.arrayContaining([
      expect.objectContaining({ openingLab: true, value: 9.8, baselineTimeLabel: 'Prior postpartum sample' }),
      expect.objectContaining({ id: 'real-order-result', sourceOrderId: 'order-1', value: 8.4 }),
    ]));
    expect(fresh.some((lab) => lab.id === 'old-shared')).toBe(false);
    const old = await emrApi.listLabResults('patient-1', 'prior-attempt', 3);
    expect(old.map((lab) => lab.id)).toContain('old-shared');
    expect(old.some((lab) => lab.openingLab || lab.id === 'real-order-result')).toBe(false);
  });

  it('reports an opening lab read failure and keeps only independently read results', async () => {
    const baseline = {
      id: 'old-baseline', patient_id: 'patient-1', override_scope: 'baseline', test_name: 'Lactate',
      value: 3, unit: 'mmol/L', status: 'Abnormal', collection_time: '2000-01-01T00:00:00Z',
    };
    const ordered = {
      ...baseline, id: 'ordered-result', override_scope: 'assignment', assignment_id: 'attempt',
      room_id: 3, source_order_id: 'order-1', collection_time: '2026-12-09T15:00:00Z',
    };
    from.mockImplementation((table: string) => table === 'rooms'
      ? builder({ data: { continues_from: null }, error: null })
      : readableBuilder({ data: [baseline, ordered], error: null }));
    const onReadError = vi.fn();
    rpc.mockResolvedValue({ data: null, error: { code: '57014', message: 'statement canceled' } });

    const failed = await emrApi.listLabResults('patient-1', 'attempt', 3, onReadError);
    expect(onReadError).toHaveBeenCalledOnce();
    expect(failed.map(({ id }) => id)).toContain('ordered-result');
    expect(failed.map(({ id }) => id)).not.toContain('old-baseline');
    await expect(emrApi.getOpeningLabHistory('patient-1', 3)).rejects.toThrow('Could not load opening lab history.');

    onReadError.mockClear();
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'RPC missing on the older server' } });
    const previousSchema = await emrApi.listLabResults('patient-1', 'attempt', 3, onReadError);
    expect(previousSchema.map(({ id }) => id)).toContain('old-baseline');
    expect(onReadError).not.toHaveBeenCalled();
  });

  it('returns the complete persisted order instead of the optimistic draft', async () => {
    from.mockReturnValue(builder({ data: orderRow(), error: null }));

    const saved = await emrApi.addOrder(draftOrder);

    expect(saved).toMatchObject({ id: 'server-order-id', recordVersion: 2 });
    expect(saved?.id).not.toBe(draftOrder.id);
  });

  it('returns the complete persisted note instead of the optimistic draft', async () => {
    from.mockReturnValue(builder({ data: noteRow(), error: null }));

    const saved = await emrApi.addClinicalNote({
      id: 'optimistic-note-id',
      patientId: 'patient-1',
      roomId: 3,
      overrideScope: 'room',
      type: 'Progress',
      title: 'Draft note',
      content: 'Draft content',
      author: 'Nurse',
      signed: false,
    });

    expect(saved).toMatchObject({ id: 'server-note-id', recordVersion: 2 });
    expect(saved?.id).not.toBe('optimistic-note-id');
  });

  it('returns the current row when compare-and-swap finds a stale version', async () => {
    from
      .mockReturnValueOnce(builder({ data: null, error: null }))
      .mockReturnValueOnce(builder({ data: orderRow({ status: 'Completed', record_version: 4 }), error: null }));

    const result = await emrApi.updateOrder('server-order-id', { status: 'Discontinued' }, 3);

    expect(result).toEqual({
      conflict: true,
      expectedVersion: 3,
      current: expect.objectContaining({ status: 'Completed', recordVersion: 4 }),
    });
  });

  it('does not stamp a read time on historical or result-only labs', async () => {
    from.mockImplementation(() => readableBuilder({ data: [
      { id:'a', patient_id:'p', override_scope:'baseline', test_name:'Hgb', value:12, collection_time:null, result_time:null },
      { id:'b', patient_id:'p', override_scope:'baseline', test_name:'K', value:4, collection_time:null, result_time:'2026-11-01T13:00:00Z' },
    ], error:null }));
    const readings = await emrApi.listLabResults('p');
    expect(readings).toHaveLength(2);
    expect(readings.every(row => row.collectionTime === undefined)).toBe(true);
    expect(readings.find(row => row.id === 'b')?.resultTime).toBe('2026-11-01T13:00:00Z');
  });

  it('reads baseline, room, and active-assignment labs without mixing other sessions', async () => {
    const lab = (overrides: Partial<Record<string, unknown>> = {}) => ({
      id: 'baseline-lab',
      patient_id: 'patient-1',
      assignment_id: null,
      room_id: null,
      override_scope: 'baseline',
      test_name: 'AST',
      value: 1200,
      unit: 'U/L',
      reference_range: '10-40',
      status: 'Critical',
      collection_time: '2000-01-01T00:00:00.000Z',
      result_time: '2000-01-01T00:00:00.000Z',
      ordered_by: 'Admission',
      created_at: null,
      deleted_at: null,
      ...overrides,
    });
    let labQuery = 0;
    from.mockImplementation((table: string) => {
      if (table === 'rooms') return builder({ data: { continues_from: null }, error: null });
      labQuery += 1;
      if (labQuery === 1) return readableBuilder({ data: [lab()], error: null });
      if (labQuery === 2) return readableBuilder({ data: [lab({ id: 'room-lab', room_id: 3, override_scope: 'room', test_name: 'INR', value: 1.8 })], error: null });
      return readableBuilder({ data: [lab({ id: 'active-lab', assignment_id: 'assignment-1', room_id: 3, override_scope: 'assignment', test_name: 'Ammonia', value: 125 })], error: null });
    });

    const labs = await emrApi.listLabResults('patient-1', 'assignment-1', 3);

    expect(labs).toHaveLength(3);
    expect(new Set(labs.map((entry) => entry.id))).toEqual(new Set(['active-lab', 'room-lab', 'baseline-lab']));
  });

  it('persists coded lab values without coercing them to zero or null-only results', async () => {
    const insert = vi.fn(async () => ({ error: null }));
    from.mockReturnValue({ insert });

    await emrApi.addLabResults([
      {
        id: 'coded-lab',
        patientId: 'patient-1',
        assignmentId: 'assignment-1',
        roomId: 3,
        overrideScope: 'assignment',
        testName: 'ABO/Rh',
        value: 'O positive',
        valueType: 'coded',
        unit: '',
        referenceRange: '',
        status: 'Normal',
        collectionTime: '2026-10-02T21:00:00.000Z',
        orderedBy: 'Nurse',
      },
    ], 3);

    expect(insert).toHaveBeenCalledWith([
      expect.objectContaining({ value: null, text_value: 'O positive', value_type: 'coded' }),
    ]);
  });

  it('writes a new authored baseline set at its own time without rewriting older sets', async () => {
    const old = {
      id: 'old-lab',
      test_name: 'Sodium',
      collection_time: '2026-10-01T12:00:00.000Z',
      result_time: '2026-10-01T12:00:00.000Z',
      baseline_set_id: 'admission-day-1',
    };
    const selectChain = readableBuilder({ data: [old], error: null });
    const insert = vi.fn(async () => ({ error: null }));
    from
      .mockReturnValueOnce(selectChain)
      .mockReturnValueOnce({ insert });

    const result = await emrApi.addLabResults([{
      id: 'new-lab',
      patientId: 'patient-1',
      overrideScope: 'baseline',
      testName: 'Sodium',
      value: 140,
      unit: 'mmol/L',
      referenceRange: '135-145',
      status: 'Normal',
      collectionTime: '2026-10-02T12:00:00.000Z',
      resultTime: '2026-10-02T12:00:00.000Z',
      orderedBy: 'Super Admin',
      baselineSetId: 'admission-day-2',
    }], null);

    expect(result).toEqual({ ok: true });
    expect(insert).toHaveBeenCalledWith([
      expect.objectContaining({
        test_name: 'Sodium',
        collection_time: '2026-10-02T12:00:00.000Z',
        baseline_set_id: 'admission-day-2',
      }),
    ]);
  });

  it('authorizes a shared-stage assignment even when the room has another primary school', async () => {
    const assignmentQuery = builder({
      data: {
        id: 'assignment-1',
        room_id: 20,
        student_id: 'student-1',
        school_id: 'school-b',
        status: 'in_progress',
        case_key_version: 'room-20-mar-v1',
      },
      error: null,
    });
    const roomQuery = builder({
      data: { id: 20, patient_id: 'patient-20', school_id: 'school-a' },
      error: null,
    });
    from.mockReturnValueOnce(assignmentQuery).mockReturnValueOnce(roomQuery);

    const scope = await emrApi.getMarAssignmentContext(
      'assignment-1',
      'school-admin-1',
      'school_admin',
      'school-b',
      20,
    );

    expect(scope).toMatchObject({
      assignmentId: 'assignment-1',
      roomId: 20,
      patientId: 'patient-20',
      schoolId: 'school-b',
      caseVersion: 'room-20-mar-v1',
    });
    expect(assignmentQuery.eq).toHaveBeenCalledWith('school_id', 'school-b');
  });

  it('does not reinterpret a legacy scenario version as an MAR snapshot key', async () => {
    from
      .mockReturnValueOnce(builder({
        data: {
          id: 'assignment-old',
          room_id: 20,
          student_id: 'student-1',
          school_id: 'school-b',
          status: 'completed',
          case_key_version: null,
          scenario_baseline_version: 6,
        },
        error: null,
      }))
      .mockReturnValueOnce(builder({
        data: { id: 20, patient_id: 'patient-20', school_id: 'school-a' },
        error: null,
      }));

    const scope = await emrApi.getMarAssignmentContext(
      'assignment-old',
      'student-1',
      'student',
      'school-b',
      20,
    );

    expect(scope?.caseVersion).toBeNull();
  });
});

it('rejects broken history before the learner table can hide baseline data or render partial rows', async () => {
  const sample = { id: 'admission', hoursPrior: 12, results: [{ id: 'lab', testName: 'Test', value: '4' }] };
  for (const sets of [[], [null], [sample, sample], [{...sample, hoursPrior: -1}], [{...sample, results: []}],
    [{...sample, results: [{...sample.results[0], value: null}]}],
    [{...sample, results: [...sample.results, {...sample.results[0], id: 'copy', testName:' Test '}]}]]) {
    rpc.mockResolvedValueOnce({data: {patientId:'p', revision:'v', sets},error:null});
    await expect(emrApi.getOpeningLabHistory('p',3)).rejects.toThrow('Could not verify opening lab history.');
  }
});

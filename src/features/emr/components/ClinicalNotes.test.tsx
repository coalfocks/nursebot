import { OpeningHistoryAndPhysicalEditor } from './OpeningHistoryAndPhysicalEditor';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicalNote, Patient } from '../lib/types';
import { emrApi } from '../lib/api';
import { parseHistory } from '../lib/chartHistory';
import { ClinicalNotes } from './ClinicalNotes';

const { listChartNotes, saveRoomOpeningNurseNote, publishOpeningHistoryAndPhysical, auth } = vi.hoisted(() => ({
  listChartNotes: vi.fn(), saveRoomOpeningNurseNote: vi.fn(),
  publishOpeningHistoryAndPhysical: vi.fn(),
  auth: { profile: { role: 'student' } },
}));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));

vi.mock('../lib/aiNotes', () => ({
  generateClinicalNote: async () => 'Initial progress entry',
  formatNoteForDisplay: (text: string) => text,
}));

vi.mock('../lib/api', () => ({
  emrApi: {
    listChartNotes,
    saveRoomOpeningNurseNote,
    publishOpeningHistoryAndPhysical,
    addClinicalNote: vi.fn(),
    updateClinicalNote: vi.fn(),
    deleteClinicalNote: vi.fn(),
  },
}));

vi.mock('../../../lib/supabase', () => ({
  supabase: { from: vi.fn() },
}));

const patient = (id: string): Patient => ({
  id,
  schoolId: 'school-1',
  roomId: null,
  firstName: id,
  lastName: 'Patient',
  mrn: `MRN-${id}`,
  dateOfBirth: '1990-01-01',
  gender: 'Other',
  allergies: [],
  codeStatus: undefined,
});

const note = (id: string): ClinicalNote => ({
  id: `note-${id}`,
  patientId: id,
  type: 'Progress',
  title: `${id} note`,
  content: `${id} content`,
  author: 'Nurse',
  signed: false,
});

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

describe('ClinicalNotes patient request identity', () => {
  beforeEach(() => {
    listChartNotes.mockReset();
  });

  it('keeps patient B visible when patient A resolves late', async () => {
    const patientA = deferred<ClinicalNote[]>();
    const patientB = deferred<ClinicalNote[]>();
    listChartNotes.mockReturnValueOnce(patientA.promise).mockReturnValueOnce(patientB.promise);

    const { rerender } = render(<ClinicalNotes patient={patient('A')} />);
    rerender(<ClinicalNotes patient={patient('B')} />);

    await act(async () => {
      patientB.resolve([note('B')]);
      await patientB.promise;
    });
    expect(await screen.findByRole('heading',{name:'B note'})).toBeInTheDocument();

    await act(async () => {
      patientA.resolve([note('A')]);
      await patientA.promise;
    });
    await waitFor(() => expect(screen.queryByText('A note')).not.toBeInTheDocument());
    expect(screen.getByText('B content')).toBeInTheDocument();
    expect(listChartNotes).toHaveBeenNthCalledWith(1, 'A', undefined, null, true, expect.any(Function));
    expect(listChartNotes).toHaveBeenNthCalledWith(2, 'B', undefined, null, true, expect.any(Function));
  });
});

it('keeps progress note creation and edits in the chart without the retired survey', async () => {
  const previousRole = auth.profile.role;
  auth.profile.role = 'super_admin';
  try {
    listChartNotes.mockResolvedValueOnce([]);
    const saved = { ...note('A'), assignmentId: 'a-1', content: 'Initial progress entry' };
    vi.mocked(emrApi.addClinicalNote).mockResolvedValueOnce(saved);
    vi.mocked(emrApi.updateClinicalNote).mockResolvedValueOnce({ ...saved, content: 'Edited progress entry' });
    render(<ClinicalNotes patient={patient('A')} assignmentId="a-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Generate AI Note' }));
    fireEvent.change(screen.getByPlaceholderText(/Describe the case/), { target: { value: 'Example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Progress Note' }));
    const edit = await screen.findByRole('button', { name: 'Edit' });
    expect(screen.getByText('Initial progress entry')).toBeVisible();
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.queryByRole('button', { name: /Test Qualtrics/i })).toBeNull();
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'Edited progress entry' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('button', { name: 'Edit' });
    expect(screen.getByText('Edited progress entry')).toBeVisible();
    expect(document.querySelector('iframe')).toBeNull();
  } finally {
    auth.profile.role = previousRole;
  }
});

const openEditor = async () => {
  const open = await screen.findByRole('button', { name: 'Opening nurse note' });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
};

describe('opening nurse note authoring', () => {
  const room = { ...patient('chart'), roomId: 12, room: 'Day 2' };
  const openingNote = {
    ...note('chart'), id: 'saved-room-opening-note', type: 'Nurse' as const, signed: true,
    openingNurseNote: true, title: 'Opening assessment', content: 'Reviewed the overnight course.',
  };

  beforeEach(() => {
    auth.profile.role = 'super_admin';
    listChartNotes.mockReset().mockResolvedValue([]);
    saveRoomOpeningNurseNote.mockReset().mockResolvedValue({ status: 'saved', note: openingNote });
  });

  it('keeps the draft until the saved revision has been confirmed by a second read', async () => {
    render(<ClinicalNotes patient={room} forceBaseline />);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Opening note title'), { target: { value: openingNote.title } });
    fireEvent.change(screen.getByLabelText('Opening note content'), { target: { value: openingNote.content } });
    fireEvent.click(screen.getByRole('button', { name: 'Save opening note' }));
    await waitFor(() => expect(listChartNotes).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert')).toHaveTextContent(/could not verify/i);
    expect(screen.getByLabelText('Opening note content')).toHaveValue(openingNote.content);
    expect(screen.getByRole('tab', { name: 'Nurse (0)' })).toBeVisible();
  });

  it('makes a failed read distinct from an empty chart and enables recovery', async () => {
    listChartNotes.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce([openingNote]);
    render(<ClinicalNotes patient={room} forceBaseline />);
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load/i);
    expect(screen.queryByText('No notes yet.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Opening nurse note' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Opening H&P' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', {name: 'Retry notes'}));
    expect(await screen.findByText(openingNote.content)).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('saves opening text against the selected room and shows the persisted note', async () => {
    listChartNotes.mockResolvedValueOnce([]).mockResolvedValue([openingNote]);
    render(<ClinicalNotes patient={room} forceBaseline />);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Opening note title'), { target: { value: openingNote.title } });
    fireEvent.change(screen.getByLabelText('Opening note content'), { target: { value: openingNote.content } });
    fireEvent.click(screen.getByRole('button', { name: 'Save opening note' }));

    await waitFor(() => expect(saveRoomOpeningNurseNote).toHaveBeenCalledExactlyOnceWith(12, room.id, {
      title: openingNote.title, content: openingNote.content, expectedId: undefined,
    }));
    expect(await screen.findByRole('heading',{name:openingNote.title})).toBeInTheDocument();
    expect(screen.getByText(openingNote.content)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Nurse (1)' })).toBeInTheDocument();
  });

  it('shows the captured note to a learner and leaves its authoring controls out of the attempt', async () => {
    auth.profile.role = 'student';
    listChartNotes.mockResolvedValue([openingNote]);
    render(<ClinicalNotes patient={room} assignmentId="assigned-day-2" />);
    expect(await screen.findByText(openingNote.content)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Opening nurse note' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });

  it('discards an unsaved opening note when the admin switches to another stage', async () => {
    const view = render(<ClinicalNotes patient={room} forceBaseline />);
    await openEditor();
    fireEvent.change(screen.getByLabelText('Opening note content'), { target: { value: 'First stage only' } });
    view.rerender(<ClinicalNotes patient={{ ...room, roomId: 13, room: 'Day 3' }} forceBaseline />);
    await openEditor();
    expect(screen.getByLabelText('Opening note content')).toHaveValue('');
    expect(saveRoomOpeningNurseNote).not.toHaveBeenCalled();
  });
});

describe('opening H&P for future attempts', () => {
  beforeEach(() => {
    auth.profile.role = 'super_admin';
    listChartNotes.mockReset();
    publishOpeningHistoryAndPhysical.mockReset();
  });

  it('retains an unsaved H&P when specialty metadata arrives but discards it on a real stage change', async () => {
    const chart = { ...patient('stage'), roomId: 63, room: '05 A' };
    listChartNotes.mockResolvedValue([]);
    const {rerender} = render(<ClinicalNotes patient={chart} forceBaseline />);
    const edit = screen.getByRole('button', {name:'Opening H&P'});
    await waitFor(()=>expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText('H&P content'), {target:{value:'Stage A draft only'}});
    rerender(<ClinicalNotes patient={chart} forceBaseline isObgynRoom />);
    expect(screen.getByLabelText('H&P content')).toHaveValue('Stage A draft only');
    rerender(<ClinicalNotes patient={{...chart,room:'05 B',roomId:64}} forceBaseline isObgynRoom />);
    await waitFor(()=>expect(screen.getByRole('button',{name:'Opening H&P'})).toBeEnabled());
    expect(screen.queryByLabelText('H&P content')).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Opening H&P'}));
    expect(screen.getByLabelText('H&P content')).toHaveValue('');
    expect(publishOpeningHistoryAndPhysical).not.toHaveBeenCalled();
  });

  it('keeps a saved admission visible and prevents a second opening H&P', async () => {
    const chart = { ...patient('chart-with-hp'), roomId: 10, room: '10' };
    listChartNotes.mockResolvedValue([{...note(chart.id), type:'H&P', title:'Admission assessment', signed:true}]);
    render(<ClinicalNotes patient={chart} forceBaseline />);
    await screen.findByRole('tab',{name:'H&P (1)'});
    expect(screen.queryByRole('button',{name:'Opening H&P'})).toBeNull();
    expect(publishOpeningHistoryAndPhysical).not.toHaveBeenCalled();
  });

  it('publishes a new Room 507 H&P and retains the separate Progress note', async () => {
    const chart = { ...patient('507-chart'), roomId: 63, room: '507' };
    const progress = { ...note(chart.id), title: 'Surgery Progress' };
    const hp = {
      ...note(chart.id), id: 'new-hp', type: 'H&P', title: 'Pretransfusion history and physical',
      content: 'Original pretransfusion assessment.', openingHistoryAndPhysical: { revision: 'first-revision' },
    };
    listChartNotes.mockResolvedValueOnce([progress]).mockResolvedValue([hp, progress]);
    publishOpeningHistoryAndPhysical.mockResolvedValue({ status: 'saved', note: hp });
    render(<ClinicalNotes patient={chart} forceBaseline />);
    await screen.findByRole('heading',{name:progress.title});
    fireEvent.click(screen.getByRole('button', { name: 'Opening H&P' }));
    fireEvent.change(screen.getByLabelText('H&P title'), { target: { value: hp.title } });
    fireEvent.change(screen.getByLabelText('H&P content'), { target: { value: hp.content } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish opening H&P' }));
    expect(await screen.findByRole('heading',{name:hp.title})).toBeVisible();
    expect(screen.getByRole('tab', { name: 'Progress (1)' })).toBeInTheDocument();
    expect(publishOpeningHistoryAndPhysical).toHaveBeenCalledExactlyOnceWith(63, chart.id, {
      title: hp.title, content: hp.content,
    }, undefined);
  });

  it('retains the H&P draft if the revision is correct but the saved body differs', async () => {
    const chart = { ...patient('507'), roomId: 63, room: '507' };
    const hp = { ...note(chart.id), type: 'H&P', title: 'Opening assessment', content: 'Pretransfusion assessment.',
      openingHistoryAndPhysical: { revision: 'first-revision' } };
    listChartNotes.mockResolvedValueOnce([]).mockResolvedValue([{ ...hp, content: 'Wrong body' }]);
    publishOpeningHistoryAndPhysical.mockResolvedValue({ status: 'saved', note: hp });
    render(<ClinicalNotes patient={chart} forceBaseline />);
    const edit = screen.getByRole('button', { name: 'Opening H&P' });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    fireEvent.change(screen.getByLabelText('H&P title'), { target: { value: hp.title } });
    fireEvent.change(screen.getByLabelText('H&P content'), { target: { value: hp.content } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish opening H&P' }));
    expect(await screen.findByText(/Could not verify the published opening H&P/)).toBeVisible();
    expect(screen.getByLabelText('H&P content')).toHaveValue(hp.content);
  });

  it('distinguishes evaluations with the same title and offers only eligible sources', async () => {
    const chart = { ...patient('chart'), roomId: 46, room: 'ED 21' };
    const source = {
      ...note(chart.id), id: 'evaluation-one', title: 'ED Evaluation', recordVersion: 4,
      overrideScope: 'baseline' as const, timestamp: '2026-02-12T10:34:00Z',
    };
    const scoped = { ...source, id: 'evaluation-two', roomId: 46, overrideScope: 'room', recordVersion: 5 };
    listChartNotes.mockResolvedValue([
      source, scoped,
      { ...source, id: 'other-patient', patientId: 'elsewhere' },
      { ...source, id: 'assignment', overrideScope: 'assignment' },
      { ...source, id: 'wrong-room', roomId: 47 },
      { ...source, id: 'wrong-scope', roomId: 46 },
      { ...source, id: 'not-room-scoped', overrideScope: 'room' },
      { ...source, id: 'signed', signed: true },
      { ...source, id: 'empty', content: ' ' },
      ...[null, undefined, -1, 0, 2.1].map((recordVersion, i) => ({ ...source, id: 'bad-' + i, recordVersion })),
    ]);
    render(<ClinicalNotes patient={{ ...chart, admissionDate:'2026-02-12T09:00:00Z' }} forceBaseline />);
    const edit = screen.getByRole('button', { name: 'Opening H&P' });
    await waitFor(() => expect(edit).toBeEnabled());
    fireEvent.click(edit);
    const picker = screen.getByLabelText('H&P source') as HTMLSelectElement;
    expect(Array.from(picker.options, option => option.value)).toEqual(['', source.id, scoped.id]);
    expect(picker.options[1]).toHaveTextContent('ED Evaluation · Chart · v4');
    expect(picker.options[2]).toHaveTextContent('ED Evaluation · ED 21 · v5 · Admission +1h 34m');
    fireEvent.change(picker, { target: { value: scoped.id } });
    const review = screen.getByRole('region', { name: 'Selected evaluation' });
    expect(review).toHaveTextContent('Version 5');
    expect(review).toHaveTextContent('Written · Admission +1h 34m');
    expect(review).toHaveTextContent(scoped.id);
    expect(review.textContent).not.toMatch(/\d{4}-\d\d-\d\d|\d+\/\d+\/\d{4}/);
    expect(review).toHaveTextContent('Unsigned');
    expect(review).toHaveTextContent(source.content);
  });

  it('separates evaluations that share a title, scope, record version and timestamp', () => {
    const first = { ...note('chart'), title: 'ED Evaluation', id: 'eval-00000001', recordVersion: 3 };
    const second = { ...first, content: 'Independent evaluation', id: 'eval-00000002' };
    const onPublish = vi.fn();
    render(<OpeningHistoryAndPhysicalEditor roomLabel="ED 21" saving={false} onPublish={onPublish}
      sourceNotes={[first, second]} onCancel={vi.fn()} />);
    const picker = screen.getByLabelText('H&P source') as HTMLSelectElement;
    expect(picker.options[1].textContent).not.toEqual(picker.options[2].textContent);
    fireEvent.change(picker, { target: { value: second.id } });
    expect(screen.getByRole('region', { name: 'Selected evaluation' })).toHaveTextContent(second.content);
    fireEvent.click(screen.getByRole('button', { name: 'Publish opening H&P' }));
    expect(onPublish).toHaveBeenCalledExactlyOnceWith({ sourceNoteId: second.id, sourceRecordVersion: 3 }, undefined);
  });

  it.each(['school_admin', 'student'])('keeps source metadata out of the %s reader', async role => {
    auth.profile.role = role;
    const chart = { ...patient('chart'), roomId: 46, room: 'ED 21' };
    const source = { ...note(chart.id), id: 'private-source-id', title: 'ED Evaluation', type: 'H&P',
      openingHistoryAndPhysical: { revision: 'revision-1', sourceNoteId: 'private-source-id' }, recordVersion: 4 };
    listChartNotes.mockResolvedValue([source]);
    render(<ClinicalNotes patient={chart} forceBaseline />);
    await screen.findByRole('tab', { name: 'H&P (1)' });
    expect(screen.queryByRole('button', {name: 'Opening H&P'})).toBeNull();
    expect(screen.queryByLabelText('H&P source')).toBeNull();
    expect(screen.queryByText(/private-source-id|Version 4/)).toBeNull();
  });

  it('requires another selection if the evaluation changes while the editor is open', () => {
    const first = { ...note('chart'), id: 'same-id', title: 'ED Evaluation', recordVersion: 3 };
    const next = { ...first, content: 'Updated assessment', recordVersion: 4 };
    const onPublish = vi.fn();
    const editor = (notes: ClinicalNote[]) => (
      <OpeningHistoryAndPhysicalEditor roomLabel="ED 21" saving={false}
        sourceNotes={notes} onCancel={vi.fn()} onPublish={onPublish} />
    );
    const { rerender } = render(editor([first]));
    const pick = () => fireEvent.change(screen.getByLabelText('H&P source'), { target: { value: first.id } });
    const publish = screen.getByRole('button', { name: 'Publish opening H&P' });
    pick();
    rerender(editor([next]));
    expect(publish).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Select the evaluation again');
    fireEvent.click(publish);
    expect(onPublish).not.toHaveBeenCalled();
    pick();
    expect(screen.getByRole('region', { name: 'Selected evaluation' })).toHaveTextContent(next.content);
    fireEvent.click(publish);
    expect(onPublish).toHaveBeenCalledExactlyOnceWith({ sourceNoteId: next.id, sourceRecordVersion: 4 }, undefined);
  });

  it('keeps a surgery draft accessible after the selected source disappears', () => {
    const original = { ...note('507'), id: 'review', recordVersion: 2 };
    const onPublish = vi.fn();
    const editor = (notes: ClinicalNote[]) => (
      <OpeningHistoryAndPhysicalEditor roomLabel="507" saving={false} onPublish={onPublish}
        sourceNotes={notes} onCancel={vi.fn()} />
    );
    const { rerender } = render(editor([original]));
    fireEvent.change(screen.getByLabelText('H&P title'), { target: { value: 'Surgery assessment' } });
    fireEvent.change(screen.getByLabelText('H&P content'), { target: { value: 'Draft for review' } });
    fireEvent.change(screen.getByLabelText('H&P source'), { target: { value: original.id } });
    rerender(editor([]));
    const publish = screen.getByRole('button', { name: 'Publish opening H&P' });
    expect(publish).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Return to draft' }));
    expect(screen.getByLabelText('H&P content')).toHaveValue('Draft for review');
    fireEvent.click(publish);
    expect(onPublish).toHaveBeenCalledExactlyOnceWith({ title: 'Surgery assessment', content: 'Draft for review' }, undefined);
  });

  it('publishes the ED evaluation as H&P without a duplicate or a learner edit action', async () => {
    const chart = { ...patient('ed21-chart'), roomId: 46, room: 'ED 21' };
    const original = {
      ...note(chart.id), title: 'ED Evaluation', roomId: null, overrideScope: 'baseline' as const, recordVersion: 4,
    };
    const reclassified = {
      ...original, type: 'H&P', openingHistoryAndPhysical: { revision: 'first-revision', sourceNoteId: original.id },
    };
    listChartNotes.mockResolvedValueOnce([original]).mockResolvedValue([reclassified]);
    publishOpeningHistoryAndPhysical.mockResolvedValue({ status: 'saved', note: reclassified });
    const adminChart = render(<ClinicalNotes patient={chart} forceBaseline />);
    await screen.findByRole('heading',{name:original.title});
    fireEvent.click(screen.getByRole('button', { name: 'Opening H&P' }));
    fireEvent.change(screen.getByLabelText('H&P source'), { target: { value: original.id } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish opening H&P' }));
    expect(await screen.findByRole('tab', { name: 'H&P (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Progress (0)' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', {name:/ED Evaluation/})).toHaveLength(1);
    expect(publishOpeningHistoryAndPhysical).toHaveBeenCalledExactlyOnceWith(46, chart.id, {
      sourceNoteId: original.id, sourceRecordVersion: original.recordVersion,
    }, undefined);
    adminChart.unmount();

    auth.profile.role = 'student';
    render(<ClinicalNotes patient={chart} assignmentId="future-attempt" />);
    expect(await screen.findByText(original.content)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Opening H&P' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  });
});

describe('learner note navigation across linked stages', () => {
  beforeEach(() => {
    listChartNotes.mockReset();
    auth.profile.role = 'student';
  });
  const stage = { ...patient('stage'), roomId: 9 };
  const handoff = {
    ...note('stage'), signed:true, id:'assignment-chain:c:b', assignmentId:'c',
    title:'Prior stage B clinical context', author:'Prior stage B (authored case)', content:'Frozen B',
  };
  const select = (name: RegExp) => fireEvent.mouseDown(screen.getByRole('tab',{name}),{button:0});
  it('separates the prior handoff from the current progress note and resets to all notes on a stage change', async () => {
    listChartNotes.mockResolvedValueOnce([note('C'),handoff]).mockResolvedValueOnce([note('B')]);
    const {rerender}=render(<ClinicalNotes patient={stage} assignmentId="c" isObgynRoom />);
    expect(await screen.findByText('C content')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: /Prior stage B clinical context/ }));
    expect(screen.getByText('Frozen B')).toBeVisible();
    expect(screen.queryByText(/authored case/)).toBeNull();
    select(/Prior handoffs \(1\)/);
    expect(screen.getByText('Frozen B')).toBeVisible();
    expect(screen.queryByText('C content')).toBeNull();
    expect(screen.queryByRole('button',{name:/edit|delete/i})).toBeNull();
    select(/Progress \(1\)/);
    expect(screen.getByText('C content')).toBeVisible();
    expect(screen.queryByText('Frozen B')).toBeNull();
    select(/Prior handoffs/);
    rerender(<ClinicalNotes patient={stage} assignmentId="b" isObgynRoom />);
    expect(await screen.findByText('B content')).toBeVisible();
    expect(screen.queryByRole('tab',{name:/Prior handoffs/})).toBeNull();
    expect(screen.getByRole('tab',{name:/All Notes/})).toHaveAttribute('aria-selected','true');
  });
  it('gives an explicit empty state when there is no nursing note', async () => {
    listChartNotes.mockResolvedValueOnce([note('current')]);
    render(<ClinicalNotes patient={stage} assignmentId="b" />);
    await screen.findByText('current content');
    select(/Nurse \(0\)/);
    expect(screen.getByText('No nursing notes for this visit.')).toBeVisible();
  });
});

describe('Room delivery history', () => {
  beforeEach(() => {
    auth.profile.role = 'student';
    listChartNotes.mockReset().mockResolvedValue([]);
  });
  it('shows the existing room delivery note as read-only history with no false empty state', async () => {
    render(<ClinicalNotes patient={patient('A')} isObgynRoom roomDeliveryNote="  Transfer record  " />);
    expect(await screen.findByText('Transfer record')).toBeVisible();
    expect(screen.getByText('All Notes (1)')).toBeVisible();
    expect(screen.queryByText('No notes yet.')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
  it('keeps the 04 A postpartum transfer as one pending progress note for the learner', async () => {
    const title = 'Delivery and Postpartum Transfer — Day 0';
    listChartNotes.mockResolvedValue([
      { ...note('A'), id: 'admission', type: 'H&P', title: 'Obstetric Admission H&P — Active Labor', content: 'Admission history', signed: true },
      { ...note('A'), title, content: 'Existing transfer history' },
    ]);
    render(<ClinicalNotes patient={patient('A')} assignmentId="attempt-A" isObgynRoom roomDeliveryNote="" />);
    expect(await screen.findByText('Admission history')).toBeVisible();
    expect(screen.getByText('Signed')).toBeVisible();
    fireEvent.click(screen.getByRole('button', {name: /Delivery and Postpartum Transfer/}));
    expect(screen.getByRole('heading',{name:title})).toBeVisible();
    expect(screen.getAllByText('Existing transfer history')).toHaveLength(1);
    expect(screen.getByText('All Notes (2)')).toBeVisible();
    expect(screen.getByText('Pending')).toBeVisible();
    expect(screen.queryByText(/delivery note/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /^(edit|sign|delete)/i })).toBeNull();
  });
  it('leaves an antepartum chart without an empty delivery card', async () => {
    render(<ClinicalNotes patient={patient('A')} isObgynRoom roomDeliveryNote="  " />);
    expect(await screen.findByText('No notes yet.')).toBeVisible();
    expect(screen.queryByText(/delivery note/i)).toBeNull();
  });
  it('keeps an existing report just once when spacing differs', async () => {
    listChartNotes.mockResolvedValue([{...note('A'), title:'Delivery report', signed:true}]);
    render(<ClinicalNotes patient={patient('A')} isObgynRoom roomDeliveryNote={'A\n content'} />);
    expect(await screen.findByRole('heading',{name:'Delivery report'})).toBeVisible();
    expect(screen.getByText('All Notes (1)')).toBeVisible();
    expect(screen.queryByText('Delivery note')).toBeNull();
  });
  it('drops the last room’s content when leaving its scope', async () => {
    const {rerender}=render(<ClinicalNotes patient={patient('A')} isObgynRoom roomDeliveryNote="Transfer record" />);
    expect(await screen.findByText('Transfer record')).toBeVisible();
    rerender(<ClinicalNotes patient={patient('B')} roomDeliveryNote="Transfer record" />);
    expect(screen.queryByText('Transfer record')).toBeNull();
    expect(await screen.findByText('No notes yet.')).toBeVisible();
  });
});

describe('full-height note reader', () => {
  beforeEach(() => {
    listChartNotes.mockReset();
    auth.profile.role = 'student';
  });

  it('switches notes, preserves raw text and hides actions from learners', async () => {
    const content = 'Subjective\nPatient reports feeling better.\n\nPlan\n  Follow-up';
    listChartNotes.mockResolvedValueOnce([
      note('A'), { ...note('A'), id: 'second', title: 'Next note', content, type: 'Nurse' },
      { ...note('A'), id: 'other', title: 'Delivery note' },
    ]);
    render(<ClinicalNotes patient={patient('A')} />);
    await screen.findByText('A content');
    expect(screen.queryByText('Delivery note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Next note/ }));
    expect(screen.getByRole('region', { name: 'Note text' }).textContent).toBe(content);
    expect(screen.queryByText('A content')).toBeNull();
    expect(screen.queryByText('Edit')).toBeNull();
    expect(screen.queryByText('Sign')).toBeNull();
    expect(screen.queryByLabelText('Delete note')).toBeNull();
    fireEvent.click(screen.getByText('Back to chart'));
    expect(screen.getByRole('button', { name: /Next note/ })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Select a note'), { target: { value: 'note-A' } });
    expect(screen.getByText('A content')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Consult/ }), { button: 0 });
    expect(await screen.findByText('No consult notes for this visit.')).toBeInTheDocument();
  });

  it('keeps an authored postoperative day without inventing a clock or exposing an opening hint', async () => {
    const opening = { ...note('A'), type:'H&P', title:'Surgical evaluation · Postoperative day 1',
      openingHistoryAndPhysical:{revision:'today'}, timestamp:'2024-01-01T10:00:00Z' };
    listChartNotes.mockResolvedValueOnce([opening]);
    render(<ClinicalNotes patient={{...patient('A'),admissionDate:'2026-05-01T10:00:00Z'}} />);
    const row = await screen.findByRole('button',{name:/Postoperative day 1 Surgical evaluation/});
    fireEvent.click(row);
    expect(screen.getByRole('dialog')).toHaveTextContent('Postoperative day 1');
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/2024|2026|Time unavailable|Opening|Written/);
  });

  it('shows distinct written times in the list and expanded reader for the active attempt', async () => {
    const progress = {...note('A'), assignmentId:'a', timestamp:'2026-06-04T23:10:00Z'};
    listChartNotes.mockResolvedValueOnce([progress, {...progress,id:'next',timestamp:'2026-06-05T01:10:00Z'}]);
    render(<ClinicalNotes patient={patient('A')} assignmentId="a" attemptStartedAt="2026-06-04T23:00:00Z" />);
    expect(await screen.findByRole('button', {name:/Case start \+10m/})).toBeVisible();
    fireEvent.click(screen.getByRole('button', {name:/Case start \+2h 10m/}));
    expect(screen.getByRole('dialog')).toHaveTextContent('Written · Case start +2h 10m');
    expect(document.body.textContent).not.toContain('2026');
  });

  it('shows compact H&P paragraphs without rewriting the source or displaying the save date', async () => {
    const source = { ...note('A'), type:'H&P', timestamp:'2026-11-11T12:34:00Z',
      content:'HPI\r\n \r\nNo pain.\n\n\nExam\n\nAlert.' };
    listChartNotes.mockResolvedValueOnce([source]);
    render(<ClinicalNotes patient={patient('A')} />);
    fireEvent.click(await screen.findByRole('button', { name: /A note/ }));
    const body = screen.getByRole('region', {name:'Note text'});
    expect(body.textContent).toBe('HPI\nNo pain.\nExam\nAlert.');
    expect(body.querySelector('strong')?.textContent).toBe('HPI');
    expect(source.content).toContain('\n\n\n');
    expect(document.body.textContent).not.toContain('2026');
  });

  it('bounds type size, restores focus and clears the reader on assignment change', async () => {
    listChartNotes.mockResolvedValueOnce([note('A')]).mockResolvedValueOnce([note('B')]);
    const { rerender } = render(<ClinicalNotes patient={patient('A')} assignmentId="one" />);
    await screen.findByText('A content');
    expect(screen.getByRole('region', {name:'Note text'}).style.fontSize).toBe('0.875rem');
    const larger = screen.getByLabelText('Increase text size');
    for (let i = 0; i < 5; i++) fireEvent.click(larger);
    expect(larger).toBeDisabled();
    fireEvent.click(screen.getByText('Expand'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('A content');
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.getByText('Expand')).toHaveFocus();
    fireEvent.click(screen.getByText('Expand'));
    rerender(<ClinicalNotes patient={patient('A')} assignmentId="two" />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('A content')).toBeNull();
    expect(await screen.findByText('B content')).toBeInTheDocument();
  });

  it('protects signed notes and keeps the editor on the selected unsigned note', async () => {
    auth.profile.role = 'super_admin';
    listChartNotes.mockResolvedValueOnce([
      { ...note('A'), signed: true },
      { ...note('A'), id: 'draft', title: 'Draft note', assignmentId: 'one' },
    ]);
    render(<ClinicalNotes patient={patient('A')} assignmentId="one" />);
    await screen.findByText('A content');
    expect(screen.queryByText('Edit')).toBeNull();
    expect(screen.queryByLabelText('Delete note')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Draft note/ }));
    fireEvent.click(screen.getByText('Back to chart'));
    expect(screen.getByText('Sign')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Edit'));
    expect(screen.getByLabelText('Content')).toHaveValue('A content');
    expect(screen.getByLabelText('Select a note')).toBeDisabled();
    expect(screen.getByRole('tab', { name: /Nurse/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Content'), { target: { value: 'Proposed edit' } });
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByText('A content')).toBeInTheDocument();
    expect(screen.getByLabelText('Select a note')).toBeEnabled();
  });
});

describe('combined room and assignment records', () => {
  const current = { ...note('C'), id: 'progress', signed: true, assignmentId: 'stageC' };
  const opening = { ...note('C'), id: 'opening', type:'Nurse', title:'Nursing assessment',
    content:'Patient resting.', openingNurseNote:true, signed:false } as const;
  const prior = (stage:string) => ({
    ...current, id:'assignment-chain:stageC:'+stage, author:'Prior stage '+stage+' (authored case)',
    title:'Prior stage '+stage+' clinical context', content:'Frozen chart '+stage,
  });
  beforeEach(() => {
    auth.profile.role = 'student';
    listChartNotes.mockReset();
  });
  it('keeps the two prior stages separate from current progress and isolated from a delivery record', async () => {
    listChartNotes.mockResolvedValueOnce([current,opening,prior('B'),prior('A')]);
    render(<ClinicalNotes patient={patient('C')} assignmentId="stageC" isObgynRoom roomDeliveryNote="Charted delivery" />);
    await screen.findByText('C content');
    for (const name of ['All Notes (5)','Prior handoffs (2)','Nurse (1)','Progress (1)']) {
      expect(screen.getByRole('tab',{name})).toBeInTheDocument();
    }
    expect(screen.queryByText(/authored case/)).toBeNull();
    fireEvent.change(screen.getByLabelText('Select a note'),{target:{ value: 'opening' }});
    expect(screen.queryByText('Opening note')).toBeNull();
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Nurse Althea');
    expect(screen.getByText('Patient resting.')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:/Delivery note/}));
    expect(screen.getByText('Charted delivery')).toBeVisible();
    expect(screen.getByText('Read only')).toBeVisible();
    expect(screen.queryByText(/^(Signed|Pending)$/)).toBeNull();
    fireEvent.click(screen.getByText('Back to chart'));
    fireEvent.mouseDown(screen.getByRole('tab',{name:'Prior handoffs (2)'}), {button:0});
    expect(screen.getByText('Frozen chart B')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:/Prior stage A/}));
    expect(screen.getByRole('dialog')).toHaveTextContent('Frozen chart A');
    expect(screen.queryByText('C content')).toBeNull();
    fireEvent.click(screen.getByText('Back to chart'));
    expect(screen.getByText('Frozen chart A')).toBeVisible();
    expect(screen.queryByText('Charted delivery')).toBeNull();
  });

  it('prevents generic actions on an opening nursing note or a room-only delivery report', async () => {
    auth.profile.role='super_admin';
    listChartNotes.mockResolvedValueOnce([opening]);
    render(<ClinicalNotes patient={{...patient('C'),roomId:9}} forceBaseline isObgynRoom roomDeliveryNote="Transfer text" />);
    await screen.findByText('Patient resting.');
    expect(screen.getByRole('button',{name:'Opening nurse note'})).toBeEnabled();
    expect(screen.queryByRole('button',{name:/^(Edit|Sign|Delete note)$/})).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:/Delivery note/}));
    expect(screen.getByText('Transfer text')).toBeVisible();
    expect(screen.queryByRole('button',{name:/^(Edit|Sign|Delete note)$/})).toBeNull();
  });

  it('keeps partial results readable without claiming the missing sections are empty', async () => {
    listChartNotes.mockImplementationOnce(async (_p,_a,_r,_prior,failed) => {
      failed();
      return [current];
    });
    render(<ClinicalNotes patient={patient('C')} assignmentId="stageC" />);
    expect(await screen.findByText('C content')).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('incomplete');
    fireEvent.mouseDown(screen.getByRole('tab',{name:/Nurse/}),{button:0});
    expect(screen.queryByText(/No nursing notes/)).toBeNull();
    expect(screen.getByRole('button',{name:'Retry notes'})).toBeEnabled();
  });
});

describe('Earlier entries on existing nursing assessments', () => {
  const chart={...patient('chart'),roomId:47,room:'203'};
  const source={...note(chart.id),type:'Nurse',overrideScope:'baseline',recordVersion:7,signed:true,
    id:'original',title:'Ward assessment',content:'Nursing assessment on admission.'};
  const earlier={discipline:'Nursing',phase:'ED',title:'Oxygen check',content:'Example prior measurement.',planned:false};
  const group={...source,id:'snapshot',openingNurseNote:true,nurseSource:{id:'original',version:7},
    openingHistory:[earlier],title:'',content:'',overrideScope:'room',roomId:47};
  beforeEach(()=>{
    auth.profile.role='super_admin';
    listChartNotes.mockReset();saveRoomOpeningNurseNote.mockReset();
  });
  it('shows the relative nursing source time in the picker and preview without using the learner clock',async()=>{
    listChartNotes.mockResolvedValue([{...source,timestamp:'2026-08-10T11:45:00Z'}]);
    render(<ClinicalNotes patient={{...chart,admissionDate:'2026-08-10T10:30:00Z'}} forceBaseline/>);
    fireEvent.click(await screen.findByRole('button',{name:'Add chart entries'}));
    const picker=screen.getByLabelText('Existing nursing note') as HTMLSelectElement;
    expect(picker.options[1]).toHaveTextContent('Admission +1h 15m');
    fireEvent.change(picker,{target:{value:source.id}});
    expect(screen.getAllByText('Written · Admission +1h 15m')).toHaveLength(2);
    expect(document.body.textContent).not.toContain('2026');
  });
  it('warns about changed sources and requires an explicit review of the current assessment',async()=>{
    listChartNotes.mockResolvedValue([{...source,recordVersion:8},group]);
    render(<ClinicalNotes patient={chart} forceBaseline/>);
    await screen.findByText(/Chart entries are on hold/);
    expect(screen.queryByText(earlier.title)).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'Edit chart entries'}));
    const submit=screen.getByRole('button',{name:'Save chart entries'});
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Existing nursing note'),{target:{value:source.id}});
    expect(submit).toBeEnabled();
    saveRoomOpeningNurseNote.mockResolvedValue({status:'conflict'});
    fireEvent.click(submit);
    await screen.findByRole('alert');
    expect(screen.getByLabelText('Entry text')).toHaveValue(earlier.content);
    expect(saveRoomOpeningNurseNote).toHaveBeenCalledWith(47,'chart',expect.objectContaining({
      nurseSource:{id:'original',version:8},expectedId:'snapshot'}));
  });
  it('allows a choice only among current baseline or exact room notes, never student work or sibling stages',async()=>{
    listChartNotes.mockResolvedValue([source,{...source,id:'room',overrideScope:'room',roomId:47},
      {...source,id:'unavailable',recordVersion:undefined},{...source,id:'other-room',overrideScope:'room',roomId:46},
      {...source,id:'student',assignmentId:'attempt',overrideScope:'assignment'}]);
    render(<ClinicalNotes patient={chart} forceBaseline/>);
    fireEvent.click(await screen.findByRole('button',{name:'Add chart entries'}));
    const picker=screen.getByLabelText('Existing nursing note') as HTMLSelectElement;
    expect([...picker.options].map(x=>x.value)).toEqual(['','original','room']);
    expect(picker.value).toBe('');
    expect(screen.getByRole('button',{name:'Save chart entries'})).toBeDisabled();
  });
  it('keeps the source and avoids a second copy from the ordinary opening form',async()=>{
    listChartNotes.mockResolvedValue([source]);
    render(<ClinicalNotes patient={chart} forceBaseline/>);
    await screen.findByRole('button',{name:'Add chart entries'});
    fireEvent.click(screen.getByRole('button',{name:'Opening nurse note'}));
    fireEvent.change(screen.getByLabelText('Opening note title'),{target:{value:'Another title'}});
    fireEvent.change(screen.getByLabelText('Opening note content'),{target:{value:' NURSING assessment  on admission. '}});
    expect(screen.getByRole('button',{name:'Save opening note'})).toBeDisabled();
    expect(screen.getByText(/already appears in this chart/)).toBeVisible();
  });
  it('requires a linked assessment to place a later note and accepts legacy history',()=>{
    expect(parseHistory([earlier])).toEqual([earlier]);
    const later = {...earlier,afterSource:true};
    expect(()=>parseHistory([later])).toThrow();
    expect(parseHistory([later],true)).toEqual([later]);
    for (const afterSource of [false, null, 'true', 1, {}]) {
      expect(()=>parseHistory([{...earlier,afterSource}],true)).toThrow();
    }
    expect(()=>parseHistory([{...later,unexpected:1}],true)).toThrow();
  });

  it('places a later shift above the admission assessment and keeps prior observations below it',async()=>{
    auth.profile.role='student';
    const later={...earlier,title:'Day two',content:'Awake today.',phase:'Morning',afterSource:true};
    listChartNotes.mockResolvedValue([{...group,assignmentId:'old',openingHistory:[earlier,later]},source]);
    render(<ClinicalNotes patient={chart} assignmentId="old"/>);
    await screen.findByRole('tab',{name:'Nurse (3)'});
    const select = screen.getByLabelText('Select a note') as HTMLSelectElement;
    expect(Array.from(select.options, item=>item.value)).toEqual(['snapshot:history:1','original','snapshot:history:0']);
    expect(screen.getByRole('region',{name:'Note text'})).toHaveTextContent(later.content);
    expect(screen.queryByLabelText('Timing relative to assessment')).toBeNull();
  });

  it('lets an editor place a new observation after a linked assessment and revert to the original ordering',async()=>{
    listChartNotes.mockResolvedValue([source,group]);
    render(<ClinicalNotes patient={chart} forceBaseline/>);
    fireEvent.click(await screen.findByRole('button',{name:'Edit chart entries'}));
    const timing=screen.getByLabelText('Timing relative to assessment');
    expect(timing).toHaveValue('before');
    fireEvent.change(timing,{target:{value:'after'}});
    expect(timing).toHaveValue('after');
    fireEvent.change(timing,{target:{value:'before'}});
    expect(timing).toHaveValue('before');
    expect(screen.getByLabelText('Entry text')).toHaveValue(earlier.content);
  });

  it('preserves a frozen history after a source revision without an authoring warning',async()=>{
    auth.profile.role='student';
    listChartNotes.mockResolvedValue([{...source,recordVersion:8},{...group,assignmentId:'old'}]);
    render(<ClinicalNotes patient={chart} assignmentId="old"/>);
    await screen.findByRole('tab',{name:'Nurse (2)'});
    expect(screen.queryByText(/Chart entries are on hold/)).toBeNull();
    expect(screen.queryByRole('button',{name:'Edit chart entries'})).toBeNull();
  });
});

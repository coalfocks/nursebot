import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabResult, Patient } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: {
    listLabResults: vi.fn(),
    listOrders: vi.fn().mockResolvedValue([]),
    listClinicalNotes: vi.fn().mockResolvedValue([]),
    listVitals: vi.fn().mockResolvedValue([]),
    getRoomContext: vi.fn().mockResolvedValue({ data: null, error: null }),
    updateLabResult: vi.fn(),
    updateBaselineSetRelativeOffset: vi.fn(),
    assignLegacyBaselineSet: vi.fn(),
    addLabResults: vi.fn(),
  },
  auth: { superAdmin: false },
}));

vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke: vi.fn() }, from: vi.fn() } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => ({ profile: auth.superAdmin ? { role: 'super_admin' } : null }) }));
vi.mock('../../../lib/roles', () => ({ isSuperAdmin: () => auth.superAdmin }));
vi.mock('../lib/aiLabGenerator', () => ({
  generateLabResults: vi.fn(),
  resolveLabTemplates: vi.fn().mockReturnValue([]),
}));
vi.mock('../lib/labCatalog', () => ({ instantLabs: [], pendingLabs: [] }));

import { LabResults } from './LabResults';

const PLACEHOLDER = '2000-01-01T00:00:00.000Z';

const patient: Patient = {
  id: 'patient-1',
  mrn: 'MRN-1',
  firstName: 'Test',
  lastName: 'Patient',
  dateOfBirth: '1980-01-01',
  gender: 'Other',
  allergies: [],
};

/** A legacy historical set: no set id, no saved set offset, no legacy per-row offset. */
const untimed = (id: string, testName: string, value: number): LabResult => ({
  id,
  patientId: patient.id,
  overrideScope: 'baseline',
  testName,
  value,
  unit: 'u',
  referenceRange: 'ref',
  status: 'Normal',
  collectionTime: PLACEHOLDER,
  resultTime: PLACEHOLDER,
  orderedBy: 'Admin',
});

const runtime: LabResult = {
  ...untimed('runtime-k', 'Potassium', 5.9),
  overrideScope: 'assignment',
  assignmentId: 'assignment-1',
  collectionTime: '2026-12-08T12:00:00.000Z',
  resultTime: '2026-12-08T12:20:00.000Z',
};

const legacyChart = () => [untimed('l-wbc', 'WBC', 14.2), untimed('l-na', 'Sodium', 131)];

const headerTexts = () => screen.getAllByRole('columnheader').map((header) => header.textContent);
const PLACEHOLDER_DATE = /2000|1999|Time unavailable/;

describe('LabResults historical set with no saved timing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listLabResults.mockResolvedValue(legacyChart());
    api.assignLegacyBaselineSet.mockResolvedValue('assigned-set');
  });

  it.each([true, false])('shows both prior glucose results without specimen times, learner=%s', async (studentView) => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([12, 18].map(hours => ({
      ...untimed('prior-' + hours, 'Glucose', hours === 18 ? 145 : 97),
      collectionTime: undefined, resultTime: undefined, baselineRelativeOffsetHours: hours,
    })));
    render(<LabResults patient={patient} studentView={studentView} />);
    await screen.findByText('Glucose');
    expect(headerTexts()).toEqual(['Test', '18 hours prior', '12 hours prior']);
    expect(screen.getByText('145 u')).toBeVisible();
    expect(screen.getByText('97 u')).toBeVisible();
    expect(screen.queryByText(/Collected|Resulted|Invalid Date/)).toBeNull();
  });

  it('keeps an untimed order visible without borrowing a time from the next result', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([
      { ...runtime, id: 'no-clock', testName: 'Calcium', value: 8.6, collectionTime: undefined, resultTime: undefined },
      { ...runtime, id: 'result-only', collectionTime: undefined },
    ]);
    render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
    await screen.findByText('Potassium');
    expect(screen.getByText('8.6 u')).toBeVisible();
    expect(headerTexts()).toContain('Order results');
    expect(screen.queryByText(/Collected|Not recorded|Invalid Date/)).toBeNull();
    expect(screen.getByText(/Resulted/)).toBeVisible();
  });

  it('keeps both missing dates absent when correcting a value', async () => {
    auth.superAdmin = true;
    const result = { ...untimed('old', 'Sodium', 134), collectionTime: undefined, resultTime: undefined, recordVersion: 4 };
    api.listLabResults.mockResolvedValue([result]);
    api.updateLabResult.mockResolvedValue({ ...result, value: 135 });
    render(<LabResults patient={patient} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByDisplayValue('134'), { target: { value: '135' } });
    fireEvent.click(screen.getByRole('button', { name: /Save (changes|correction)/i }));
    await waitFor(() => expect(api.updateLabResult).toHaveBeenCalledTimes(1));
    const patch = api.updateLabResult.mock.calls[0][1];
    expect(patch.value).toBe(135);
    expect(patch.collectionTime).toBeUndefined();
    expect(patch.resultTime).toBeUndefined();
  });

  it('saves one panel header without manufacturing a collection timestamp', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(legacyChart().map(l => ({ ...l, collectionTime: undefined, resultTime: undefined })));
    render(<LabResults patient={patient} />);
    const field = await screen.findByRole('textbox', {name: 'Lab set 1 time'});
    fireEvent.change(field, {target: {value: '18 hours prior'}});
    fireEvent.click(screen.getByRole('button',{name:'Save'}));
    await waitFor(() => expect(api.assignLegacyBaselineSet).toHaveBeenCalledWith(patient.id,
      {resultTime:null,savedHours:null,legacyHours:null}, 18, ['l-wbc','l-na']));
    expect(await screen.findByDisplayValue('18 hours prior')).toBeVisible();
  });

  it('preserves multiple readings of the same test under one unsplit historical label', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([98, 104].map((value, i) => ({
      ...untimed('v-' + i,'Glucose',value), collectionTime: undefined, resultTime: undefined, baselineTimeLabel:'Admission',
    })));
    render(<LabResults patient={patient} studentView />);
    await screen.findByText('Glucose');
    expect(headerTexts()).toEqual(['Test','Admission']);
    expect(screen.getByText('98 u')).toBeVisible();
    expect(screen.getByText('104 u')).toBeVisible();
  });

  it('shows the saved case label to an editing admin when no offset was recorded', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue([{ ...untimed('v', 'Glucose', 104), baselineTimeLabel:'PICU admission' }]);
    render(<LabResults patient={patient} />);
    await screen.findByText('Glucose');
    expect(headerTexts()[1]).toContain('PICU admission');
    expect(headerTexts()[1]).not.toContain('Prior to encounter');
  });

  it('learner sees a prior-to-encounter label, never "Time unavailable"', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([...legacyChart(), runtime]);
    render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Prior to encounter', 'Now']);
    expect(screen.queryByText(PLACEHOLDER_DATE)).toBeNull();
  });

  it('read-only admin header shows prior history instead of the placeholder date', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Prior to encounter']);
    expect(screen.queryByText(PLACEHOLDER_DATE)).toBeNull();
  });

  it('read-only admin header stays stable when a simulation result exists', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([...legacyChart(), runtime]);
    render(<LabResults patient={patient} assignmentId="assignment-1" />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Prior to encounter', 'Now']);
  });

  it('editing admin sees prior history with an empty, editable timing field that still saves', async () => {
    auth.superAdmin = true;
    render(<LabResults patient={patient} />);

    const field = await screen.findByRole('textbox', { name: 'Lab set 1 time' });
    expect(field).toHaveValue('');
    expect(field).toBeEnabled();
    expect(field).not.toHaveAttribute('readonly');

    const header = screen.getAllByRole('columnheader')[1];
    expect(within(header).getByText('Prior to encounter')).toBeInTheDocument();
    expect(header.textContent).not.toMatch(PLACEHOLDER_DATE);
    const target = screen.getByRole('combobox', { name: 'Add to lab set' });
    expect(within(target).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'New lab set',
      'Lab set 1 · Prior to encounter (2 results)',
    ]);

    fireEvent.change(field, { target: { value: '12 hours prior' } });
    fireEvent.click(within(header).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.assignLegacyBaselineSet).toHaveBeenCalledWith(patient.id, PLACEHOLDER, 12, ['l-wbc','l-na']));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Lab set 1 time' })).toHaveValue('12 hours prior'));
    expect(within(screen.getAllByRole('columnheader')[1]).queryByText('Prior to encounter')).toBeNull();
    expect(api.addLabResults).not.toHaveBeenCalled();
  });
});

describe('case history and study timing', () => {
  it.each([true,false])('keeps room history apart from an order for the same test, learner=%s', async studentView=>{
    auth.superAdmin = !studentView;
    const prior = { ...runtime, id:'old-room',roomId: 88, assignmentId:undefined,
      overrideScope:'room' as const, collectionTime:'2026-11-03T08:00:00Z',resultTime:'2026-11-03T08:03:00Z',value:4.6 };
    api.listLabResults.mockResolvedValue([...legacyChart(),prior,runtime]);
    render(<LabResults patient={{...patient,roomId:88}} assignmentId="assignment-1" studentView={studentView} />);
    await screen.findByText('WBC');
    const headers = headerTexts();
    expect(headers[1]).toContain('Prior to encounter');
    expect(headers.slice(2)).toEqual(['Case history','Now']);
    const cell = (text:string)=>within(screen.getByText(text).closest('td')!);
    expect(cell('4.6 u').queryByText(/Collected|Resulted|2026|Unknown/)).toBeNull();
    expect(cell('5.9 u').getByText(/Collected/)).toBeVisible();
    expect(headers.join(' ')).not.toContain('Baseline');
    // Both views are reviewing an attempt. The standalone authoring chart above remains editable.
    expect(screen.queryAllByRole('textbox',{name:/Lab set [0-9]+ time/})).toHaveLength(0);
  });
  it('keeps untimed room data separate when two stages use the same legacy date', async()=>{
    auth.superAdmin=false;
    api.listLabResults.mockResolvedValue([1,2].map(roomId=>({
      ...untimed('room-'+roomId,'Na',139+roomId),overrideScope:'room',roomId
    })));
    render(<LabResults patient={patient} studentView />);
    await screen.findByText('Na');
    expect(headerTexts()).toEqual(['Test','Case history 1','Case history 2']);
    expect(screen.getByText('140 u')).toBeVisible();
    expect(screen.getByText('141 u')).toBeVisible();
  });
});

it('ignores a late time save after switching patients with the same placeholder date',async()=>{
  auth.superAdmin = true;
  const next = {...patient,id:'second'};
  api.listLabResults.mockResolvedValueOnce(legacyChart()).mockResolvedValueOnce([
    {...untimed('second-hgb','Hemoglobin',11),patientId:next.id}
  ]);
  let release!:(id:string)=>void;
  api.assignLegacyBaselineSet.mockReturnValueOnce(new Promise(resolve=>{release=resolve}));
  const view=render(<LabResults patient={patient}/>);
  const start=await screen.findByRole('textbox',{name:'Lab set 1 time'});
  fireEvent.change(start,{target:{value:'18 hours prior'}});
  fireEvent.click(within(screen.getAllByRole('columnheader')[1]).getByRole('button',{name:/Save/}));
  view.rerender(<LabResults patient={next}/>);
  await screen.findByText('Hemoglobin');
  const field=screen.getByRole('textbox',{name:'Lab set 1 time'});
  fireEvent.change(field,{target:{value:'12 hours prior'}});
  await act(async()=>release('set-first'));
  expect(screen.getByRole('textbox',{name:'Lab set 1 time'})).toHaveValue('12 hours prior');
  expect(screen.getByText('Hemoglobin')).toBeVisible();
});

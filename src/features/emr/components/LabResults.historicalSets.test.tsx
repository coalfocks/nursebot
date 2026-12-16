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
    updateBaselineSetRelativeOffset: vi.fn(),
    assignLegacyBaselineSet: vi.fn(),
    addLabResults: vi.fn(),
    getOpeningLabHistory: vi.fn(),
    saveOpeningLabHistory: vi.fn(),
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

import { openingLabSetsFromChart, projectOpeningLabHistory } from '../lib/openingLabHistory';
import { buildLabDisplayColumns, buildLabTrends } from '../lib/labDisplayTime';
import { LabResults } from './LabResults';

const patient: Patient = {
  id: 'patient-1',
  mrn: 'MRN-1',
  firstName: 'Test',
  lastName: 'Patient',
  dateOfBirth: '1980-01-01',
  gender: 'Other',
  allergies: [],
};

const lab = (id: string, testName: string, value: number, overrides: Partial<LabResult>): LabResult => ({
  id,
  patientId: patient.id,
  overrideScope: 'baseline',
  testName,
  value,
  unit: 'u',
  referenceRange: 'ref',
  status: 'Normal',
  collectionTime: '2026-12-08T09:00:00.000Z',
  resultTime: '2026-12-08T09:00:00.000Z',
  orderedBy: 'Admin',
  ...overrides,
});

const chart = (): LabResult[] => [
  lab('a-wbc', 'WBC', 14.2, { baselineSetId: 'set-12', baselineRelativeOffsetHours: 12 }),
  lab('a-lac', 'Lactate', 4.1, { baselineSetId: 'set-12', baselineRelativeOffsetHours: 12 }),
  lab('b-na', 'Sodium', 131, { baselineSetId: 'set-18', baselineRelativeOffsetHours: 18 }),
  lab('runtime-k', 'Potassium', 5.9, {
    overrideScope: 'assignment',
    assignmentId: 'assignment-1',
    collectionTime: '2026-12-08T12:00:00.000Z',
    resultTime: '2026-12-08T12:20:00.000Z',
  }),
];

const cellFor = (value: string) => screen.getByText(new RegExp(`^${value}`)).closest('td') as HTMLElement;

describe('LabResults historical lab sets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listLabResults.mockResolvedValue(chart());
    api.updateBaselineSetRelativeOffset.mockResolvedValue(true);
  });

  it('learner sees each historical set timing once and per-result times only on simulation-ordered labs', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers).toEqual(['Test', '18 hours prior', '12 hours prior', 'Now']);

    for (const value of ['14.2', '4.1', '131']) {
      expect(within(cellFor(value)).queryByText(/Collected|Resulted|Unknown|Time unavailable/)).toBeNull();
    }
    expect(within(cellFor('5.9')).getByText(/Collected Now/)).toBeInTheDocument();
    expect(within(cellFor('5.9')).getByText(/Resulted/)).toBeInTheDocument();
  });

  it('non-editing admin view also hides per-result times for historical labs', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} assignmentId="assignment-1" />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());
    expect(within(cellFor('14.2')).queryByText(/Collected/)).toBeNull();
    expect(within(cellFor('5.9')).getByText(/Collected/)).toBeInTheDocument();
  });

  it('admin edits a set header label without touching values or timestamps', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    render(<LabResults patient={patient} />);

    const set18 = await screen.findByRole('textbox', { name: 'Lab set 1 time' });
    const set12 = screen.getByRole('textbox', { name: 'Lab set 2 time' });
    expect(set18).toHaveValue('18 hours prior');
    expect(set12).toHaveValue('12 hours prior');
    expect(within(cellFor('14.2')).queryByText(/Collected/)).toBeNull();

    const saveButtons = () => screen.getAllByRole('button', { name: 'Save' });
    fireEvent.change(set18, { target: { value: '12 minutes' } });
    fireEvent.click(saveButtons()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/hours or days/);
    expect(api.updateBaselineSetRelativeOffset).not.toHaveBeenCalled();

    fireEvent.change(set18, { target: { value: '1 day prior' } });
    fireEvent.click(saveButtons()[0]);
    await waitFor(() => expect(api.updateBaselineSetRelativeOffset).toHaveBeenCalledWith(patient.id, 'set-18', 24, ['b-na']));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Lab set 1 time' })).toHaveValue('1 day prior'));
    expect(screen.getByRole('textbox', { name: 'Lab set 2 time' })).toHaveValue('12 hours prior');
    expect(api.addLabResults).not.toHaveBeenCalled();
  });

  it('admin can target an existing set when adding labs', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    render(<LabResults patient={patient} />);
    await screen.findByRole('textbox', { name: 'Lab set 1 time' });

    const target = screen.getByRole('combobox', { name: 'Add to lab set' });
    expect(within(target).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'New lab set',
      'Lab set 1 · 18 hours prior (1 result)',
      'Lab set 2 · 12 hours prior (2 results)',
    ]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add labs to this set' })[1]);
    expect(target).toHaveValue('set-12');
    expect(screen.queryByRole('textbox', { name: 'New lab set time' })).toBeNull();
    expect(screen.getByRole('button', { name: /Add to lab set/ })).toBeInTheDocument();
  });

  it('adds a manual lab into an existing set with that set id, stored time and timing', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    api.addLabResults.mockResolvedValue({ ok: true });
    render(<LabResults patient={patient} />);
    await screen.findByRole('textbox', { name: 'Lab set 1 time' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Add to lab set' }), { target: { value: 'set-12' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Manual Lab/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g., Hemoglobin'), { target: { value: 'Hemoglobin' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., 12.5'), { target: { value: '9.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Lab' }));

    await waitFor(() => expect(api.addLabResults).toHaveBeenCalledTimes(1));
    expect(api.addLabResults.mock.calls[0][0]).toEqual([expect.objectContaining({
      testName: 'Hemoglobin',
      value: '9.1',
      overrideScope: 'baseline',
      baselineSetId: 'set-12',
      baselineRelativeOffsetHours: 12,
      collectionTime: '2026-12-08T09:00:00.000Z',
      resultTime: '2026-12-08T09:00:00.000Z',
    })]);
  });

  it('rejects an invalid time for a new set before saving anything', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue([]);
    render(<LabResults patient={patient} />);
    await screen.findByText(/No labs yet/);

    fireEvent.change(screen.getByRole('textbox', { name: 'New lab set time' }), { target: { value: '900 hours prior' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Manual Lab/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g., Hemoglobin'), { target: { value: 'Hemoglobin' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., 12.5'), { target: { value: '9.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Lab' }));

    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent(/between 0 and 720/);
    expect(api.addLabResults).not.toHaveBeenCalled();
  });
});

it.each(['missing result','lost connection'])('keeps a draft visible when a save cannot be verified (%s)',async reason=>{
  auth.superAdmin=true;
  api.listLabResults.mockResolvedValue(chart());
  if (reason==='missing result') api.updateBaselineSetRelativeOffset.mockResolvedValueOnce(false);
  else api.updateBaselineSetRelativeOffset.mockRejectedValueOnce(new Error('connection interrupted'));
  render(<LabResults patient={patient}/>);
  const time=await screen.findByRole('textbox',{name:'Lab set 2 time'});
  fireEvent.change(time,{target:{value:'22 hours prior'}});
  fireEvent.click(within(time.closest('th')!).getByRole('button',{name:'Save'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify every result');
  expect(time).toHaveValue('22 hours prior');
  expect(time).toBeEnabled();
  const choices=within(screen.getByRole('combobox',{name:'Add to lab set'})).getAllByRole('option');
  expect(choices[2]).toHaveTextContent('12 hours prior');
  expect(api.updateBaselineSetRelativeOffset).toHaveBeenCalledWith(patient.id,'set-12',22,['a-wbc','a-lac']);
});

it('shows every repeated analyte and orders its numeric trend by the saved set times', async () => {
  auth.superAdmin = false;
  const filler = ['Sodium', 'Potassium', 'Creatinine', 'WBC', 'Platelets'].flatMap((name, i) => [
    lab(`filler-${i}-recent`, name, 7, { baselineSetId: 'recent', baselineRelativeOffsetHours: 12 }),
    lab(`filler-${i}-older`, name, 8, { baselineSetId: 'older', baselineRelativeOffsetHours: 18 }),
  ]);
  api.listLabResults.mockResolvedValueOnce([
    ...filler,
    lab('lac-12', 'Lactate', 2.4, { baselineSetId: 'recent', baselineRelativeOffsetHours: 12, unit: 'mmol/L' }),
    lab('lac-18', 'Lactate', 3.1, { baselineSetId: 'older', baselineRelativeOffsetHours: 18, unit: 'mmol/L' }),
    lab('lac-48', 'Lactate', 4.2, { baselineSetId: 'admission', baselineRelativeOffsetHours: 48, unit: 'mmol/L' }),
    lab('lac-72', 'Lactate', 5, { baselineSetId: 'earlier', baselineRelativeOffsetHours: 72, unit: 'mmol/L' }),
    lab('lac-96', 'Lactate', 5.7, { baselineSetId: 'first', baselineRelativeOffsetHours: 96, unit: 'mmol/L' }),
    lab('lac-bound', 'Lactate', 0, { value: '>8', baselineSetId: 'bound', baselineRelativeOffsetHours: 100, unit: 'mmol/L' }),
    lab('lac-units', 'Lactate', 20, { baselineSetId: 'other-unit', baselineRelativeOffsetHours: 100, unit: 'mg/dL' }),
  ]);
  render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
  await screen.findByText('Lactate');
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Trending' }));
  const selector = await screen.findByRole('combobox', { name: 'Lab to trend' });
  expect(within(selector).getAllByRole('option')).toHaveLength(6);
  const option = within(selector).getByRole('option', { name: 'Lactate (mmol/L)' });
  fireEvent.change(selector, { target: { value: (option as HTMLOptionElement).value } });

  const rows = within(screen.getByRole('table', { name: 'Lactate trend measurements' })).getAllByRole('row');
  expect(rows.slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))).toEqual([
    ['4 days prior', '5.7 mmol/L'],
    ['3 days prior', '5 mmol/L'],
    ['2 days prior', '4.2 mmol/L'],
    ['18 hours prior', '3.1 mmol/L'],
    ['12 hours prior', '2.4 mmol/L'],
  ]);
});

it('publishes five historical sets for the selected room using an exact-stage revision', async () => {
  auth.superAdmin = true;
  const result = (index: number) => ({
    id: `reading-${index}`, testName: 'Hemoglobin', value: String(10 + index), unit: 'g/dL',
  });
  const sets = [96, 72, 48, 18, 12].map((hoursPrior, index) => ({
    id: `set-${index}`, hoursPrior, results: [result(index)],
  }));
  api.listLabResults.mockResolvedValue([]);
  const saved = { patientId: patient.id, revision: 'new-revision', sets: [...sets.slice(0, 4), { ...sets[4], hoursPrior: 10 }] };
  api.getOpeningLabHistory.mockReset().mockResolvedValueOnce({ patientId: patient.id, revision: 'initial-revision', sets }).mockResolvedValue(saved);
  api.saveOpeningLabHistory.mockResolvedValue({ history: saved, error: null });
  render(<LabResults patient={{ ...patient, roomId: 55, room: 'L&D 04 C' }} />);
  const open = await screen.findByRole('button', { name: 'Edit opening lab sets' });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  expect(await screen.findAllByLabelText('Time before encounter')).toHaveLength(5);
  const last = screen.getAllByLabelText('Time before encounter')[4];
  fireEvent.change(last, { target: { value: '10 hours prior' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish lab sets' }));
  await waitFor(() => expect(api.saveOpeningLabHistory).toHaveBeenCalledWith(patient.id, 55, [
    ...sets.slice(0, 4).map(set => expect.objectContaining({ id: set.id, hoursPrior: set.hoursPrior, results: set.results })),
    expect.objectContaining({ id: sets[4].id, hoursPrior: 10, results: sets[4].results }),
  ], 'initial-revision'));
  expect(await screen.findByText('Opening lab sets published for new attempts.')).toBeVisible();
  expect(api.getOpeningLabHistory).toHaveBeenCalledTimes(2);
  expect(api.addLabResults).not.toHaveBeenCalled();
});

it('keeps the opening editor closed if the baseline chart failed to load', async () => {
  auth.superAdmin = true;
  api.listLabResults.mockImplementationOnce(async (_patient, _assignment, _room, onError) => {
    onError?.();
    return [];
  });
  render(<LabResults patient={{ ...patient, roomId: 55 }} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read the full opening chart.');
  expect(screen.getByRole('button', { name: 'Edit opening lab sets' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Add Manual Lab' })).toBeNull();
});

it('shows learners a retry while preserving an independently loaded ordered result', async () => {
  auth.superAdmin = false;
  const results = chart();
  api.getRoomContext.mockResolvedValue({ data: {
    id: 55,
    emr_context: { admission: { labs: [lab('stale', 'Stale admission value', 4, {})] } },
  }, error: null });
  api.listLabResults.mockImplementationOnce(async (_patient, _assignment, _room, onError) => {
    onError?.();
    return results.filter((row) => row.overrideScope === 'assignment');
  }).mockResolvedValueOnce(results.map((row) => ({ ...row, openingLab: row.overrideScope === 'baseline' })));
  render(<LabResults patient={{ ...patient, roomId: 55 }} assignmentId="assignment-1" studentView />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not read the full opening chart.');
  expect(screen.getByText('Potassium')).toBeVisible();
  expect(screen.queryByText('Stale admission value')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Retry lab results' }));
  expect(await screen.findByText('WBC')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getAllByRole('columnheader').map((column) => column.textContent))
    .toEqual(['Test', '18 hours prior', '12 hours prior', 'Now']);
  api.getRoomContext.mockResolvedValue({ data: null, error: null });
});

it.each(['revision', 'timing', 'result'])('retains unsaved edits on a mismatched %s readback', async mismatch => {
  auth.superAdmin = true;
  const sets = [{ id: 'first', hoursPrior: 12, results: [{ id: 'r', testName: 'Sodium', value: '135' }] }];
  const saved = { patientId: patient.id, revision: 'saved', sets };
  const stale = structuredClone(saved);
  if (mismatch === 'revision') stale.revision = 'older';
  if (mismatch === 'timing') stale.sets[0].hoursPrior = 18;
  if (mismatch === 'result') stale.sets[0].results[0].value = '138';
  api.listLabResults.mockResolvedValue([]);
  api.getOpeningLabHistory.mockReset().mockResolvedValueOnce(saved).mockResolvedValue(stale);
  api.saveOpeningLabHistory.mockResolvedValue({ history: saved, error: null });
  render(<LabResults patient={{ ...patient, roomId: 55 }} />);
  const open = await screen.findByRole('button', { name: 'Edit opening lab sets' });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  await screen.findByLabelText('Time before encounter');
  fireEvent.click(screen.getByRole('button', { name: 'Publish lab sets' }));
  await waitFor(() => expect(api.getOpeningLabHistory).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('alert')).toHaveTextContent(/could not verify/i);
  expect(screen.getByLabelText('Time before encounter')).toBeVisible();
  expect(screen.queryByText('Opening lab sets published for new attempts.')).toBeNull();
});

it('keeps one timing choice and one lab editor active for the selected room', async () => {
  auth.superAdmin = true;
  api.listLabResults.mockResolvedValue([]);
  api.getOpeningLabHistory.mockReset().mockResolvedValue(null);
  render(<LabResults patient={{ ...patient, roomId: 55, room: 'L&D 04 C' }} />);
  const open = await screen.findByRole('button', { name: 'Edit opening lab sets' });
  await waitFor(() => expect(open).toBeEnabled());
  fireEvent.click(open);
  const time = await screen.findByLabelText('Time before encounter');
  const label = screen.getByLabelText('Case timing label');
  fireEvent.change(time, { target: { value: '18 hours prior' } });
  fireEvent.change(label, { target: { value: 'Admission' } });
  expect(time).toHaveValue('');
  fireEvent.change(time, { target: { value: '12 hours prior' } });
  expect(label).toHaveValue('');
  expect(screen.getAllByRole('button', { name: 'Add lab set' })).toHaveLength(1);
  expect(screen.queryByText('Add Manual Lab')).toBeNull();
});

it('keeps the reported precision in the learner grid, editor and trend measurements', async () => {
  const chart = projectOpeningLabHistory({
    patientId: patient.id, revision: 'published',
    sets: ['>8', '2.30', '1.0'].map((value, i) => ({
      id: 'stage-' + i, timeLabel: ['Prior', 'Before fluids', 'After fluids'][i],
      results: [{ id: 'lactate-' + i, testName: 'Lactate', value, unit: 'mmol/L' }],
    })),
  });
  api.listLabResults.mockResolvedValue(chart);
  render(<LabResults patient={patient} assignmentId="stage" studentView />);
  await screen.findByText('Lactate');
  const cells = screen.getByText('Lactate', { selector: 'td' }).closest('tr')!.querySelectorAll('.font-semibold');
  expect(Array.from(cells, e => e.textContent?.trim())).toEqual(['>8 mmol/L', '2.30 mmol/L', '1.0 mmol/L']);
  expect(chart.map(row => row.value)).toEqual(['>8', 2.3, 1]);
  expect(openingLabSetsFromChart(chart).map(group => group.results[0].value)).toEqual(['>8', '2.30', '1.0']);
  const points = buildLabTrends(buildLabDisplayColumns(chart).columns, chart, true)[0].points;
  expect(points.map(p => p.value)).toEqual([2.3, 1]);
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Trending' }));
  const table = await screen.findByRole('table', { name: 'Lactate trend measurements' });
  expect(within(table).getAllByRole('row').slice(1).map(row =>
    within(row).getAllByRole('cell').map(cell => cell.textContent))).toEqual([
    ['Before fluids','2.30 mmol/L'], ['After fluids','1.0 mmol/L'],
  ]);
});

it.each(['older rows','older failure','older incomplete'])('a refresh after an order is never overwritten by %s from the same assignment',async mode=>{
  auth.superAdmin=false;
  let finish!: (rows:LabResult[])=>void;
  let fail!: (cause:Error)=>void;
  let incomplete!: ()=>void;
  api.listLabResults.mockReset().mockImplementationOnce((_p,_a,_r,onError)=>{
    incomplete=onError;
    return new Promise<LabResult[]>((resolve,reject)=>{ finish=resolve; fail=reject; });
  }).mockResolvedValue(chart());
  const props={patient,assignmentId:'assignment-1',studentView:true};
  const ui=render(<LabResults {...props} refreshToken={1}/>);
  await waitFor(()=>expect(api.listLabResults).toHaveBeenCalledTimes(1));
  ui.rerender(<LabResults {...props} refreshToken={2}/>);
  await screen.findByText('Potassium');
  await act(async()=>{
    if(mode==='older failure')fail(new Error('Delayed response'));
    else {
      if(mode==='older incomplete')incomplete();
      finish(chart().slice(0,3));
    }
  });
  expect(screen.queryByText('Potassium')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(within(cellFor('5.9')).getByText(/Collected Now/)).toBeInTheDocument();
});

it.each([true,false])('distinguishes seven additional room results from typed headers and a later learner order, earlier order linked %s',async linked=>{
  auth.superAdmin=false;
  const extra=['White Blood Cell Count','Hemoglobin','Platelets','Sodium','Potassium','Creatinine','Glucose'];
  const history=projectOpeningLabHistory({patientId:patient.id,revision:'frozen',
    sets:[18,12].map((hoursPrior,i)=>({id:'set-'+i,hoursPrior,results:extra.map((testName,j)=>({
      testName,id:'result-'+j,value:(j+i+1)+'.0',status:'Normal' as const,
    }))}))});
  const roomRows=extra.map((name,i)=>lab('room-'+i,name,i+10,{overrideScope:'room',roomId:13,sourceOrderId:linked?'original':null}));
  const later=lab('repeat','Glucose',104,{overrideScope:'assignment',roomId:13,assignmentId:'assignment-1',sourceOrderId:'new-order',
    collectionTime:'2026-12-08T11:30:00Z',resultTime:'2026-12-08T12:20:00Z'});
  api.listLabResults.mockReset().mockResolvedValue([...history,...roomRows,later]);
  api.getRoomContext.mockResolvedValue({data:null,error:null});
  render(<LabResults patient={{...patient,roomId:13}} assignmentId="assignment-1" studentView/>);
  await screen.findByText('Glucose');
  const headers=screen.getAllByRole('columnheader').map(h=>h.textContent);
  expect(headers.slice(0,3)).toEqual(['Test','18 hours prior','12 hours prior']);
  expect(headers).toHaveLength(5);
  if(!linked)expect(headers[3]).toBe('Case history');
  for(const [i,name] of extra.entries()){
    const cells=screen.getByText(name).closest('tr')!.querySelectorAll('td');
    expect(cells[1]).toHaveTextContent((i+1)+'.0');
    expect(cells[2]).toHaveTextContent((i+2)+'.0');
    expect(cells[3]).toHaveTextContent(String(i+10));
    expect((cells[1].textContent ?? '')+(cells[2].textContent ?? '')).not.toMatch(/Collected|Resulted|Unknown/i);
    expect(/Collected/.test(cells[3].textContent??'')).toBe(linked);
    if(name==='Glucose')expect(cells[4]).toHaveTextContent(/104.*Collected.*Resulted/);
  }
});

import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MedicationAdministrationRecord } from './MedicationAdministrationRecord';
import { ImagingStudies } from './ImagingStudies';
import type { ImagingStudy, MarAdministrationEvent, Patient } from '../lib/types';

// Item 16: case-level teaching content (the case chart with no learner attempt) is Super Admin only.
// School admins (owning school or not) can VIEW it; learners keep their attempt-scoped chart. Synthetic only.
const { api, auth, storage, invoke, rpc } = vi.hoisted(() => ({
  api: {
    getMarReadiness: vi.fn(), getManualMarReadiness: vi.fn(), readManualMarPacket: vi.fn(),
    getMarAssignmentReader: vi.fn(), listMarEvents: vi.fn(), listOrders: vi.fn(),
    getMarHistoryRevision: vi.fn(), getMarBaselineVersion: vi.fn(),
    saveManualMarPacket: vi.fn(), saveMarHistory: vi.fn(), publishManualMarPacketFromHistory: vi.fn(),
    listImagingStudies: vi.fn(), getRoomContext: vi.fn(), addImagingStudy: vi.fn(), updateImagingStudy: vi.fn(),
    deleteImagingStudy: vi.fn(), listLabResults: vi.fn(), listClinicalNotes: vi.fn(), listVitals: vi.fn(),
  },
  auth: { profile: { id: 'syn-super', role: 'super_admin', school_id: null } as Record<string, unknown> },
  storage: vi.fn(),
  invoke: vi.fn(), rpc: vi.fn(),
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc, storage: { from: storage }, functions: { invoke } } }));

const roles = {
  schoolAdminOwning: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' },
  schoolAdminOther: { id: 'syn-admin-b', role: 'school_admin', school_id: 'syn-school-b' },
  superAdmin: { id: 'syn-super', role: 'super_admin', school_id: null },
  student: { id: 'syn-learner', role: 'student', school_id: 'syn-school-a' },
};
const schoolAdmins = [['OWNING school admin', roles.schoolAdminOwning], ['other school admin', roles.schoolAdminOther]] as const;

const patient: Patient = {
  id: 'syn-patient', roomId: 119, mrn: 'SYN', firstName: 'Synthetic', lastName: 'Patient',
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
};
const saved: MarAdministrationEvent = {
  id: 'dose-1', patientId: patient.id, roomId: 119, assignmentId: null, orderId: null,
  caseVersion: 'room-119-mar-v1', occurrenceKey: 'manual:dose-1', relativeOffsetHours: 4,
  administeredAt: null, medicationName: 'Synthetic antiemetic', category: 'one_time',
  status: 'Given', source: 'authored_scenario', recordVersion: 1,
};
const packet = () => ({
  status: 'ready', packet: { id: 'packet-1', patientId: patient.id, roomId: 119, caseVersion: 'room-119-mar-v1', revision: 1, events: [{ ...saved }] },
});
const study: ImagingStudy = {
  id: 'syn-study', patientId: patient.id, assignmentId: null, roomId: 119, overrideScope: 'room',
  orderName: 'CT (With Contrast)', studyType: 'CT', contrast: 'with', priority: 'Routine', status: 'Completed',
  orderedBy: 'Synthetic', orderTime: '2026-01-01T00:00:00Z', report: 'Synthetic report', images: [],
} as unknown as ImagingStudy;

const PUBLISH = 'Publish packet from saved history';
let packetPublished = false;

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  packetPublished = false;
  auth.profile = { ...roles.superAdmin };
  api.getMarReadiness.mockResolvedValue(true);
  api.getManualMarReadiness.mockResolvedValue({ available: true, ready: true });
  api.readManualMarPacket.mockImplementation(async () => (packetPublished ? packet() : { status: 'empty', packet: null }));
  api.listMarEvents.mockResolvedValue([{ ...saved }]);
  api.listOrders.mockResolvedValue([]);
  api.getMarHistoryRevision.mockResolvedValue(1);
  api.getMarBaselineVersion.mockResolvedValue(null);
  rpc.mockResolvedValue({data:{revision:0},error:null});
  api.listImagingStudies.mockResolvedValue([{ ...study }]);
  api.getRoomContext.mockResolvedValue({ data: null, error: null });
});

// EmrDashboard passes forceBaseline only for Super Admin (case chart authoring), so school admins render without it.
const renderMar = (props: Partial<Parameters<typeof MedicationAdministrationRecord>[0]> = {}) =>
  render(<MemoryRouter><MedicationAdministrationRecord patient={patient} {...props} /></MemoryRouter>);
const loaded = () => waitFor(() => expect(screen.queryByText('Loading medication history…')).not.toBeInTheDocument());

describe("manual MAR 'Publish packet' from saved history", () => {
  it.each(schoolAdmins)('is not offered to an %s and never calls the publish RPC', async (_label, profile) => {
    auth.profile = { ...profile };
    renderMar();
    await waitFor(() => expect(api.listMarEvents).toHaveBeenCalled());
    await loaded();
    expect(screen.getByText('Synthetic antiemetic')).toBeInTheDocument(); // viewing the saved history stays allowed
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    expect(api.publishManualMarPacketFromHistory).not.toHaveBeenCalled();
  });

  it('still publishes exactly once for Super Admin', async () => {
    api.publishManualMarPacketFromHistory.mockImplementation(async () => {
      packetPublished = true;
      return { ok: true, revision: 1, caseVersion: 'room-119-mar-v1', reused: false };
    });
    renderMar({ forceBaseline: true });
    fireEvent.click(await screen.findByRole('button', { name: PUBLISH }));
    await waitFor(() => expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledOnce());
    expect(await screen.findByText(/Published manual MAR packet revision 1/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    expect(screen.queryByTestId('case-read-only-notice')).not.toBeInTheDocument();
  });
});

describe('manual MAR editor (case packet)', () => {
  it.each(schoolAdmins)('is read-only for an %s: packet visible, no add/save, edit disabled', async (_label, profile) => {
    packetPublished = true;
    auth.profile = { ...profile };
    renderMar();
    expect(await screen.findByRole('button', { name: 'Edit Synthetic antiemetic' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /Add medication\/event/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save packet/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it('stays editable for Super Admin', async () => {
    packetPublished = true;
    renderMar({ forceBaseline: true });
    expect(await screen.findByRole('button', { name: 'Edit Synthetic antiemetic' })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Add medication\/event/ })).toBeInTheDocument();
  });

  it('learner attempt keeps its pinned MAR snapshot (read path unchanged, no authoring notice)', async () => {
    packetPublished = true;
    auth.profile = { ...roles.student };
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'manual', caseVersion: 'room-119-mar-v1' });
    renderMar({ assignmentId: 'syn-attempt', caseVersion: 'room-119-mar-v1' });
    await waitFor(() => expect(api.readManualMarPacket).toHaveBeenCalledWith(patient.id, 119, 'syn-attempt', 'room-119-mar-v1'));
    await loaded();
    expect(screen.queryByTestId('case-read-only-notice')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
  });
});

const renderImaging = (props: Partial<Parameters<typeof ImagingStudies>[0]> = {}) =>
  render(<MemoryRouter><ImagingStudies patient={patient} {...props} /></MemoryRouter>);

describe('imaging changes on the case chart', () => {
  it('keeps the original title and read without a contradictory legacy contrast subtitle', async () => {
    api.listImagingStudies.mockResolvedValue([{
      ...study, orderName: 'CT (Without Contrast)', contrast: 'with', report: 'CT head without intravenous contrast.',
    }]);
    auth.profile = { ...roles.student };
    renderImaging({ assignmentId: 'syn-attempt', studentView: true });
    expect(await screen.findByText('CT (Without Contrast)')).toBeInTheDocument();
    expect(screen.getByText('CT head without intravenous contrast.')).toBeInTheDocument();
    expect(screen.queryByText(/\bwith contrast\b/i)).not.toBeInTheDocument();
    expect(api.updateImagingStudy).not.toHaveBeenCalled();
  });

  it.each(schoolAdmins)('are hidden for an %s (no add, delete or upload), study still viewable', async (_label, profile) => {
    auth.profile = { ...profile };
    renderImaging();
    expect(await screen.findByText('CT (With Contrast)')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Add imaging study/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Delete CT/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Upload images')).not.toBeInTheDocument();
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    expect(api.addImagingStudy).not.toHaveBeenCalled();
  });

  it('stay available to Super Admin', async () => {
    renderImaging({ forceBaseline: true });
    expect(await screen.findByText('CT (With Contrast)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Add imaging study/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delete CT/ })).toBeInTheDocument();
    expect(screen.queryByTestId('case-read-only-notice')).not.toBeInTheDocument();
  });

  it('learner attempt view is unchanged (read-only study list, no authoring notice)', async () => {
    auth.profile = { ...roles.student };
    renderImaging({ assignmentId: 'syn-attempt', studentView: true });
    await waitFor(() => expect(api.listImagingStudies).toHaveBeenCalledWith(patient.id, 'syn-attempt', 119));
    expect(screen.queryByRole('button', { name: /Add imaging study/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId('case-read-only-notice')).not.toBeInTheDocument();
  });
});

it.each([false, true])('imaging order and report labels stay case-relative (studentView=%s)', async studentView => {
  api.listImagingStudies.mockResolvedValue([
    { ...study, id:'prior', orderTime:'bad', reportGeneratedAt:'bad' },
    { ...study, id:'current', assignmentId:'syn-attempt', orderName:'Current CT', orderTime:undefined, reportGeneratedAt:undefined },
    { ...study, id:'pending', orderName:'Pending CT', status:'Pending', report:null, orderTime:'bad', reportGeneratedAt:'bad' },
  ]);
  const {container} = renderImaging({assignmentId:'syn-attempt',studentView});
  await screen.findByText('Pending CT');
  expect(screen.getAllByText('Completed').length).toBeGreaterThan(0);
  expect(screen.getByText('Current')).toBeInTheDocument();
  expect(screen.getByText('Pending')).toBeInTheDocument();
  expect(screen.getByText('Report pending.')).toBeInTheDocument();
  expect(container.textContent).not.toMatch(/Time unavailable|Previously completed|Invalid Date|2026-01-01/);
  expect(api.updateImagingStudy).not.toHaveBeenCalled();
});

it('shows saved opening history read-only and leaves pending reports alone',async()=>{
  auth.profile=roles.student;
  rpc.mockResolvedValue({data:{revision:1,timing:{'syn-study':360,pending:45},reports:[
    {modality:'CT',minutes:720,title:'Earlier scan',report:'Synthetic prior read.'}
  ]},error:null});
  api.listImagingStudies.mockResolvedValue([{...study},{...study,id:'pending',status:'Pending',report:null}]);
  renderImaging({assignmentId:'syn-attempt',studentView:true});
  expect(await screen.findByText('Completed · 6 hours ago')).toBeInTheDocument();
  expect(screen.getByText('Completed · 12 hours ago')).toBeInTheDocument();
  expect(screen.getByText('Synthetic prior read.')).toBeInTheDocument();
  expect(screen.getByText('Pending')).toBeInTheDocument();
  expect(screen.queryByText(/45 minutes|Edit imaging history/)).not.toBeInTheDocument();
  expect(api.updateImagingStudy).not.toHaveBeenCalled();
});

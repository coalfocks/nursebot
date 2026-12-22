// PR 95: the learner EMR re-checks the assignment status on return, reconnect and a same-browser completion signal; order actions
// are suspended while checking / offline / check failed; late replies are ignored. Synthetic data only.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient } from '../features/emr/lib/types';

const { api, auth, DELIVERY_NOTE, seen, timing, mounts } = vi.hoisted(() => ({
  seen: [] as unknown[],
  timing: { ms: 60_000 },
  mounts: { count: 0 },
  DELIVERY_NOTE: [
    'Delivery Note: Maria Lopez delivered a viable female infant at 04:12, Apgars 8/9. EBL 300 mL.',
    'Delivering provider: Quill Ashgrove, CNM',
    'Nurse: Synthea Staffwell 04:20',
    'Pediatrics paged by Torvin Pelsing; questions to synthea.staffwell@example.test.',
    'Electronically signed by Morrow Vantly, MD on 12/14/2026 at 05:00',
  ].join('\n'),
  api: {
    listPatients: vi.fn(),
    listPatientsForStudent: vi.fn(),
    listOrders: vi.fn(),
    listVitals: vi.fn(),
    listFlowsheetVitals: vi.fn(),
    addVitals: vi.fn(),
    correctFlowsheetVital: vi.fn(),
    addFlowsheetObservation: vi.fn(),
    getMarAssignmentContext: vi.fn(),
    getPatientByRoomId: vi.fn(),
    getPatient: vi.fn(),
  },
  auth: { profile: { id: 'sa-1', role: 'super_admin' } as Record<string, unknown>, user: { id: 'sa-1' } as { id: string } | null },
}));

vi.mock('../features/emr/lib/api', () => ({ emrApi: api }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../lib/supabase', () => {
  const makeChain = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'order', 'limit', 'in']) chain[m] = () => chain;
    chain.maybeSingle = async () =>
      table === 'rooms'
        ? { data: { id: 3102, room_number: '3102', emr_context: JSON.stringify({ delivery_note: DELIVERY_NOTE }), specialty_id: null, specialty_ids: null }, error: null }
        : { data: null, error: null };
    return chain;
  };
  return {
    supabase: {
      from: (table: string) => makeChain(table),
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  };
});
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [], hasObgynSpecialty: () => true }));
vi.mock('../features/emr/monitoring/useEmrMonitoring', () => ({ useEmrMonitoring: () => ({ status: 'disabled' }) }));
vi.mock('../features/emr/monitoring/EmrMonitoringTab', () => ({ default: () => null }));
vi.mock('../features/emr/monitoring/OpenMonitorAction', () => ({ OpenMonitorAction: () => null }));
vi.mock('../features/emr/components/ClinicalNotes', () => ({ ClinicalNotes: () => null }));
vi.mock('../features/emr/components/LabResults', () => ({ LabResults: () => null }));
vi.mock('../features/emr/components/VitalSigns', () => ({ VitalSignsComponent: () => null }));
vi.mock('../features/emr/lib/ordersLoad', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/emr/lib/ordersLoad')>();
  return { ...actual, get ORDERS_LOAD_TIMEOUT_MS() { return timing.ms; } };
});
// Records what the Orders tab is given; counts mounts (a remount would drop the learner's order form draft).
vi.mock('../features/emr/components/OrdersManagement', async () => {
  const React = await import('react');
  return {
    OrdersManagement: (props: { orderAccess: unknown; suspended?: string | null; onRetryAssignmentCheck?: () => void }) => {
      const [mountId] = React.useState(() => { mounts.count += 1; return mounts.count; });
      seen.push({ access: props.orderAccess, suspended: props.suspended ?? null, mountId });
      return React.createElement('button', { 'data-testid': 'retry-check', onClick: props.onRetryAssignmentCheck }, 'retry');
    },
  };
});

import EmrDashboard from './EmrDashboard';
import { announceAssignmentCompleted } from '../lib/assignmentSignal';

const PA = {
  id: 'pA', roomId: 3102, room: '3102', mrn: 'MRN-A', firstName: 'Maria', lastName: 'Lopez',
  dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Synthetic Attending',
} as Patient;
type Seen = { access: { allowed: boolean; reason?: string }; suspended: string | null; mountId: number };
const last = () => seen[seen.length - 1] as Seen | undefined;
const ctx = (status: string) => ({ assignmentId: 'asg-1', patientId: 'pA', roomId: 3102, status, schoolId: 'school-1', caseVersion: null });
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const renderAs = async (role: string, link = '/emr?assignmentId=asg-1&roomId=3102&tab=orders') => {
  auth.profile = { id: 'u-1', role, school_id: 'school-1' };
  auth.user = { id: 'u-1' };
  render(<MemoryRouter initialEntries={[link]}><EmrDashboard /></MemoryRouter>);
  await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Lopez, Maria'));
  await waitFor(() => expect(last()).toBeDefined());
};
const settled = async (role = 'student') => { await renderAs(role); await waitFor(() => expect(last()?.access.allowed).toBe(true)); await waitFor(() => expect(last()?.suspended).toBeNull()); };
const checks = () => api.getMarAssignmentContext.mock.calls.length;
const fire = async (event: Event, target: Window | Document = window) => { await act(async () => { target.dispatchEvent(event); }); };

beforeEach(() => {
  vi.resetAllMocks();
  seen.length = 0;
  mounts.count = 0;
  timing.ms = 60_000;
  api.listPatients.mockResolvedValue([PA]);
  api.listPatientsForStudent.mockResolvedValue([{ ...PA, assignmentId: 'asg-1' }]);
  api.getMarAssignmentContext.mockResolvedValue(ctx('in_progress'));
  api.getPatientByRoomId.mockResolvedValue(PA);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe('learner EMR re-checks the attempt on return, reconnect and a completion signal', () => {
  it.each(['student', 'test_user'])('%s: window focus after the case was completed elsewhere -> suspended while checking, then read-only', async (role) => {
    await settled(role);
    const gate = deferred<ReturnType<typeof ctx>>();
    api.getMarAssignmentContext.mockImplementationOnce(() => gate.promise);
    const before = checks();
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('checking'));
    expect(checks()).toBe(before + 1);
    await act(async () => { gate.resolve(ctx('completed')); });
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_read_only' } }));
  });

  it('returning to the tab (visibilitychange) re-checks too', async () => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed'));
    const before = checks();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    await fire(new Event('visibilitychange'), document);
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_read_only' }));
  });

  it('a hidden tab does not trigger a check', async () => {
    await settled();
    const before = checks();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await fire(new Event('visibilitychange'), document);
    expect(checks()).toBe(before);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
  });

  it('offline suspends order actions at once; reconnecting re-checks and resumes only when the same attempt is still active', async () => {
    await settled();
    await fire(new Event('offline'));
    await waitFor(() => expect(last()?.suspended).toBe('offline'));
    const before = checks();
    await fire(new Event('online'));
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });

  it('reconnecting after completion elsewhere ends in read-only', async () => {
    await settled();
    await fire(new Event('offline'));
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed'));
    await fire(new Event('online'));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_read_only' } }));
  });

  it('a same-browser completion signal for THIS assignment triggers a server re-check; another assignment does not', async () => {
    await settled();
    const before = checks();
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'nursebot:assignment-completed', newValue: JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-OTHER', at: 1 }) })); });
    expect(checks()).toBe(before);
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed'));
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'nursebot:assignment-completed', newValue: JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-1', at: 2 }) })); });
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_read_only' }));
  });

  it.skipIf(typeof BroadcastChannel === 'undefined')('the BroadcastChannel signal sent by the chat window is picked up', async () => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed'));
    const before = checks();
    await act(async () => { announceAssignmentCompleted('asg-1'); await new Promise((r) => setTimeout(r, 50)); });
    await waitFor(() => expect(checks()).toBeGreaterThan(before));
    await waitFor(() => expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_read_only' }));
  });

  it('the signal alone never changes the status: only the server answer does (still active -> still allowed)', async () => {
    await settled();
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'nursebot:assignment-completed', newValue: JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-1', at: 3 }) })); });
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });
});

describe('suspension, drafts, timeouts and late replies', () => {
  it('a re-check of the SAME active attempt keeps the Orders tab mounted (drafts preserved) and resumes', async () => {
    await settled();
    const mountId = last()!.mountId;
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBeNull());
    expect(seen.every((s) => (s as Seen).mountId === mountId)).toBe(true);
    expect(last()?.access).toMatchObject({ allowed: true });
  });

  it('a stalled check times out -> check_failed (actions stay suspended, last status kept); Retry check recovers; the late stalled reply is ignored', async () => {
    await settled();
    timing.ms = 30;
    let stalled: (v: ReturnType<typeof ctx>) => void = () => undefined;
    api.getMarAssignmentContext.mockImplementationOnce(() => new Promise((r) => { stalled = r as never; }));
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'), { timeout: 2000 });
    expect(last()?.access).toMatchObject({ allowed: true }); // last confirmed status kept, but the tab is suspended
    timing.ms = 60_000;
    api.getMarAssignmentContext.mockResolvedValue(ctx('in_progress'));
    await act(async () => { fireEvent.click(screen.getByTestId('retry-check')); });
    await waitFor(() => expect(last()?.suspended).toBeNull());
    await act(async () => { stalled(ctx('completed')); }); // late reply of the superseded check
    expect(last()).toMatchObject({ suspended: null, access: { allowed: true } });
  });

  it('a failed (rejected) check suspends actions with Retry; the retry result applies', async () => {
    await settled();
    api.getMarAssignmentContext.mockRejectedValueOnce(new Error('network down'));
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'));
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed'));
    await act(async () => { fireEvent.click(screen.getByTestId('retry-check')); });
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_read_only' } }));
  });

  it('a late reply from a superseded check never overrides a newer confirmed status', async () => {
    await settled();
    const slow = deferred<ReturnType<typeof ctx>>();
    api.getMarAssignmentContext.mockImplementationOnce(() => slow.promise).mockResolvedValue(ctx('completed'));
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('checking'));
    await fire(new Event('offline'));
    await fire(new Event('online')); // newer check -> completed
    await waitFor(() => expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_read_only' }));
    await act(async () => { slow.resolve(ctx('in_progress')); });
    expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_read_only' });
  });

  it('school admin: stays refused as school_admin through a re-check (no write access is ever granted)', async () => {
    await renderAs('school_admin');
    await waitFor(() => expect(last()?.access).toMatchObject({ allowed: false, reason: 'school_admin' }));
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBeNull());
    expect(last()?.access).toMatchObject({ allowed: false, reason: 'school_admin' });
  });

  it('Super Admin (baseline authoring, no attempt) never runs the attempt check', async () => {
    auth.profile = { id: 'sa-1', role: 'super_admin', school_id: null };
    auth.user = { id: 'sa-1' };
    render(<MemoryRouter initialEntries={['/emr?patientId=pA']}><EmrDashboard /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Lopez, Maria'));
    await fire(new Event('focus'));
    await fire(new Event('offline'));
    await fire(new Event('online'));
    expect(checks()).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Superseding and invalidating pending reads
// ---------------------------------------------------------------------------------------------------------------------
type Ctx = ReturnType<typeof ctx>;
const setVisibility = (state: 'visible' | 'hidden') => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
afterEach(() => setVisibility('visible'));

describe('a pending read is superseded or invalidated; orders stay paused until the NEWEST reply matches', () => {
  it('hold a read, finish remotely, focus again, then release the OLD reply: the old reply is ignored and orders stay read-only', async () => {
    await settled();
    const held = deferred<Ctx>();
    api.getMarAssignmentContext.mockImplementationOnce(() => held.promise);
    await fire(new Event('focus')); // read A held (the case is still active in A's view)
    await waitFor(() => expect(last()?.suspended).toBe('checking'));
    api.getMarAssignmentContext.mockResolvedValue(ctx('completed')); // finished remotely
    await fire(new Event('focus')); // must start read B even though A is still pending
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_read_only' } }));
    await act(async () => { held.resolve(ctx('in_progress')); }); // old reply released late
    expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_read_only' } });
    expect(seen.slice(seen.findIndex((x) => (x as Seen).access.reason === 'attempt_read_only')).every((x) => !(x as Seen).access.allowed)).toBe(true);
  });

  it('a second return while the first read is pending starts a newer read (never skipped)', async () => {
    await settled();
    const held = deferred<Ctx>();
    api.getMarAssignmentContext.mockImplementationOnce(() => held.promise);
    const before = checks();
    await fire(new Event('focus'));
    await fire(new Event('focus'));
    expect(checks()).toBe(before + 2);
  });

  it.each([
    ['tab hidden', () => { setVisibility('hidden'); return fire(new Event('visibilitychange'), document); }],
    ['pagehide', () => fire(new Event('pagehide'))],
    ['offline', () => fire(new Event('offline'))],
  ] as const)('%s invalidates a pending read: its reply is ignored, orders stay paused with Retry', async (_l, invalidate) => {
    await settled();
    const held = deferred<Ctx>();
    api.getMarAssignmentContext.mockImplementationOnce(() => held.promise);
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('checking'));
    await invalidate();
    await waitFor(() => expect(last()?.suspended).not.toBe('checking'));
    await act(async () => { held.resolve(ctx('in_progress')); }); // the old "still active" reply must NOT resume ordering
    expect(last()?.suspended).not.toBeNull();
    expect(last()?.suspended === 'check_failed' || last()?.suspended === 'offline').toBe(true);
  });

  it('pageshow (incl. back/forward-cache restore) re-checks and resumes only on a matching reply', async () => {
    await settled();
    await fire(new Event('pagehide'));
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'));
    const before = checks();
    await fire(new Event('pageshow'));
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });

  it('coming back to a hidden tab (visible again) re-checks; Retry check works on an unconfirmed read', async () => {
    await settled();
    setVisibility('hidden');
    await fire(new Event('visibilitychange'), document);
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'));
    const before = checks();
    await act(async () => { fireEvent.click(screen.getByTestId('retry-check')); });
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });

  it.each([
    ['another assignment', { assignmentId: 'asg-OTHER' }],
    ['another school', { schoolId: 'school-OTHER' }],
    ['another stage', { roomId: 9999 }],
    ['another patient', { patientId: 'pOTHER' }],
  ] as const)('a reply naming %s never resumes ordering (unresolved, read-only)', async (_l, over) => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue({ ...ctx('in_progress'), ...over });
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBeNull());
    expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
  });

  it('the same active attempt keeps the Orders tab mounted through hide, return and reconnect (draft preserved)', async () => {
    await settled();
    const mountId = last()!.mountId;
    await fire(new Event('offline'));
    await fire(new Event('online'));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
    setVisibility('hidden');
    await fire(new Event('visibilitychange'), document);
    setVisibility('visible');
    await fire(new Event('visibilitychange'), document);
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
    expect(seen.every((x) => (x as Seen).mountId === mountId)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Unconfirmed reads, strict school, no automatic reads offline / between pagehide and pageshow
// ---------------------------------------------------------------------------------------------------------------------
type Opts = { onUnconfirmed?: (r: string) => void };
describe('an unconfirmed read keeps the draft; a confirmed mismatch or completion clears it', () => {
  it.each(['student', 'test_user'])('%s: a FAILED lookup (reported as unconfirmed) pauses actions with Retry check, keeps the last status and the mounted form', async (role) => {
    await settled(role);
    const mountId = last()!.mountId;
    api.getMarAssignmentContext.mockImplementationOnce(async (..._a: unknown[]) => { (_a[5] as Opts).onUnconfirmed?.('the room lookup failed'); return null; });
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'));
    expect(last()?.access).toMatchObject({ allowed: true }); // last confirmed status kept: the draft stays
    api.getMarAssignmentContext.mockResolvedValue(ctx('in_progress'));
    await act(async () => { fireEvent.click(screen.getByTestId('retry-check')); });
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
    expect(seen.every((x) => (x as Seen).mountId === mountId)).toBe(true);
  });

  it.each([['empty string', ''], ['missing (null)', null], ['whitespace', '   ']])('a reply with an %s status is unconfirmed (never active, never read-only)', async (_l, status) => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue({ ...ctx('in_progress'), status });
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBe('check_failed'));
    expect(last()?.access).toMatchObject({ allowed: true });
  });

  it('a CONFIRMED absence (read fine, nothing matches) clears the form: unresolved and read-only', async () => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue(null);
    await fire(new Event('focus'));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: false, reason: 'attempt_unresolved' } }));
  });

  it.each([['missing school on the reply', { schoolId: '' }], ['different school', { schoolId: 'school-OTHER' }]])('a classroom learner needs a MATCHING school: %s -> unresolved', async (_l, over) => {
    await settled();
    api.getMarAssignmentContext.mockResolvedValue({ ...ctx('in_progress'), ...over });
    await fire(new Event('focus'));
    await waitFor(() => expect(last()?.suspended).toBeNull());
    expect(last()?.access).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
  });
});

describe('no automatic reads while offline or between pagehide and pageshow', () => {
  it('offline: focus, visibility and the completion signal do not read; the manual Retry check does; reconnect reads once', async () => {
    await settled();
    await fire(new Event('offline'));
    await waitFor(() => expect(last()?.suspended).toBe('offline'));
    const before = checks();
    await fire(new Event('focus'));
    setVisibility('visible');
    await fire(new Event('visibilitychange'), document);
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'nursebot:assignment-completed', newValue: JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-1', at: 9 }) })); });
    expect(checks()).toBe(before);
    await act(async () => { fireEvent.click(screen.getByTestId('retry-check')); }); // user-initiated
    await waitFor(() => expect(checks()).toBe(before + 1));
    const mid = checks();
    await fire(new Event('online'));
    await waitFor(() => expect(checks()).toBe(mid + 1));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });

  it('between pagehide and pageshow nothing reads automatically; pageshow reads once', async () => {
    await settled();
    await fire(new Event('pagehide'));
    const before = checks();
    await fire(new Event('focus'));
    await fire(new Event('online'));
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'nursebot:assignment-completed', newValue: JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-1', at: 10 }) })); });
    expect(checks()).toBe(before);
    await fire(new Event('pageshow'));
    await waitFor(() => expect(checks()).toBe(before + 1));
    await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
  });

  it.each(['student', 'test_user'])('%s: opening the chart while offline makes no automatic status read; reconnect reads and resumes', async (role) => {
    Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => false });
    try {
      await renderAs(role);
      await waitFor(() => expect(last()?.suspended).toBe('offline'));
      expect(checks()).toBe(1); // only the chart-link authorization read; no status read
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
      await fire(new Event('online'));
      await waitFor(() => expect(checks()).toBe(2));
      await waitFor(() => expect(last()).toMatchObject({ suspended: null, access: { allowed: true } }));
    } finally {
      Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => true });
    }
  });
});


it('waits for the first assignment check before reporting a genuinely missing medication snapshot',async()=>{
  const pending=deferred<ReturnType<typeof ctx>>();
  api.getMarAssignmentContext.mockResolvedValueOnce(ctx('completed')).mockReturnValue(pending.promise);
  auth.profile={id:'u-1',role:'student',school_id:'school-1'};
  auth.user={id:'u-1'};
  render(<MemoryRouter initialEntries={['/emr?assignmentId=asg-1&roomId=3102&tab=mar']}><EmrDashboard /></MemoryRouter>);
  await waitFor(()=>expect(checks()).toBeGreaterThan(0));
  const mar=await screen.findByRole('tab',{name:'MAR'});
  fireEvent.mouseDown(mar,{button:0});
  expect(screen.queryByText(/Medication history is unavailable/)).toBeNull();
  expect(await screen.findByText('Loading medication history…')).toBeInTheDocument();
  await act(async()=>pending.resolve(ctx('completed')));
  expect(await screen.findByText(/no immutable MAR snapshot/)).toBeInTheDocument();
});

it('keeps a visited Orders writer mounted when switching tabs and returning', async () => {
  await settled();
  const original = last()?.mountId;
  fireEvent.mouseDown(screen.getByRole('tab', {name:'Labs'}), {button:0});
  await waitFor(() => expect(screen.getByRole('tab', {name:'Labs'})).toHaveAttribute('data-state','active'));
  fireEvent.mouseDown(screen.getByRole('tab', {name:'Orders'}), {button:0});
  await waitFor(() => expect(screen.getByRole('tab', {name:'Orders'})).toHaveAttribute('data-state','active'));
  expect(last()?.mountId).toBe(original);
});

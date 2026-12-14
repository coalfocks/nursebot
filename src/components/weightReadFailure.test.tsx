import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

// Banner + Vitals tab against one shared, throwing vitals read: a failed read shows "Unavailable" + Retry (never the
// stale record weight), a confirmed empty read falls back to the record, and chart switches never leak state.
const { api, auth, server } = vi.hoisted(() => ({
  api: { listVitals: vi.fn(), listFlowsheetVitals: vi.fn(), getRoomContext: vi.fn(), updateVitalRow: vi.fn(), addVitals: vi.fn() },
  auth: { profile: { id: 'learner-b', role: 'student' }, user: { id: 'learner-b' } },
  server: { down: false, rows: {} as Record<string, VitalSigns[]> },
}));
vi.mock('../features/emr/lib/api', () => ({ emrApi: api }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../lib/supabase', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

import { CasePatientBanner } from './CasePatientBanner';
import { VitalSignsComponent } from '../features/emr/components/VitalSigns';
import { useResolvedPatientWeight } from '../hooks/useResolvedPatientWeight';
import { resetChartVitalsForTests } from '../features/emr/lib/chartVitalsRead';

// Synthetic charts shaped like the preview seed (room 402 record 16.2 kg + a 12 kg correction effective after the OLD
// attempt started; 101 / L&D 01 without a record weight and only post-start weight corrections).
const patient = (key: string, roomId: number, weightKg?: number): Patient =>
  ({ id: `p${key}`, roomId, room: `SYN-${key}`, mrn: `SYN-${key}`, firstName: 'Synthetic', lastName: `Header${key}`, dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], weightKg } as Patient);
const P402 = patient('402', 9402, 16.2);
const P101 = patient('101', 9101);
const PLD01 = patient('LD01', 9111);
const vital = (id: string, p: Patient, weight?: number): VitalSigns =>
  ({ id, patientId: p.id, timestamp: '2026-10-02T06:15:00Z', heartRate: 108, weight, overrideScope: 'room', roomId: p.roomId } as VitalSigns);
// What the cutoff-scoped server read returns per attempt (patient|assignment).
const FRESH_402 = 'fresh-402';
const OLD_402 = 'old-402';
const seedServer = () => {
  server.down = false;
  server.rows = {
    [`${P402.id}|${FRESH_402}`]: [vital('c-0615', P402, 12), vital('b-0545', P402)],
    [`${P402.id}|${OLD_402}`]: [vital('b-0545', P402), vital('b-0615', P402)], // the 12 kg correction is after Case Start
    [`${P101.id}|old-101`]: [vital('b-101', P101)],
    [`${P101.id}|fresh-101`]: [vital('c-101', P101, 78)],
    [`${PLD01.id}|old-ld01`]: [vital('b-ld01', PLD01)],
    [`${PLD01.id}|fresh-ld01`]: [vital('c-ld01', PLD01, 76)],
  };
};

function Banner({ chart, assignmentId }: { chart: Patient | null; assignmentId: string }) {
  // Same wiring as AssignmentView.
  const { weight, retry } = useResolvedPatientWeight(chart, assignmentId, chart?.roomId ?? null);
  return <CasePatientBanner roomNumber={chart?.room ?? '—'} patient={chart} weight={weight} onRetryWeight={retry} onBack={() => {}} />;
}

const bannerWeight = () => screen.getByTestId('banner-weight').textContent ?? '';

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetChartVitalsForTests();
  seedServer();
  api.getRoomContext.mockResolvedValue({ data: null, error: null });
  api.addVitals.mockResolvedValue(undefined);
  api.listFlowsheetVitals.mockImplementation(async (pid: string, aid?: string) => {
    if (server.down) throw new Error('Unable to load vitals');
    return server.rows[`${pid}|${aid}`] ?? [];
  });
  // Legacy swallowing read: must no longer feed weight (it turns a failure into "no vitals").
  api.listVitals.mockResolvedValue([]);
});
afterEach(() => resetChartVitalsForTests());

describe('learner banner weight', () => {
  it('failed vitals read: Unavailable (not the stale 16.2 kg record), Retry recovers the current 12 kg', async () => {
    server.down = true;
    render(<Banner chart={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(bannerWeight()).toContain('Unavailable'));
    expect(bannerWeight()).not.toContain('16.2');
    expect(bannerWeight()).not.toMatch(/Not recorded|N\/A/);
    server.down = false;
    fireEvent.click(screen.getByTestId('banner-weight-retry'));
    await waitFor(() => expect(bannerWeight()).toBe('12 kg'));
    expect(screen.queryByTestId('banner-weight-retry')).toBeNull();
  });

  it('successful read with no rows: the record fallback applies (confirmed empty)', async () => {
    server.rows[`${P402.id}|${FRESH_402}`] = [];
    render(<Banner chart={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(bannerWeight()).toBe('16.2 kg'));
    expect(screen.queryByTestId('banner-weight-retry')).toBeNull();
  });

  it('rows present: the charted weight wins over the record', async () => {
    render(<Banner chart={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(bannerWeight()).toBe('12 kg'));
  });

  it('chart switch resets the failure state; a late answer for the previous chart is ignored', async () => {
    let releaseA!: () => void;
    api.listFlowsheetVitals.mockImplementationOnce(
      () => new Promise((_, reject) => (releaseA = () => reject(new Error('Unable to load vitals')))),
    );
    const { rerender } = render(<Banner chart={P402} assignmentId={FRESH_402} />);
    expect(bannerWeight()).toBe('…');
    rerender(<Banner chart={P101} assignmentId="fresh-101" />);
    await waitFor(() => expect(bannerWeight()).toBe('78 kg'));
    await act(async () => releaseA()); // 402's failure arrives after the switch
    expect(bannerWeight()).toBe('78 kg');
    expect(screen.queryByTestId('banner-weight-retry')).toBeNull();

    // A failure on one chart does not follow the learner to the next one.
    server.down = true;
    rerender(<Banner chart={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(bannerWeight()).toContain('Unavailable'));
    server.down = false;
    rerender(<Banner chart={PLD01} assignmentId="fresh-ld01" />);
    await waitFor(() => expect(bannerWeight()).toBe('76 kg'));
  });

  it('out-of-order responses on fast switching: only the current chart answer is shown', async () => {
    const pending: Record<string, (rows: VitalSigns[]) => void> = {};
    api.listFlowsheetVitals.mockImplementation((pid: string) => new Promise((resolve) => (pending[pid] = resolve)));
    const { rerender } = render(<Banner chart={P402} assignmentId={FRESH_402} />);
    rerender(<Banner chart={P101} assignmentId="fresh-101" />);
    await act(async () => pending[P101.id]([vital('c-101', P101, 78)]));
    await act(async () => pending[P402.id]([vital('c-0615', P402, 12)])); // older request answers last
    expect(bannerWeight()).toBe('78 kg');
  });
});

describe('Vitals tab weight + shared state', () => {
  it('failed read: Vitals shows Unavailable + an error (not "No data"); Retry recovers', async () => {
    server.down = true;
    render(<VitalSignsComponent patient={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('Unavailable'));
    expect(screen.getByTestId('vitals-weight')).not.toHaveTextContent('16.2');
    expect(screen.getByTestId('vitals-weight-source')).toHaveTextContent('Vitals could not be loaded');
    expect(screen.getByTestId('vitals-load-error')).toBeInTheDocument();
    expect(screen.queryByText('No data')).toBeNull();
    server.down = false;
    fireEvent.click(screen.getByTestId('vitals-weight-retry'));
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('12 kg'));
    await waitFor(() => expect(screen.queryByTestId('vitals-load-error')).toBeNull());
    expect(screen.getByTestId('vitals-weight-source')).toHaveTextContent('Latest charted weight');
  });

  it('confirmed empty read in Vitals: record fallback with its source', async () => {
    server.rows[`${P402.id}|${FRESH_402}`] = [];
    render(<VitalSignsComponent patient={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('16.2 kg'));
    expect(screen.getByTestId('vitals-weight-source')).toHaveTextContent(/patient record/i);
    expect(screen.queryByTestId('vitals-load-error')).toBeNull();
  });

  it('banner and Vitals share one resolved state: one Retry (from Vitals) recovers both', async () => {
    server.down = true;
    render(
      <>
        <Banner chart={P402} assignmentId={FRESH_402} />
        <VitalSignsComponent patient={P402} assignmentId={FRESH_402} />
      </>,
    );
    await waitFor(() => expect(bannerWeight()).toContain('Unavailable'));
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('Unavailable'));
    server.down = false;
    fireEvent.click(screen.getByTestId('vitals-load-retry'));
    await waitFor(() => expect(bannerWeight()).toBe('12 kg'));
    expect(screen.getByTestId('vitals-weight')).toHaveTextContent('12 kg');
  });

  it('Vitals chart switch drops the previous failure', async () => {
    server.down = true;
    const { rerender } = render(<VitalSignsComponent patient={P402} assignmentId={FRESH_402} />);
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('Unavailable'));
    server.down = false;
    rerender(<VitalSignsComponent patient={P101} assignmentId="fresh-101" />);
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent('78 kg'));
    expect(screen.queryByTestId('vitals-load-error')).toBeNull();
  });
});

describe('existing vs fresh sessions unchanged (successful reads)', () => {
  it.each([
    ['OLD 402 (correction after Case Start)', P402, OLD_402, '16.2 kg'],
    ['FRESH 402', P402, FRESH_402, '12 kg'],
    ['OLD 101', P101, 'old-101', 'Not recorded'],
    ['FRESH 101', P101, 'fresh-101', '78 kg'],
    ['OLD L&D 01', PLD01, 'old-ld01', 'Not recorded'],
    ['FRESH L&D 01', PLD01, 'fresh-ld01', '76 kg'],
  ])('%s: banner == Vitals == %s', async (_label, chart, assignmentId, expected) => {
    render(
      <>
        <Banner chart={chart} assignmentId={assignmentId} />
        <VitalSignsComponent patient={chart} assignmentId={assignmentId} />
      </>,
    );
    await waitFor(() => expect(bannerWeight()).toBe(expected));
    await waitFor(() => expect(screen.getByTestId('vitals-weight')).toHaveTextContent(expected));
    expect(api.listFlowsheetVitals).toHaveBeenCalledWith(chart.id, assignmentId, chart.roomId, expect.anything());
  });
});

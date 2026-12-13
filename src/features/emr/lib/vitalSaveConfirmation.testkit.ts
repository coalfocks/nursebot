/**
 * TEST-ONLY (imported by *.test.tsx files, never by app code): an in-memory stand-in for the flowsheet write/read RPCs
 * with the server's idempotency rule (same request key -> the first row, checked before the version CAS), plus one shared
 * confirm-after-save suite run against every vitals editor (Flowsheet correct/add, Overview Edit vitals, Data Table).
 */
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, type Mock } from 'vitest';
import type { VitalSigns } from './types';
import { resolveFlowsheetVitals, type FlowsheetValues } from './vitalFlowsheet';
import { sortVitalsLatestFirst } from './vitalSelection';

const FIELD: Record<string, keyof VitalSigns> = {
  temperature: 'temperatureRaw',
  blood_pressure_systolic: 'bloodPressureSystolic',
  blood_pressure_diastolic: 'bloodPressureDiastolic',
  heart_rate: 'heartRate',
  respiratory_rate: 'respiratoryRate',
  oxygen_saturation: 'oxygenSaturation',
  oxygen_device: 'oxygenDevice',
  oxygen_flow_lpm: 'oxygenFlowLpm',
  pain: 'pain',
  weight: 'weight',
  height: 'height',
};

const applyValues = (base: VitalSigns, values: FlowsheetValues): VitalSigns => {
  const next: Record<string, unknown> = { ...base };
  for (const [column, value] of Object.entries(values)) {
    next[FIELD[column]] = value === null ? undefined : value;
    if (column === 'temperature') next.temperature = value === null ? undefined : value;
  }
  return next as unknown as VitalSigns;
};

type WriteInput = {
  vitalId?: string;
  patientId: string;
  roomId: number;
  baseVersion?: number;
  collectedAt?: string;
  values: FlowsheetValues;
  clientRequestId?: string;
};

export type FakeVitalServer = ReturnType<typeof createFakeVitalServer>;

export const createFakeVitalServer = (seed: VitalSigns[]) => {
  let rows: VitalSigns[] = seed.map((row) => ({ ...row }));
  let lagged: VitalSigns[] | null = null;
  let seq = 0;
  let release: (() => void) | null = null;
  let hold: Promise<void> | null = null;
  const writes: WriteInput[] = [];
  const mode = { loseResponse: false, omitId: false, omitVersion: false, misreportId: false, dropWrite: false, readFails: false };

  const respond = (row: VitalSigns) => {
    if (mode.loseResponse) throw new TypeError('Failed to fetch');
    return { ok: true as const, vital: row, rowId: mode.omitId ? null : mode.misreportId ? `${row.id}-not-stored` : row.id, rowVersion: mode.omitVersion ? null : row.version ?? 1 };
  };

  const server = {
    mode,
    writes,
    rows: () => rows,
    rowsWithKey: (key: string) => rows.filter((row) => row.clientRequestId === key),
    /** Reads return the rows as they were now (a write after this is not visible) until setReadLag(false). */
    setReadLag(on: boolean) {
      lagged = on ? rows.map((row) => ({ ...row })) : null;
    },
    /** Hold every write until releaseWrites(). */
    holdWrites() {
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });
    },
    async releaseWrites() {
      const r = release;
      hold = null;
      release = null;
      await act(async () => {
        r?.();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    async correct(input: WriteInput) {
      writes.push(input);
      if (hold) await hold;
      if (mode.dropWrite) throw new TypeError('Failed to fetch');
      const replay = input.clientRequestId ? rows.find((row) => row.clientRequestId === input.clientRequestId) : undefined;
      if (replay) return respond(replay); // idempotent: same key -> the first row, before the version CAS
      const original = rows.find((row) => row.id === input.vitalId);
      if (!original || (original.version ?? 1) !== input.baseVersion || rows.some((row) => row.correctsVitalId === original.id && row.roomId === input.roomId)) {
        return { ok: false as const, kind: 'conflict' as const, message: 'Someone else changed this reading.' };
      }
      seq += 1;
      const row: VitalSigns = {
        ...applyValues(original, input.values),
        id: `srv-${seq}`,
        roomId: input.roomId,
        overrideScope: 'room',
        correctsVitalId: original.id,
        version: (original.version ?? 1) + 1,
        flowsheetExactRoom: true,
        effectiveFrom: '2026-12-13T05:00:00Z',
        editedBy: 'sa',
        clientRequestId: input.clientRequestId ?? null,
        timestamp: original.timestamp,
      };
      rows = [...rows, row];
      return respond(row);
    },
    async add(input: WriteInput) {
      writes.push(input);
      if (hold) await hold;
      if (mode.dropWrite) throw new TypeError('Failed to fetch');
      const replay = input.clientRequestId ? rows.find((row) => row.clientRequestId === input.clientRequestId) : undefined;
      if (replay) return respond(replay);
      seq += 1;
      const row: VitalSigns = {
        ...applyValues({ id: '', patientId: input.patientId, timestamp: input.collectedAt ?? '' } as VitalSigns, input.values),
        id: `srv-${seq}`,
        patientId: input.patientId,
        roomId: input.roomId,
        overrideScope: 'room',
        version: 1,
        correctsVitalId: null,
        flowsheetExactRoom: true,
        effectiveFrom: '2026-12-13T05:00:00Z',
        editedBy: 'sa',
        clientRequestId: input.clientRequestId ?? null,
        timestamp: new Date(input.collectedAt ?? '').toISOString().replace('.000Z', '+00:00'),
      };
      rows = [...rows, row];
      return respond(row);
    },
    async listFlowsheetVitals(patientId: string, _assignmentId?: string, roomId?: number | null) {
      if (mode.readFails) throw new Error('read failed');
      const source = lagged ?? rows;
      return resolveFlowsheetVitals(
        source.filter((row) => row.patientId === patientId).map((row) => ({ ...row })),
        { roomId: roomId ?? null },
      );
    },
    async listVitals(patientId: string, assignmentId?: string, roomId?: number | null) {
      return sortVitalsLatestFirst(await server.listFlowsheetVitals(patientId, assignmentId, roomId));
    },
    install(api: Record<string, Mock>) {
      api.correctFlowsheetVital?.mockImplementation((input: WriteInput) => server.correct(input));
      api.addFlowsheetObservation?.mockImplementation((input: WriteInput) => server.add(input));
      api.listFlowsheetVitals?.mockImplementation((p: string, a?: string, r?: number | null) => server.listFlowsheetVitals(p, a, r));
      api.listVitals?.mockImplementation((p: string, a?: string, r?: number | null) => server.listVitals(p, a, r));
    },
  };
  return server;
};

export interface SaveConfirmationDriver {
  server: FakeVitalServer;
  /** Render chart A and wait until it has loaded. */
  mount(): Promise<void>;
  /** Open the editor and type a change ('zero' = a real 0 value: pain 0 / O2 flow 0). */
  fill(kind: 'normal' | 'zero'): void;
  /** Columns the fill submits, exactly. */
  expected: { normal: FlowsheetValues; zero: FlowsheetValues };
  clickSave(): void;
  editorOpen(): boolean;
  successShown(): boolean;
  /** The typed draft is still in the open editor. */
  draftKept(kind: 'normal' | 'zero'): boolean;
  /** Switch to chart B (another patient/room) and wait until it has loaded. */
  switchToB(): Promise<void>;
}

const warning = () => screen.queryByTestId('vital-save-unconfirmed');
const flush = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
});

const expectStoredExactly = (server: FakeVitalServer, key: string, values: FlowsheetValues) => {
  const [row] = server.rowsWithKey(key);
  expect(row).toBeDefined();
  for (const [column, value] of Object.entries(values)) expect(row[FIELD[column]]).toBe(value === null ? undefined : value);
};

const lastKey = (server: FakeVitalServer) => server.writes.at(-1)?.clientRequestId as string;

/** The confirm-after-save contract, identical for every vitals editor. */
export const defineSaveConfirmationSuite = (makeDriver: () => SaveConfirmationDriver) => {
  it('(a) save returns success + new row id but a fresh read has the previous rows: warning, no success, draft and editor kept', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.setReadLag(true);
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(warning()!.textContent).toContain('Couldn’t confirm this was saved — it may or may not have been recorded.');
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(true);
    expect(d.draftKept('normal')).toBe(true);
    expect(d.server.writes).toHaveLength(1);
  });

  it('(b) response lost after the write was sent: warning; Recheck re-reads without a second write and confirms', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.mode.loseResponse = true;
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(true);
    expect(d.draftKept('normal')).toBe(true);
    d.server.mode.loseResponse = false;
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.editorOpen()).toBe(false);
    expect(d.server.writes).toHaveLength(1);
    expect(d.server.rowsWithKey(lastKey(d.server))).toHaveLength(1);
  });

  it.each(['id', 'version'] as const)('(c) response without the row %s: warning, no success, editor kept', async (missing) => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    if (missing === 'id') d.server.mode.omitId = true;
    else d.server.mode.omitVersion = true;
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(true);
    expect(d.draftKept('normal')).toBe(true);
    // Recheck confirms by the request key once the row is visible.
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes).toHaveLength(1);
  });

  it('(c2) response names row A but the fresh read only has row B with this key (same version/time/values): warning, editor kept', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.mode.misreportId = true;
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(warning()!.textContent).toContain('Couldn’t confirm this was saved — it may or may not have been recorded.');
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(true);
    expect(d.draftKept('normal')).toBe(true);
    expect(d.server.rowsWithKey(lastKey(d.server))).toHaveLength(1); // row B is there, but it is not the returned row
    // Recheck still does not confirm a row other than the one the response named, and never writes.
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await flush();
    expect(d.successShown()).toBe(false);
    expect(warning()).not.toBeNull();
    expect(d.draftKept('normal')).toBe(true);
    expect(d.server.writes).toHaveLength(1);
  });

  it('(d) happy path: fresh read has the returned id + version with exactly the submitted values: success, editor closes', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.clickSave();
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.editorOpen()).toBe(false);
    expect(warning()).toBeNull();
    expect(d.server.writes).toHaveLength(1);
    expect(d.server.writes[0].values).toEqual(d.expected.normal);
    expectStoredExactly(d.server, lastKey(d.server), d.expected.normal);
  });

  it('(d2) fresh read shows a different value under the returned id: warning, not success', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    const write = d.server.correct;
    const add = d.server.add;
    const tamper = async <R extends Awaited<ReturnType<typeof write>> | Awaited<ReturnType<typeof add>>>(result: Promise<R>): Promise<R> => {
      const r = await result;
      if (r.ok) {
        const stored = d.server.rows().find((row) => row.id === r.vital.id)!;
        const [column] = Object.keys(d.expected.normal);
        const field = FIELD[column];
        (stored as unknown as Record<string, unknown>)[field] = 55.5; // server stored something else
      }
      return r;
    };
    d.server.correct = (input) => tamper(write(input));
    d.server.add = (input) => tamper(add(input));
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(true);
  });

  it('(e) zero values (pain 0 / O2 flow 0) are confirmed exactly as 0', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('zero');
    d.clickSave();
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes[0].values).toEqual(d.expected.zero);
    expectStoredExactly(d.server, lastKey(d.server), d.expected.zero);
  });

  it('(f) Recheck confirms later once the read catches up (no second write)', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.setReadLag(true);
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await flush();
    expect(d.successShown()).toBe(false); // still lagging: still unconfirmed
    expect(warning()).not.toBeNull();
    d.server.setReadLag(false);
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.editorOpen()).toBe(false);
    expect(d.server.writes).toHaveLength(1);
  });

  it('(g) retry after a recheck found nothing reuses the request key: no duplicate row', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    const rowsBefore = d.server.rows().length;
    // The write IS recorded, its response is lost, and reads lag: Recheck finds nothing -> Retry is offered.
    d.server.setReadLag(true);
    d.server.mode.loseResponse = true;
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    expect(screen.queryByTestId('vital-save-retry')).toBeNull(); // no retry before a recheck
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await waitFor(() => expect(screen.queryByTestId('vital-save-retry')).not.toBeNull());
    expect(d.server.writes).toHaveLength(1);
    d.server.mode.loseResponse = false;
    d.server.setReadLag(false);
    fireEvent.click(screen.getByTestId('vital-save-retry'));
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes).toHaveLength(2);
    expect(d.server.writes[1].clientRequestId).toBe(d.server.writes[0].clientRequestId);
    expect(d.server.rowsWithKey(d.server.writes[0].clientRequestId!)).toHaveLength(1);
    expect(d.server.rows().length).toBe(rowsBefore + 1);
  });

  it('(g2) retry when the first write really was not recorded records it once', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.mode.dropWrite = true;
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    fireEvent.click(screen.getByTestId('vital-save-recheck'));
    await waitFor(() => expect(screen.queryByTestId('vital-save-retry')).not.toBeNull());
    d.server.mode.dropWrite = false;
    fireEvent.click(screen.getByTestId('vital-save-retry'));
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes.map((w) => w.clientRequestId)).toEqual([d.server.writes[0].clientRequestId, d.server.writes[0].clientRequestId]);
    expect(d.server.rowsWithKey(d.server.writes[0].clientRequestId!)).toHaveLength(1);
  });

  it('(h) switching chart while a save is pending: nothing from A shows on B', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.holdWrites();
    d.clickSave();
    await waitFor(() => expect(d.server.writes).toHaveLength(1));
    await d.switchToB();
    await d.server.releaseWrites();
    await flush();
    expect(warning()).toBeNull();
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(false);
  });

  it('(h2) switching chart while the warning is shown drops it; B shows no warning', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.setReadLag(true);
    d.clickSave();
    await waitFor(() => expect(warning()).not.toBeNull());
    await d.switchToB();
    expect(warning()).toBeNull();
    expect(d.successShown()).toBe(false);
    expect(d.editorOpen()).toBe(false);
  });

  it('(i) double-click Save sends one write', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.holdWrites();
    d.clickSave();
    d.clickSave();
    await flush();
    expect(d.server.writes).toHaveLength(1);
    await d.server.releaseWrites();
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes).toHaveLength(1);
  });

  it('(i2) two clicks in the same tick (before re-render disables Save) still send one write', async () => {
    const d = makeDriver();
    await d.mount();
    d.fill('normal');
    d.server.holdWrites();
    act(() => {
      d.clickSave();
      d.clickSave();
    });
    await flush();
    expect(d.server.writes).toHaveLength(1);
    await d.server.releaseWrites();
    await waitFor(() => expect(d.successShown()).toBe(true));
    expect(d.server.writes).toHaveLength(1);
  });
};

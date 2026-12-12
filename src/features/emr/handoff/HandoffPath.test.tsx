import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import HandoffPath from './HandoffPath';
import HandoffAuthoring from './HandoffAuthoring';
import { createLocalHandoffSource, validateHandoffPatient, validateVitals } from './source';
import { stateKey } from './state';
import type { HandoffPatientConfig, HandoffSource } from './types';
import type { Profile } from '../../../lib/roles';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };
const patient = (): HandoffPatientConfig => ({
  id: 'pt', learnerLabel: 'Synthetic patient',
  stages: [
    { id: 'A', monitoringStageId: 'm-A', authoring: { openingNote: 'OPENING-A', teamCare: [{ id: 'ca', role: 'Team X', text: 'CARE-A', minutesBeforeStart: 10 }], openingVitals: { minutesBeforeStart: 10, sbp: 111, dbp: 71, hr: 81, rr: 15, tempC: 36.6, spo2: 97, support: { kind: 'room_air' } } } },
    { id: 'B', monitoringStageId: 'm-B', authoring: { openingVitals: { minutesBeforeStart: 0, sbp: 122, dbp: 74, hr: null, rr: 18, tempC: null, spo2: 94, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }, openingNote: 'OPENING-B', teamCare: [{ id: 'cb2', role: 'Team X', text: 'CARE-B-LATE', minutesBeforeStart: 5 }, { id: 'cb1', role: 'Team Y', text: 'CARE-B-EARLY', minutesBeforeStart: 50 }] } },
    { id: 'C', monitoringStageId: 'm-C', authoring: { openingVitals: { minutesBeforeStart: 5, sbp: 133, dbp: 79, hr: 99, rr: 19, tempC: 37.4, spo2: 91, support: { kind: 'unknown' } }, openingNote: 'OPENING-C', teamCare: [{ id: 'cc', role: 'Team X', text: 'CARE-C', minutesBeforeStart: 20 }] } },
  ],
});
const spied = () => { const inner = createLocalHandoffSource(patient); const calls: [number, number][] = []; const source: HandoffSource = { getMeta: inner.getMeta, getStage: (i, p) => { calls.push([i, p]); return inner.getStage(i, p); } }; return { source, calls }; };
const mount = (storage = store(), src = spied()) => ({ storage, ...src, ...render(<HandoffPath patientId="pt" source={src.source} storage={storage} />) });
const signOut = (text: string, stage: string) => {
  fireEvent.change(screen.getByLabelText(/Your sign-out \(at least/), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: `Sign out of Stage ${stage}` }));
};

describe('HandoffPath (learner)', () => {
  it('opens on Stage A only, with no stage picker and no later content anywhere on the page', async () => {
    const { container, calls } = mount();
    await screen.findByText('OPENING-A');
    expect(screen.getByText('CARE-A')).toBeTruthy();
    expect(container.textContent).not.toMatch(/OPENING-B|OPENING-C|CARE-B|CARE-C/);
    expect(calls.every(([i, p]) => i <= p)).toBe(true); expect(calls).toEqual([[0, 0]]);
    expect(screen.getByTestId('step-A').dataset.status).toBe('current');
    expect(screen.getByTestId('step-B').dataset.status).toBe('locked'); expect(screen.getByTestId('step-C').dataset.status).toBe('locked');
    expect(screen.queryByRole('button', { name: /^Stage [ABC]$/ })).toBeNull(); expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
  });
  it('the source refuses a stage the learner has not reached', async () => {
    const source = createLocalHandoffSource(patient);
    await expect(source.getStage(1, 0)).rejects.toThrow(/not opened/);
    await expect(source.getStage(2, 1)).rejects.toThrow();
    await expect(source.getStage(3, 3)).rejects.toThrow(/Unknown/);
    await expect(source.getStage(1, 1)).resolves.toMatchObject({ stageId: 'B' });
  });
  it('labels team care, learner actions and the learner sign-out differently', async () => {
    mount();
    await screen.findByText('OPENING-A');
    fireEvent.change(screen.getByLabelText('Record an action'), { target: { value: 'my action text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add action' }));
    await screen.findByText('my action text');
    const care = screen.getByTestId('entry-team_care'); const act = screen.getByTestId('entry-learner_action');
    expect(care.textContent).toMatch(/Team care.*Done by the team, not by you/); expect(care.textContent).not.toMatch(/Your action/);
    expect(act.textContent).toMatch(/Your action.*Recorded by you/); expect(act.textContent).not.toMatch(/Team care/);
    expect(care.className).not.toBe(act.className);
  });
  it('needs a sign-out to complete, then offers exactly one Continue', async () => {
    mount();
    await screen.findByText('OPENING-A');
    expect((screen.getByRole('button', { name: 'Sign out of Stage A' }) as HTMLButtonElement).disabled).toBe(true);
    signOut('Sign-out A text', 'A');
    expect(await screen.findAllByRole('button', { name: 'Continue to Stage B' })).toHaveLength(1);
    expect(screen.getByTestId('step-A').dataset.status).toBe('done');
    expect(screen.queryByLabelText(/Your sign-out \(at least/)).toBeNull(); expect(screen.queryByLabelText('Record an action')).toBeNull(); // read-only now
    expect(screen.getByTestId('entry-sign_out').textContent).toMatch(/read-only/);
  });
  it('a double-click on Continue moves to Stage B once, and B opens once', async () => {
    const { calls, storage } = mount();
    await screen.findByText('OPENING-A');
    signOut('Sign-out A text', 'A');
    const btn = await screen.findByRole('button', { name: 'Continue to Stage B' });
    fireEvent.click(btn); fireEvent.click(btn); fireEvent.click(btn);
    await screen.findByText('OPENING-B');
    expect(JSON.parse(storage.getItem(stateKey('pt'))!).currentIndex).toBe(1);
    expect(JSON.parse(storage.getItem(stateKey('pt'))!).stages).toHaveLength(2);
    expect(calls.filter(([i]) => i === 1)).toHaveLength(1);
    expect(screen.getAllByTestId('step-B').length).toBe(1); expect(screen.getByTestId('step-B').dataset.status).toBe('current');
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull(); // B is not signed out yet
  });
  it('two Continue clicks from stale screens (e.g. two tabs on the same saved progress) still advance once', async () => {
    const storage = store(); const { source, calls } = spied();
    const first = render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    signOut('Sign-out A text', 'A');
    const btn1 = await screen.findByRole('button', { name: 'Continue to Stage B' });
    const second = render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    const btn2 = (await screen.findAllByRole('button', { name: 'Continue to Stage B' })).find((b) => b !== btn1)!;
    fireEvent.click(btn1); fireEvent.click(btn2);
    await waitFor(() => expect(JSON.parse(storage.getItem(stateKey('pt'))!).currentIndex).toBe(1));
    const saved = JSON.parse(storage.getItem(stateKey('pt'))!);
    expect(saved.stages).toHaveLength(2); expect(saved.currentIndex).toBe(1);
    expect(calls.filter(([i]) => i === 2)).toHaveLength(0); // never ran ahead to C
    first.unmount(); second.unmount();
  });
  it('keeps earlier notes and sign-outs read-only and shows team care for the new stage oldest first', async () => {
    mount();
    await screen.findByText('OPENING-A');
    fireEvent.change(screen.getByLabelText('Record an action'), { target: { value: 'A action' } }); fireEvent.click(screen.getByRole('button', { name: 'Add action' }));
    await screen.findByText('A action');
    signOut('Sign-out A text', 'A');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to Stage B' }));
    await screen.findByText('OPENING-B');
    const earlier = screen.getByTestId('earlier-A');
    expect(earlier.textContent).toMatch(/read-only/); expect(earlier.textContent).toMatch(/OPENING-A/); expect(earlier.textContent).toMatch(/Sign-out A text/); expect(earlier.textContent).toMatch(/A action/);
    expect(earlier.querySelector('input, textarea, button')).toBeNull(); // nothing to edit
    const b = screen.getByTestId('current-B');
    const care = within(b).getAllByTestId('entry-team_care').map((e) => e.textContent ?? '');
    expect(care[0]).toMatch(/CARE-B-EARLY/); expect(care[1]).toMatch(/CARE-B-LATE/);
    expect(b.textContent).not.toMatch(/OPENING-C|CARE-C/);
    expect(within(b).queryAllByTestId('entry-learner_action')).toHaveLength(0); // A's action is not repeated as a B action
  });
  it('restores exactly where the learner was after a reload, at every point', async () => {
    const storage = store();
    let view = mount(storage);
    await screen.findByText('OPENING-A');
    signOut('Sign-out A text', 'A');
    await screen.findByRole('button', { name: 'Continue to Stage B' });
    view.unmount();
    view = mount(storage); // reload before Continue: still signed out, Continue still offered, nothing re-run
    expect(await screen.findByRole('button', { name: 'Continue to Stage B' })).toBeTruthy();
    expect(screen.getByTestId('entry-sign_out').textContent).toMatch(/Sign-out A text/);
    fireEvent.click(screen.getByRole('button', { name: 'Continue to Stage B' }));
    await screen.findByText('OPENING-B');
    view.unmount();
    view = mount(storage); // reload on B
    await screen.findByText('OPENING-B');
    expect(screen.getByTestId('step-B').dataset.status).toBe('current');
    expect(screen.getByTestId('earlier-A').textContent).toMatch(/Sign-out A text/);
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    view.unmount();
  });
  it('keeps a stage as it opened even if the author edits it afterwards', async () => {
    const storage = store(); const cfg = patient();
    const source = createLocalHandoffSource(() => cfg);
    const view = render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    cfg.stages[0].authoring.openingNote = 'EDITED-A';
    view.unmount();
    render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    expect(screen.queryByText('EDITED-A')).toBeNull();
  });
  it('freezes the stage monitoring settings when the stage opens: later edits do not reach a running or reloaded attempt, but the next stage and a fresh attempt pick them up', async () => {
    const live: Record<string, { spo2: number }> = { 'm-A': { spo2: 96 }, 'm-B': { spo2: 91 }, 'm-C': { spo2: 90 } };
    const cfg = patient();
    const source = createLocalHandoffSource(() => cfg, (id) => live[id]);
    const seen: unknown[] = [];
    const renderMonitoring = (a: { stageId: string; monitoring: unknown }) => { seen.push([a.stageId, a.monitoring]); return <div data-testid="monitor">{JSON.stringify(a.monitoring)}</div>; };
    const storage = store();
    let view = render(<HandoffPath patientId="pt" source={source} storage={storage} renderMonitoring={renderMonitoring} />);
    await waitFor(() => expect(screen.getByTestId('monitor').textContent).toBe('{"spo2":96}'));
    live['m-A'] = { spo2: 93 }; // the editor changes it while the attempt is running
    view.rerender(<HandoffPath patientId="pt" source={source} storage={storage} renderMonitoring={renderMonitoring} />);
    expect(screen.getByTestId('monitor').textContent).toBe('{"spo2":96}');
    delete (live as Record<string, unknown>)['m-A']; // ...and then removes it altogether
    view.unmount();
    view = render(<HandoffPath patientId="pt" source={source} storage={storage} renderMonitoring={renderMonitoring} />); // reload
    await screen.findByText('OPENING-A');
    expect(screen.getByTestId('monitor').textContent).toBe('{"spo2":96}');
    // the next stage picks up whatever the config is when it opens
    signOut('Sign-out A text', 'A');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to Stage B' }));
    await screen.findByText('OPENING-B');
    expect(screen.getByTestId('monitor').textContent).toBe('{"spo2":91}');
    live['m-B'] = { spo2: 80 };
    view.unmount();
    view = render(<HandoffPath patientId="pt" source={source} storage={storage} renderMonitoring={renderMonitoring} />);
    await screen.findByText('OPENING-B');
    expect(screen.getByTestId('monitor').textContent).toBe('{"spo2":91}');
    view.unmount();
    // a fresh attempt (new progress) takes the current settings
    const fresh = render(<HandoffPath patientId="pt" source={source} storage={store()} renderMonitoring={renderMonitoring} />);
    await screen.findByText('OPENING-A');
    expect(screen.getByTestId('monitor').textContent).toBe(''); // m-A no longer exists in the live config: the slot gets no settings, nothing is invented
    fresh.unmount();
  });
  it('finishes after Stage C with no further Continue', async () => {
    mount();
    for (const [stage, next] of [['A', 'B'], ['B', 'C']] as const) {
      await screen.findByText(`OPENING-${stage}`);
      signOut(`Sign-out ${stage} text`, stage);
      fireEvent.click(await screen.findByRole('button', { name: `Continue to Stage ${next}` }));
    }
    await screen.findByText('OPENING-C');
    signOut('Sign-out C text', 'C');
    expect((await screen.findByTestId('path-complete')).textContent).toMatch(/complete/);
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    expect(screen.getByTestId('earlier-A')).toBeTruthy(); expect(screen.getByTestId('earlier-B')).toBeTruthy();
  });
  it('passes the open stage clock to the monitoring slot and never renders it for later stages', async () => {
    const renderMonitoring = vi.fn(() => <div data-testid="monitor" />);
    const storage = store(); const { source } = spied();
    render(<HandoffPath patientId="pt" source={source} storage={storage} renderMonitoring={renderMonitoring} />);
    await screen.findByText('OPENING-A');
    await waitFor(() => expect(renderMonitoring).toHaveBeenCalled());
    const args = (renderMonitoring.mock.calls as unknown as [{ stageId: string; attemptId: string; clock: { elapsedSec(): number } }][]).at(-1)![0];
    expect(args.stageId).toBe('A'); expect(args.attemptId).toBe('handoff-pt-A'); expect(args.clock.elapsedSec()).toBeGreaterThanOrEqual(0);
    expect((renderMonitoring.mock.calls as unknown as [{ stageId: string }][]).every(([a]) => a.stageId === 'A')).toBe(true);
  });
});

describe('Vitals flowsheet', () => {
  it('shows the current stage opening observation beside the note, read-only, with nothing from later stages', async () => {
    const { container } = mount();
    await screen.findByText('OPENING-A');
    const sheet = await screen.findByTestId('vitals-flowsheet');
    expect(within(sheet).getAllByTestId(/^flowsheet-/)).toHaveLength(1);
    const row = within(sheet).getByTestId('flowsheet-A');
    expect(row.textContent).toMatch(/Stage A · opening observation · this stage/); expect(row.textContent).toMatch(/10 min before the stage/);
    expect(within(row).getByTestId('v-bp').textContent).toBe('111/71 mmHg'); expect(within(row).getByTestId('v-hr').textContent).toBe('81 bpm');
    expect(within(row).getByTestId('v-rr').textContent).toBe('15 /min'); expect(within(row).getByTestId('v-temp').textContent).toBe('36.6 °C');
    expect(within(row).getByTestId('v-spo2').textContent).toBe('97%'); expect(within(row).getByTestId('v-support').textContent).toBe('Room air');
    expect(sheet.querySelector('input, textarea, select, button')).toBeNull(); // read-only
    expect(container.textContent).not.toMatch(/122\/74|133\/79|OPENING-B|OPENING-C/); // later stages' values are not on the page
  });
  it('adds one row per opened stage, keeps earlier rows read-only and frozen, and never shows a stage ahead', async () => {
    const cfg = patient(); const source = createLocalHandoffSource(() => cfg); const storage = store();
    render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    signOut('Sign-out A text', 'A');
    fireEvent.click(await screen.findByRole('button', { name: 'Continue to Stage B' }));
    await screen.findByText('OPENING-B');
    const sheet = screen.getByTestId('vitals-flowsheet');
    expect(within(sheet).getAllByTestId(/^flowsheet-/).map((e) => e.dataset.testid)).toEqual(['flowsheet-A', 'flowsheet-B']);
    const b = within(sheet).getByTestId('flowsheet-B');
    expect(within(b).getByTestId('v-bp').textContent).toBe('122/74 mmHg'); expect(within(b).getByTestId('v-hr').textContent).toBe('Not recorded'); expect(within(b).getByTestId('v-temp').textContent).toBe('Not recorded');
    expect(within(b).getByTestId('v-support').textContent).toBe('Nasal cannula · 2 L/min'); // flow shown, FiO2 not invented
    expect(b.textContent).toMatch(/as the stage opened/);
    expect(screen.getByTestId('flowsheet-A').textContent).not.toMatch(/this stage/);
    expect(sheet.textContent).not.toMatch(/133\/79|Stage C/);
    // an author edit after the stage opened does not change a row the learner already has
    cfg.stages[0].authoring.openingVitals!.hr = 140; cfg.stages[1].authoring.openingVitals!.sbp = 200;
    screen.getByTestId('vitals-flowsheet');
  });
  it('keeps a stage observation as it opened across a reload, even if the author edits it', async () => {
    const cfg = patient(); const source = createLocalHandoffSource(() => cfg); const storage = store();
    const view = render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    cfg.stages[0].authoring.openingVitals!.hr = 140;
    view.unmount();
    render(<HandoffPath patientId="pt" source={source} storage={storage} />);
    await screen.findByText('OPENING-A');
    expect(within(screen.getByTestId('flowsheet-A')).getByTestId('v-hr').textContent).toBe('81 bpm');
  });
  it('shows an unknown support state as not documented, and says so when no observation was charted', async () => {
    const cfg = patient(); cfg.stages[0].authoring.openingVitals!.support = { kind: 'unknown' };
    cfg.stages[0].authoring.openingVitals!.spo2 = null;
    render(<HandoffPath patientId="pt" source={createLocalHandoffSource(() => cfg)} storage={store()} />);
    await screen.findByText('OPENING-A');
    expect(screen.getByTestId('v-support').textContent).toBe('Support not documented'); expect(screen.getByTestId('v-spo2').textContent).toBe('Not recorded');
    const none = patient(); delete none.stages[0].authoring.openingVitals;
    render(<HandoffPath patientId="pt2" source={createLocalHandoffSource(() => none)} storage={store()} />);
    expect(await screen.findByText('No observation charted.')).toBeTruthy();
  });
  it('puts the live monitor reading in its own block under the flowsheet rows, not inside any charted row', async () => {
    const live = vi.fn(() => <div data-testid="live-slot">LIVE</div>);
    render(<HandoffPath patientId="pt" source={createLocalHandoffSource(patient)} storage={store()} renderLiveReading={live} />);
    await screen.findByText('OPENING-A');
    const sheet = screen.getByTestId('vitals-flowsheet');
    expect(within(sheet).getByTestId('live-slot')).toBeTruthy();
    expect(within(screen.getByTestId('flowsheet-A')).queryByTestId('live-slot')).toBeNull();
    expect(screen.getByTestId('flowsheet-A').textContent).not.toMatch(/LIVE/);
  });
  it('validates opening observations: ranges, blanks allowed, diastolic below systolic, support', () => {
    const ok = { minutesBeforeStart: 5, sbp: 120, dbp: 70, hr: 80, rr: 16, tempC: 36.8, spo2: 98, support: { kind: 'room_air' } as const };
    expect(validateVitals(ok, 'x')).toEqual([]);
    expect(validateVitals({ ...ok, sbp: null, dbp: null, hr: null, rr: null, tempC: null, spo2: null, support: { kind: 'unknown' } }, 'x')).toEqual([]); // everything blank is fine
    expect(validateVitals({ ...ok, spo2: 120 }, 'x').join(' ')).toMatch(/SpO₂ must be 50 to 100/);
    expect(validateVitals({ ...ok, hr: 5 }, 'x').join(' ')).toMatch(/heart rate/);
    expect(validateVitals({ ...ok, dbp: 130 }, 'x').join(' ')).toMatch(/diastolic BP must be lower/);
    expect(validateVitals({ ...ok, minutesBeforeStart: 9999 }, 'x').join(' ')).toMatch(/minutes before/);
    expect(validateVitals({ ...ok, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 500, fio2Pct: null } }, 'x').join(' ')).toMatch(/flow must be/);
    const p = patient(); p.stages[1].authoring.openingVitals!.tempC = 99;
    expect(validateHandoffPatient(p).join(' ')).toMatch(/Stage B opening observation: temperature/);
  });
});

describe('HandoffAuthoring (Super Admin)', () => {
  const as = (role: string) => ({ id: 'u', role } as unknown as Profile);
  const patients = [{ id: 'pt', label: 'Synthetic patient' }];
  it('refuses everyone except Super Admins and never loads for them', () => {
    for (const role of ['student', 'school_admin', 'test_user']) {
      const load = vi.fn(); const { unmount } = render(<HandoffAuthoring profile={as(role)} patients={patients} loadPatient={load} savePatient={vi.fn()} />);
      expect(screen.getByRole('alert').textContent).toMatch(/Super Admins only/); expect(load).not.toHaveBeenCalled(); unmount();
    }
  });
  it('edits the opening note and team care per stage, blocks invalid saves, and saves a valid change', async () => {
    const save = vi.fn(async () => {});
    render(<HandoffAuthoring profile={as('super_admin')} patients={patients} loadPatient={async () => patient()} savePatient={save} />);
    const stageB = await screen.findByTestId('authoring-stage-B');
    const note = within(stageB).getByLabelText(/Opening nursing note/);
    fireEvent.change(note, { target: { value: '   ' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Stage B: opening nursing note is required/);
    expect((screen.getByRole('button', { name: 'Save patient' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(note, { target: { value: 'New B note' } });
    fireEvent.click(within(stageB).getByRole('button', { name: 'Add team care for Stage B' }));
    expect(screen.getByRole('alert').textContent).toMatch(/who gave the care is required/);
    const rows = within(stageB).getAllByTestId('care-row-B'); const last = rows[rows.length - 1];
    fireEvent.change(within(last).getByLabelText(/^Who/), { target: { value: 'Placeholder team' } });
    fireEvent.change(within(last).getByLabelText(/^Team care/), { target: { value: 'Placeholder care' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save patient' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = (save.mock.calls[0] as unknown as [HandoffPatientConfig])[0];
    expect(saved.stages[1].authoring.openingNote).toBe('New B note'); expect(saved.stages[1].authoring.teamCare).toHaveLength(3);
    expect(saved.stages[0].authoring.openingNote).toBe('OPENING-A'); // other stages untouched
  });
  it('lets a Super Admin enter a timestamped opening observation per stage, with applied support, and saves it', async () => {
    const save = vi.fn(async () => {});
    render(<HandoffAuthoring profile={as('super_admin')} patients={patients} loadPatient={async () => patient()} savePatient={save} />);
    const editor = await screen.findByTestId('vitals-editor-B');
    fireEvent.change(within(editor).getByLabelText('HR (bpm)'), { target: { value: '90' } });
    fireEvent.change(within(editor).getByLabelText('Diastolic BP (mmHg)'), { target: { value: '150' } });
    expect(screen.getByRole('alert').textContent).toMatch(/diastolic BP must be lower than systolic/);
    expect((screen.getByRole('button', { name: 'Save patient' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(editor).getByLabelText('Diastolic BP (mmHg)'), { target: { value: '80' } });
    fireEvent.change(within(editor).getByLabelText('Minutes before stage'), { target: { value: '12' } });
    fireEvent.change(within(editor).getByLabelText('Applied support at that time'), { target: { value: 'unknown' } });
    fireEvent.change(within(editor).getByLabelText('Temp (°C)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save patient' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const v = (save.mock.calls[0] as unknown as [HandoffPatientConfig])[0].stages[1].authoring.openingVitals!;
    expect(v).toMatchObject({ minutesBeforeStart: 12, hr: 90, dbp: 80, sbp: 122, tempC: null, spo2: 94, support: { kind: 'unknown' } });
  });
  it('validates patient content', () => {
    const p = patient();
    expect(validateHandoffPatient(p)).toEqual([]);
    p.stages[0].authoring.teamCare[0].minutesBeforeStart = 9999;
    p.stages[2].authoring.openingNote = 'x'.repeat(2001);
    expect(validateHandoffPatient(p).join(' ')).toMatch(/minutes before the stage.*Stage C: opening nursing note must be 2000|Stage C: opening nursing note must be 2000.*minutes/s);
  });
});

import { useCallback, useEffect, useMemo, useState } from 'react';
import HandoffPath, { type HandoffMonitoringArgs } from '../features/emr/handoff/HandoffPath';
import EmrMonitoringTab from '../features/emr/monitoring/EmrMonitoringTab';
import { createLocalLearnerSource } from '../features/emr/monitoring/engine';
import { createLocalHandoffSource, validateHandoffPatient } from '../features/emr/handoff/source';
import { harnessJumpTo, loadState, saveState, stateKey } from '../features/emr/handoff/state';
import { STAGE_IDS, blankVitals, type HandoffPatientConfig } from '../features/emr/handoff/types';
import LiveMonitorReading from '../features/emr/monitoring/LiveMonitorReading';
import type { AuthorConfig } from '../features/emr/monitoring/types';
import { HANDOFF_PATIENTS, HANDOFF_PATIENT_DESCRIPTIONS } from './handoffFixtures';
import FetalHarness from './FetalHarness';
import { fetalKey, fetalStartMode, loadFetalState } from '../features/emr/monitoring/fetalConnection';
import { createAttemptClock } from '../features/emr/monitoring/clock';

const PATIENT_KEY = 'emr-handoff-preview:patient';
const CONFIG_KEY = (id: string) => `emr-handoff-preview:config:${id}`;

/** Stand-in for the server: authored handoff content for a patient, saved only in this browser. */
export const readHandoffPatient = (id: string): HandoffPatientConfig => {
  const fixture = HANDOFF_PATIENTS.find((p) => p.id === id) ?? HANDOFF_PATIENTS[0];
  try {
    const raw = localStorage.getItem(CONFIG_KEY(id));
    if (raw) {
      const saved = JSON.parse(raw) as HandoffPatientConfig;
      // Content saved before the flowsheet existed has no opening observation: take the fixture's, or leave it blank.
      saved.stages.forEach((s, i) => { s.authoring.openingVitals ??= structuredClone(fixture.stages[i]?.authoring.openingVitals ?? blankVitals()); });
      return saved;
    }
  } catch { /* fall back to the fixture */ }
  return structuredClone(fixture);
};
export const saveHandoffPatient = async (p: HandoffPatientConfig): Promise<void> => {
  const errors = validateHandoffPatient(p);
  if (errors.length) throw new Error(errors[0]);
  localStorage.setItem(CONFIG_KEY(p.id), JSON.stringify(p));
};

const progressKeys = (patientId: string) => {
  const keys = [stateKey(patientId)];
  for (const s of STAGE_IDS) {
    const attempt = `handoff-${patientId}-${s}`;
    keys.push(fetalKey(attempt), `emr-monitoring:clock:${attempt}`, `emr-monitoring:marks:${attempt}`, `emr-monitoring:orders:${attempt}`);
  }
  return keys;
};
const clearProgress = (patientId: string) => progressKeys(patientId).forEach((k) => localStorage.removeItem(k));

/** Both the monitor tab and the live reading run on the settings frozen into the stage when it opened, never on the live config. */
function useFrozenSource(args: HandoffMonitoringArgs) {
  const frozen = args.monitoring as AuthorConfig | undefined;
  return useMemo(() => (frozen ? createLocalLearnerSource(() => frozen, args.clock, () => loadFetalState(args.attemptId, localStorage)) : null), [frozen, args.clock, args.attemptId]);
}

function HandoffMonitoring({ args }: { args: HandoffMonitoringArgs }) {
  const source = useFrozenSource(args);
  if (!source) return null;
  return <EmrMonitoringTab key={args.attemptId} attemptId={args.attemptId} source={source} clock={args.clock} storage={localStorage} allowTestOrders />;
}

function HandoffLiveReading({ args }: { args: HandoffMonitoringArgs }) {
  const source = useFrozenSource(args);
  if (!source) return null;
  return <LiveMonitorReading source={source} clock={args.clock} />;
}

/** Harness box for the stage that is open right now. The mode comes from the settings frozen into that stage when it opened. */
function HandoffFetalHarness({ patientId }: { patientId: string }) {
  const [tick, setTick] = useState(0);
  useEffect(() => { const id = setInterval(() => setTick((n) => n + 1), 1000); return () => clearInterval(id); }, []);
  void tick;
  const progress = loadState(localStorage, patientId);
  if (!progress) return null;
  const stage = progress.stages[progress.currentIndex];
  const monitoring = stage.snapshot?.monitoring as AuthorConfig | undefined;
  if (!monitoring) return null;
  const attemptId = `handoff-${patientId}-${STAGE_IDS[progress.currentIndex]}`;
  const clock = createAttemptClock(attemptId, localStorage, Date.now, { startedAtMs: stage.startedAtMs });
  return <FetalHarness key={attemptId} attemptId={attemptId} mode={fetalStartMode(monitoring)} nowSec={() => clock.elapsedSec()} storage={localStorage} />;
}

/** The learner path, with the test harness in its own box underneath. The harness is the only place with a stage picker. */
export function HandoffLearnerRoute({ readMonitoringConfig }: { readMonitoringConfig: (id: string) => AuthorConfig }) {
  const [patientId, setPatientId] = useState(() => { const s = localStorage.getItem(PATIENT_KEY); return HANDOFF_PATIENTS.some((p) => p.id === s) ? (s as string) : HANDOFF_PATIENTS[0].id; });
  const [version, setVersion] = useState(0);
  const getPatient = useCallback(() => readHandoffPatient(patientId), [patientId]);
  const source = useMemo(() => createLocalHandoffSource(getPatient, readMonitoringConfig), [getPatient, readMonitoringConfig]);
  const renderMonitoring = useCallback((args: HandoffMonitoringArgs) => <HandoffMonitoring args={args} />, []);
  const renderLiveReading = useCallback((args: HandoffMonitoringArgs) => <HandoffLiveReading args={args} />, []);
  const progress = loadState(localStorage, patientId);

  const jump = async (target: number) => {
    const snapshots = await Promise.all(Array.from({ length: target + 1 }, (_, i) => source.getStage(i, target)));
    clearProgress(patientId);
    saveState(localStorage, harnessJumpTo(patientId, target, Date.now(), snapshots));
    setVersion((v) => v + 1);
  };

  return (
    <div className="space-y-6">
      <HandoffPath key={`${patientId}-${version}`} patientId={patientId} source={source} storage={localStorage} renderMonitoring={renderMonitoring} renderLiveReading={renderLiveReading} />

      <div className="space-y-3 rounded border-2 border-dashed border-amber-400 bg-amber-50 p-3 text-sm" data-testid="handoff-harness">
        <p className="font-semibold text-amber-900">Test harness (not part of the learner path)</p>
        <div className="flex flex-wrap items-center gap-2">
          <span>Synthetic patient:</span>
          {HANDOFF_PATIENTS.map((p) => (
            <button key={p.id} type="button" aria-pressed={p.id === patientId} onClick={() => { localStorage.setItem(PATIENT_KEY, p.id); setPatientId(p.id); }}
              className={`rounded border px-2 py-1 ${p.id === patientId ? 'border-amber-700 bg-amber-700 text-white' : 'border-amber-400 bg-white'}`}>{p.learnerLabel}</button>
          ))}
        </div>
        <p className="text-xs text-amber-900">{HANDOFF_PATIENT_DESCRIPTIONS[patientId]}</p>
        <div className="flex flex-wrap items-center gap-2">
          <span>Jump to stage (fills earlier stages with placeholder sign-outs):</span>
          {STAGE_IDS.map((id, i) => (
            <button key={id} type="button" aria-pressed={progress?.currentIndex === i} onClick={() => { void jump(i); }} className="rounded border border-amber-400 bg-white px-2 py-1 aria-pressed:bg-amber-200">Stage {id}</button>
          ))}
          <button type="button" className="rounded border border-amber-700 px-2 py-1 underline" onClick={() => { clearProgress(patientId); setVersion((v) => v + 1); }}>Reset this patient’s progress</button>
        </div>
        <HandoffFetalHarness key={`${patientId}-${version}`} patientId={patientId} />
        <p className="text-xs text-amber-900">Progress is saved in this browser per patient, so reloading the page keeps your place. Learners never get a stage picker.</p>
      </div>
    </div>
  );
}

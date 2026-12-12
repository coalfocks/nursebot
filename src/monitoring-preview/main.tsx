import { lazy, Suspense, useCallback, useEffect, useMemo, useState, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../index.css';
import EmrMonitoringTab from '../features/emr/monitoring/EmrMonitoringTab';
import { createAttemptClock, testOrdersKey } from '../features/emr/monitoring/clock';
import { createLocalLearnerSource } from '../features/emr/monitoring/engine';
import { validateConfig } from '../features/emr/monitoring/config';
import type { AuthorConfig } from '../features/emr/monitoring/types';
import type { Profile } from '../lib/roles';
import { FIXTURE_CONFIGS, PREVIEW_STAGES } from './fixtures';
import { STAGE_KEY, migrateLegacy, readStoredStage } from './previewState';
import { HANDOFF_MONITORING_CONFIGS, HANDOFF_MONITORING_STAGES, HANDOFF_PATIENTS } from './handoffFixtures';
import FetalHarness from './FetalHarness';
import { fetalKey, fetalStartMode, loadFetalState } from '../features/emr/monitoring/fetalConnection';
import { HandoffLearnerRoute, readHandoffPatient, saveHandoffPatient } from './handoffPreview';

// Authoring is code-split: a learner session never downloads it.
const MonitoringAuthoring = lazy(() => import('../features/emr/monitoring/MonitoringAuthoring'));
const HandoffAuthoring = lazy(() => import('../features/emr/handoff/HandoffAuthoring'));
const AUTHORING_STAGES = [...PREVIEW_STAGES, ...HANDOFF_MONITORING_STAGES];
const HANDOFF_PATIENT_LIST = HANDOFF_PATIENTS.map((p) => ({ id: p.id, label: p.learnerLabel }));
const loadHandoffPatient = async (id: string) => readHandoffPatient(id);

type Role = 'student' | 'school_admin' | 'super_admin';
const ROLE_LABELS: Record<Role, string> = { student: 'Learner', school_admin: 'School admin', super_admin: 'Super Admin' };
const CONFIG_KEY = (stage: string) => `emr-monitoring-preview:config:${stage}`;
// Stand-in for the server. Production keeps configs server-side and answers learners through a clamped RPC.
const readConfig = (stage: string): AuthorConfig => {
  try { const raw = localStorage.getItem(CONFIG_KEY(stage)); if (raw) return migrateLegacy(JSON.parse(raw) as AuthorConfig); } catch { /* fall back to the fixture */ }
  return FIXTURE_CONFIGS[stage] ?? HANDOFF_MONITORING_CONFIGS[stage];
};

function useHashRoute() {
  const [hash, setHash] = useState(() => window.location.hash || '#/');
  useEffect(() => { const h = () => setHash(window.location.hash || '#/'); window.addEventListener('hashchange', h); return () => window.removeEventListener('hashchange', h); }, []);
  return [hash, (h: string) => { window.location.hash = h; }] as const;
}

function App() {
  const [role, setRole] = useState<Role>(() => (localStorage.getItem('emr-monitoring-preview:role') as Role) || 'student');
  const [hash, go] = useHashRoute();
  const [stage, setStageState] = useState(() => readStoredStage(localStorage, PREVIEW_STAGES));
  const [version, setVersion] = useState(0);
  const profile = useMemo(() => ({ id: `preview-${role}`, role } as unknown as Profile), [role]);
  const attemptId = `preview-attempt-${stage}`;
  const clock = useMemo(() => createAttemptClock(attemptId, localStorage), [attemptId]);
  const source = useMemo(() => createLocalLearnerSource(() => readConfig(stage), clock, () => loadFetalState(attemptId, localStorage)), [stage, clock, attemptId]);
  const setStage = (id: string) => { localStorage.setItem(STAGE_KEY, id); setStageState(id); };
  const pickRole = (r: Role) => { localStorage.setItem('emr-monitoring-preview:role', r); setRole(r); };
  const loadConfig = useCallback(async (s: string) => structuredClone(readConfig(s)), []);
  const saveConfig = useCallback(async (s: string, c: AuthorConfig) => {
    const errors = validateConfig(c);
    if (errors.length) throw new Error(errors[0]);
    localStorage.setItem(CONFIG_KEY(s), JSON.stringify(c));
  }, []);
  const onAuthorRoute = hash.startsWith('#/superadmin/monitoring');
  const onHandoffAuthorRoute = hash.startsWith('#/superadmin/handoff');
  const onHandoffRoute = hash.startsWith('#/handoff');

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <header className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
        <p className="font-semibold">EMR Monitoring: isolated preview (synthetic fixtures only, no database, nothing saved off this browser)</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span>Signed in as:</span>
          {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
            <button key={r} type="button" aria-pressed={role === r} onClick={() => pickRole(r)} className={`rounded border px-2 py-1 ${role === r ? 'border-blue-600 bg-blue-600 text-white' : 'border-blue-300 bg-white'}`}>{ROLE_LABELS[r]}</button>
          ))}
          <span className="mx-2 text-blue-300">|</span>
          <button type="button" className="underline" onClick={() => go('#/')}>Learner tab</button>
          <button type="button" className="underline" onClick={() => go('#/handoff')}>Handoff path (A → B → C)</button>
          <button type="button" className="underline" onClick={() => go('#/superadmin/handoff')}>Open /superadmin/handoff (direct route)</button>
          <button type="button" className="underline" onClick={() => go('#/superadmin/monitoring')}>Open /superadmin/monitoring (direct route)</button>
        </div>
      </header>

      {onHandoffAuthorRoute ? (
        <Suspense fallback={<p className="text-sm text-slate-600">Loading…</p>}>
          {role === 'super_admin'
            ? <><h1 className="text-xl font-bold text-slate-900">Handoff authoring</h1><HandoffAuthoring profile={profile} patients={HANDOFF_PATIENT_LIST} loadPatient={loadHandoffPatient} savePatient={saveHandoffPatient} /></>
            : <p role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">Not available. Handoff authoring is for Super Admins only.</p>}
        </Suspense>
      ) : onHandoffRoute ? (
        <>
          <h1 className="text-xl font-bold text-slate-900">Handoff path</h1>
          <HandoffLearnerRoute readMonitoringConfig={readConfig} />
        </>
      ) : onAuthorRoute ? (
        (
          <Suspense fallback={<p className="text-sm text-slate-600">Loading…</p>}>
            {role === 'super_admin'
              ? <><h1 className="text-xl font-bold text-slate-900">Monitoring authoring</h1><MonitoringAuthoring profile={profile} stages={AUTHORING_STAGES} loadConfig={loadConfig} saveConfig={saveConfig} /></>
              : <p role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">Not available. Monitoring authoring is for Super Admins only.</p>}
          </Suspense>
        )
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="mr-2 text-xl font-bold text-slate-900">Monitoring</h1>
            {PREVIEW_STAGES.map((s) => (
              <button key={s.id} type="button" onClick={() => setStage(s.id)} aria-pressed={stage === s.id} className={`rounded-md border px-3 py-1.5 text-sm ${stage === s.id ? 'border-blue-600 bg-blue-50 font-semibold' : 'border-slate-300'}`}>{s.label}</button>
            ))}
          </div>
          <EmrMonitoringTab key={attemptId + version} attemptId={attemptId} source={source} clock={clock} storage={localStorage} allowTestOrders />
          <div className="rounded border border-dashed border-slate-300 p-3 text-xs text-slate-600">
            <strong>Preview tools (not part of the learner tab):</strong>{' '}
            <button type="button" className="underline" onClick={() => { clock.shift(300); setVersion((v) => v + 1); }}>Skip ahead 5 min</button>{' · '}
            <button type="button" className="underline" onClick={() => { clock.shift(1800); setVersion((v) => v + 1); }}>Skip ahead 30 min</button>{' · '}
            <button type="button" className="underline" onClick={() => { clock.restart(); localStorage.removeItem(`emr-monitoring:marks:${attemptId}`); localStorage.removeItem(testOrdersKey(attemptId)); localStorage.removeItem(fetalKey(attemptId)); setVersion((v) => v + 1); }}>Restart this attempt clock</button>{' · '}
            <button type="button" className="underline" onClick={() => { Object.keys(localStorage).filter((k) => k.startsWith('emr-monitoring') || k.startsWith('emr-handoff')).forEach((k) => localStorage.removeItem(k)); setVersion((v) => v + 1); }}>Reset all preview data</button>
            <div className="mt-2"><FetalHarness key={attemptId + version} attemptId={attemptId} mode={fetalStartMode(readConfig(stage))} nowSec={() => clock.elapsedSec()} storage={localStorage} /></div>
            <p className="mt-1">The clock is stored per attempt, so switching tabs or reloading keeps your place. In production the learner never receives future samples; in this preview the fixture data is bundled, so a determined tester could find it in devtools.</p>
          </div>
        </>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

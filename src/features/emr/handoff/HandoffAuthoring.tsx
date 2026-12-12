import { useEffect, useMemo, useState } from 'react';
import { isSuperAdmin, type Profile } from '../../../lib/roles';
import { newId } from '../monitoring/config';
import { MAX_NOTE_CHARS, MAX_TEAM_CARE_CHARS, MAX_TEAM_CARE_ENTRIES, validateHandoffPatient } from './source';
import { SupportEditor } from '../monitoring/OximetryAuthoring';
import { blankVitals, type HandoffPatientConfig, type OpeningVitals, type StageId, type TeamCareEntry } from './types';

export interface HandoffAuthoringProps {
  profile: Profile | null | undefined;
  patients: { id: string; label: string }[];
  loadPatient: (patientId: string) => Promise<HandoffPatientConfig>;
  savePatient: (patient: HandoffPatientConfig) => Promise<void>;
}

const inputCls = 'mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm';

/** Super Admin only. It never ships to learners (lazy-loaded) and refuses every other role itself. */
export default function HandoffAuthoring({ profile, patients, loadPatient, savePatient }: HandoffAuthoringProps) {
  const allowed = isSuperAdmin(profile);
  const [patientId, setPatientId] = useState(patients[0]?.id ?? '');
  const [saved, setSaved] = useState<HandoffPatientConfig | null>(null);
  const [draft, setDraft] = useState<HandoffPatientConfig | null>(null);
  const [status, setStatus] = useState<{ kind: 'idle' | 'saved' | 'error'; message?: string }>({ kind: 'idle' });

  useEffect(() => {
    if (!allowed || !patientId) return;
    let alive = true;
    setSaved(null); setDraft(null); setStatus({ kind: 'idle' });
    loadPatient(patientId).then((p) => { if (alive) { setSaved(p); setDraft(structuredClone(p)); } }).catch((e) => alive && setStatus({ kind: 'error', message: String(e?.message ?? e) }));
    return () => { alive = false; };
  }, [allowed, patientId, loadPatient]);

  const errors = useMemo(() => (draft ? validateHandoffPatient(draft) : []), [draft]);
  const dirty = draft != null && saved != null && JSON.stringify(draft) !== JSON.stringify(saved);

  if (!allowed) return <p role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">Handoff authoring is available to Super Admins only.</p>;

  const patchStage = (id: StageId, fn: (s: HandoffPatientConfig['stages'][number]) => HandoffPatientConfig['stages'][number]) => {
    setDraft((d) => (d ? { ...d, stages: d.stages.map((s) => (s.id === id ? fn(s) : s)) as HandoffPatientConfig['stages'] } : d));
    setStatus({ kind: 'idle' });
  };
  const setCare = (id: StageId, careId: string, patch: Partial<TeamCareEntry>) => patchStage(id, (s) => ({ ...s, authoring: { ...s.authoring, teamCare: s.authoring.teamCare.map((c) => (c.id === careId ? { ...c, ...patch } : c)) } }));
  const setVitals = (id: StageId, patch: Partial<OpeningVitals>) => patchStage(id, (s) => ({ ...s, authoring: { ...s.authoring, openingVitals: { ...(s.authoring.openingVitals ?? blankVitals()), ...patch } } }));
  const save = async () => {
    if (!draft || errors.length) return;
    try { await savePatient(draft); setSaved(structuredClone(draft)); setStatus({ kind: 'saved', message: 'Saved. Learners see this the next time a stage opens; a stage already open keeps the content it opened with.' }); }
    catch (e) { setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); }
  };

  return (
    <section className="space-y-5" aria-label="Handoff authoring">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Patient">
        {patients.map((p) => (
          <button key={p.id} role="tab" aria-selected={p.id === patientId} type="button" onClick={() => setPatientId(p.id)}
            className={`rounded-md border px-3 py-1.5 text-sm ${p.id === patientId ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800' : 'border-slate-300 text-slate-700'}`}>{p.label}</button>
        ))}
      </div>
      {!draft ? <p className="text-sm text-slate-600">{status.kind === 'error' ? status.message : 'Loading patient…'}</p> : (
        <>
          <label className="block max-w-md text-xs font-medium text-slate-600">Patient name shown to learners (keep it neutral: it appears before any stage opens)
            <input className={inputCls} value={draft.learnerLabel} onChange={(e) => { setDraft({ ...draft, learnerLabel: e.target.value }); setStatus({ kind: 'idle' }); }} />
          </label>
          {draft.stages.map((s) => (
            <fieldset key={s.id} className="space-y-3 rounded-md border border-slate-200 p-4" data-testid={`authoring-stage-${s.id}`}>
              <legend className="px-1 text-sm font-semibold text-slate-800">Stage {s.id}</legend>
              <p className="text-xs text-slate-500">Monitoring for this stage (including fetal channels on or off) is set under Monitoring authoring, stage id <code>{s.monitoringStageId}</code>.</p>
              <label className="block text-xs font-medium text-slate-600">Opening nursing note ({MAX_NOTE_CHARS} characters max)
                <textarea rows={3} className={inputCls} value={s.authoring.openingNote} maxLength={MAX_NOTE_CHARS + 200}
                  onChange={(e) => patchStage(s.id, (st) => ({ ...st, authoring: { ...st.authoring, openingNote: e.target.value } }))} />
              </label>
              <VitalsEditor stageId={s.id} vitals={s.authoring.openingVitals ?? blankVitals()} onChange={(p) => setVitals(s.id, p)} />
              <div>
                <h4 className="text-sm font-semibold text-slate-800">Intervening team care</h4>
                <p className="text-xs text-slate-500">What the team did between the previous sign-out and this stage opening. Shown to the learner as team care, never as their own action.</p>
                {s.authoring.teamCare.length === 0 && <p className="text-sm text-slate-500">None.</p>}
                <div className="mt-2 space-y-2">
                  {s.authoring.teamCare.map((c, i) => (
                    <div key={c.id} className="grid items-end gap-3 rounded border border-violet-200 bg-violet-50 p-3 md:grid-cols-[10rem_1fr_8rem_auto]" data-testid={`care-row-${s.id}`}>
                      <label className="block text-xs font-medium text-slate-600">Who (care {i + 1})<input className={inputCls} value={c.role} onChange={(e) => setCare(s.id, c.id, { role: e.target.value })} /></label>
                      <label className="block text-xs font-medium text-slate-600">Team care ({MAX_TEAM_CARE_CHARS} max)<input className={inputCls} value={c.text} onChange={(e) => setCare(s.id, c.id, { text: e.target.value })} /></label>
                      <label className="block text-xs font-medium text-slate-600">Minutes before stage<input type="number" className={inputCls} value={Number.isNaN(c.minutesBeforeStart) ? '' : c.minutesBeforeStart} onChange={(e) => setCare(s.id, c.id, { minutesBeforeStart: e.target.value.trim() === '' ? NaN : Number(e.target.value) })} /></label>
                      <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm" onClick={() => patchStage(s.id, (st) => ({ ...st, authoring: { ...st.authoring, teamCare: st.authoring.teamCare.filter((x) => x.id !== c.id) } }))}>Remove</button>
                    </div>
                  ))}
                </div>
                <button type="button" disabled={s.authoring.teamCare.length >= MAX_TEAM_CARE_ENTRIES} className="mt-2 rounded border border-slate-300 px-3 py-1.5 text-sm disabled:opacity-50"
                  onClick={() => patchStage(s.id, (st) => ({ ...st, authoring: { ...st.authoring, teamCare: [...st.authoring.teamCare, { id: newId(), role: '', text: '', minutesBeforeStart: 30 }] } }))}>Add team care for Stage {s.id}</button>
              </div>
            </fieldset>
          ))}
          {errors.length > 0 && <ul role="alert" className="list-disc space-y-1 rounded border border-red-200 bg-red-50 p-3 pl-6 text-sm text-red-800">{errors.map((m) => <li key={m}>{m}</li>)}</ul>}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={save} disabled={!dirty || errors.length > 0} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Save patient</button>
            <button type="button" onClick={() => { setDraft(structuredClone(saved)); setStatus({ kind: 'idle' }); }} disabled={!dirty} className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Discard changes</button>
            {dirty && <span className="text-xs text-slate-500">Unsaved changes</span>}
          </div>
          {status.kind === 'saved' && <p role="status" className="text-sm text-green-700">{status.message}</p>}
          {status.kind === 'error' && <p role="alert" className="text-sm text-red-700">{status.message}</p>}
        </>
      )}
    </section>
  );
}

const VITAL_FIELDS: { key: 'sbp' | 'dbp' | 'hr' | 'rr' | 'tempC' | 'spo2'; label: string; step?: string }[] = [
  { key: 'sbp', label: 'Systolic BP (mmHg)' }, { key: 'dbp', label: 'Diastolic BP (mmHg)' }, { key: 'hr', label: 'HR (bpm)' },
  { key: 'rr', label: 'RR (/min)' }, { key: 'tempC', label: 'Temp (°C)', step: '0.1' }, { key: 'spo2', label: 'SpO₂ (%)' },
];

/** The charted opening observation for one stage. Blank means "not recorded"; nothing is filled in from the monitor or from an order. */
function VitalsEditor({ stageId, vitals, onChange }: { stageId: StageId; vitals: OpeningVitals; onChange: (patch: Partial<OpeningVitals>) => void }) {
  return (
    <div className="space-y-3 rounded border border-slate-200 bg-slate-50 p-3" data-testid={`vitals-editor-${stageId}`}>
      <h4 className="text-sm font-semibold text-slate-800">Opening observation (vitals flowsheet)</h4>
      <p className="text-xs text-slate-500">One charted row for when this stage opens. Leave a value blank if it was not recorded. The applied support is what was documented as in place, not what was ordered.</p>
      <div className="grid gap-3 sm:grid-cols-3 md:grid-cols-4">
        <label className="block text-xs font-medium text-slate-600">Minutes before stage
          <input type="number" className={inputCls} value={Number.isNaN(vitals.minutesBeforeStart) ? '' : vitals.minutesBeforeStart} onChange={(e) => onChange({ minutesBeforeStart: e.target.value.trim() === '' ? NaN : Number(e.target.value) })} />
        </label>
        {VITAL_FIELDS.map((f) => (
          <label key={f.key} className="block text-xs font-medium text-slate-600">{f.label}
            <input type="number" step={f.step} className={inputCls} value={vitals[f.key] ?? ''} onChange={(e) => onChange({ [f.key]: e.target.value.trim() === '' ? null : Number(e.target.value) })} />
          </label>
        ))}
      </div>
      <SupportEditor label="Applied support at that time" value={vitals.support} onChange={(support) => onChange({ support })} allowUnknown />
    </div>
  );
}

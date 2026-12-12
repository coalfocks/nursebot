import { useEffect, useMemo, useState } from 'react';
import { MonitoringChart } from './MonitoringChart';
import OximetryAuthoring from './OximetryAuthoring';
import { activeOximetry } from './oximetry';
import { FETAL_MODE_LABELS, fetalStartMode, type FetalStartMode } from './fetalConnection';
import { sampleStage } from './engine';
import { EVENT_KIND_LABELS, EVENT_LIMITS, newId, validateConfig } from './config';
import { VARIABILITY_AMPLITUDE_BPM, type AuthorConfig, type GapChannel, type MonitoringEvent, type MonitoringEventKind, type SignalGap, type Variability } from './types';
import { isSuperAdmin } from '../../../lib/roles';
import type { Profile } from '../../../lib/roles';

export interface AuthoringStage { id: string; label: string }
export interface MonitoringAuthoringProps {
  profile: Profile | null | undefined;
  stages: AuthoringStage[];
  loadConfig: (stageId: string) => Promise<AuthorConfig>;
  saveConfig: (stageId: string, config: AuthorConfig) => Promise<void>;
}

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
const inputCls = 'mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm';
const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => (
  <label className="block text-xs font-medium text-slate-600">{label}{children}{hint && <span className="block font-normal text-slate-500">{hint}</span>}</label>
);

function NumberInput({ label, value, onChange, hint, min, max }: { label: string; value: number | null; onChange: (n: number) => void; hint?: string; min?: number; max?: number }) {
  return <Field label={label} hint={hint}><input type="number" className={inputCls} value={value == null || Number.isNaN(value) ? '' : value} min={min} max={max} onChange={(e) => onChange(num(e.target.value))} /></Field>;
}

export default function MonitoringAuthoring({ profile, stages, loadConfig, saveConfig }: MonitoringAuthoringProps) {
  const allowed = isSuperAdmin(profile);
  const [stageId, setStageId] = useState(stages[0]?.id ?? '');
  const [saved, setSaved] = useState<AuthorConfig | null>(null);
  const [draft, setDraft] = useState<AuthorConfig | null>(null);
  const [status, setStatus] = useState<{ kind: 'idle' | 'saved' | 'error'; message?: string }>({ kind: 'idle' });

  useEffect(() => {
    if (!allowed || !stageId) return;
    let alive = true;
    setSaved(null); setDraft(null); setStatus({ kind: 'idle' });
    loadConfig(stageId).then((c) => { if (alive) { setSaved(c); setDraft(structuredClone(c)); } }).catch((e) => alive && setStatus({ kind: 'error', message: String(e?.message ?? e) }));
    return () => { alive = false; };
  }, [allowed, stageId, loadConfig]);

  const errors = useMemo(() => (draft ? validateConfig(draft) : []), [draft]);
  const dirty = draft != null && saved != null && JSON.stringify(draft) !== JSON.stringify(saved);
  const preview = useMemo(() => (draft && errors.length === 0 ? sampleStage(draft, 0, draft.stageDurationSec) : null), [draft, errors.length]);

  if (!allowed) return <p role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">Monitoring authoring is available to Super Admins only.</p>;

  const set = (patch: Partial<AuthorConfig>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setStatus({ kind: 'idle' }); };
  const setEvent = (id: string, patch: Partial<MonitoringEvent>) => set({ events: draft!.events.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const setGap = (id: string, patch: Partial<SignalGap>) => set({ gaps: draft!.gaps.map((g) => (g.id === id ? { ...g, ...patch } : g)) });
  const save = async () => {
    if (!draft || errors.length) return;
    try { await saveConfig(stageId, draft); setSaved(structuredClone(draft)); setStatus({ kind: 'saved', message: 'Saved. New stages and fresh attempts use these settings. In the handoff path, a stage that is already open keeps the settings it opened with.' }); }
    catch (e) { setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) }); }
  };

  return (
    <section className="space-y-5" aria-label="Monitoring authoring">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Stage">
        {stages.map((s) => (
          <button key={s.id} role="tab" aria-selected={s.id === stageId} type="button" onClick={() => setStageId(s.id)}
            className={`rounded-md border px-3 py-1.5 text-sm ${s.id === stageId ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800' : 'border-slate-300 text-slate-700'}`}>{s.label}</button>
        ))}
      </div>
      {!draft ? <p className="text-sm text-slate-600">{status.kind === 'error' ? status.message : 'Loading stage…'}</p> : (
        <>
          <div className="grid gap-4 rounded-md border border-slate-200 p-4 md:grid-cols-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} />Show the Monitoring tab for this stage</label>
            <Field label="Fetal strip starts (FHR and external TOCO)" hint="Maternal pulse and SpO₂ never depend on this. Until the strip starts, learners get no fetal data, no strip and no hint of what is coming.">
              <select className={inputCls} value={fetalStartMode(draft)} onChange={(e) => {
                const m = e.target.value as FetalStartMode;
                // Off keeps the chosen timing so switching back on restores it.
                set(m === 'off' ? { fetalChannelsEnabled: false } : { fetalChannelsEnabled: true, fetalStart: m });
              }}>
                {(Object.keys(FETAL_MODE_LABELS) as FetalStartMode[]).map((m) => <option key={m} value={m}>{FETAL_MODE_LABELS[m]}</option>)}
              </select>
            </Field>
            <NumberInput label="Stage length (seconds)" value={draft.stageDurationSec} onChange={(n) => set({ stageDurationSec: n })} />
            <NumberInput label="Seed (same seed = same tracing for every learner)" value={draft.seed} onChange={(n) => set({ seed: n })} />
            <NumberInput label="Maternal pulse baseline (bpm)" value={draft.maternal.baselineBpm} onChange={(n) => set({ maternal: { ...draft.maternal, baselineBpm: n } })} />
            <NumberInput label="Maternal pulse variability (bpm)" value={draft.maternal.variabilityBpm} onChange={(n) => set({ maternal: { ...draft.maternal, variabilityBpm: n } })} />
          </div>

          {draft.fetalChannelsEnabled && (
            <>
              <fieldset className="grid gap-4 rounded-md border border-slate-200 p-4 md:grid-cols-2">
                <legend className="px-1 text-sm font-semibold text-slate-800">Fetal heart rate</legend>
                <NumberInput label="Baseline (bpm)" value={draft.fhr.baselineBpm} onChange={(n) => set({ fhr: { ...draft.fhr, baselineBpm: n } })} />
                <Field label="Variability" hint={`Peak to trough about ${VARIABILITY_AMPLITUDE_BPM[draft.fhr.variability]} bpm`}>
                  <select className={inputCls} value={draft.fhr.variability} onChange={(e) => set({ fhr: { ...draft.fhr, variability: e.target.value as Variability } })}>
                    <option value="absent">Absent</option><option value="minimal">Minimal</option><option value="moderate">Moderate</option><option value="marked">Marked</option>
                  </select>
                </Field>
              </fieldset>

              <fieldset className="rounded-md border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-800">Contractions</legend>
                <label className="mb-3 flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.contractions != null} onChange={(e) => set({ contractions: e.target.checked ? { firstStartSec: 90, intervalSec: 240, durationSec: 90, peakActivity: 60, restingActivity: 10, count: null } : null })} />Contractions in this stage</label>
                {draft.contractions && (
                  <div className="grid gap-4 md:grid-cols-3">
                    <NumberInput label="First starts at (s)" value={draft.contractions.firstStartSec} onChange={(n) => set({ contractions: { ...draft.contractions!, firstStartSec: n } })} />
                    <NumberInput label="Every (s, start to start)" value={draft.contractions.intervalSec} onChange={(n) => set({ contractions: { ...draft.contractions!, intervalSec: n } })} />
                    <NumberInput label="Each lasts (s)" value={draft.contractions.durationSec} onChange={(n) => set({ contractions: { ...draft.contractions!, durationSec: n } })} />
                    <NumberInput label="Peak above rest (relative activity)" value={draft.contractions.peakActivity} onChange={(n) => set({ contractions: { ...draft.contractions!, peakActivity: n } })} />
                    <NumberInput label="Resting level (relative activity)" value={draft.contractions.restingActivity} onChange={(n) => set({ contractions: { ...draft.contractions!, restingActivity: n } })} />
                    <Field label="Count (blank = whole stage)"><input type="number" className={inputCls} value={draft.contractions.count ?? ''} onChange={(e) => set({ contractions: { ...draft.contractions!, count: e.target.value === '' ? null : Number(e.target.value) } })} /></Field>
                  </div>
                )}
              </fieldset>

              <fieldset className="rounded-md border border-slate-200 p-4">
                <legend className="px-1 text-sm font-semibold text-slate-800">Events</legend>
                {draft.events.length === 0 && <p className="text-sm text-slate-500">No events. The baseline tracing runs for the whole stage.</p>}
                <div className="space-y-3">
                  {draft.events.map((e, i) => (
                    <div key={e.id} className="grid items-end gap-3 rounded border border-slate-100 bg-slate-50 p-3 md:grid-cols-6" data-testid="event-row">
                      <Field label={`Event ${i + 1} type`}>
                        <select className={inputCls} value={e.kind} onChange={(ev) => { const kind = ev.target.value as MonitoringEventKind; setEvent(e.id, { kind, durationSec: EVENT_LIMITS[kind].duration[0] + 20, amplitudeBpm: EVENT_LIMITS[kind].amplitude[0] + 10 }); }}>
                          {(Object.keys(EVENT_KIND_LABELS) as MonitoringEventKind[]).map((k) => <option key={k} value={k}>{EVENT_KIND_LABELS[k]}</option>)}
                        </select>
                      </Field>
                      <Field label="Timing">
                        <select className={inputCls} value={e.contractionIndex == null ? 'time' : String(e.contractionIndex)} disabled={!draft.contractions} onChange={(ev) => setEvent(e.id, { contractionIndex: ev.target.value === 'time' ? null : Number(ev.target.value) })}>
                          <option value="time">At a set time</option>
                          {Array.from({ length: 12 }, (_, k) => <option key={k} value={k}>With contraction {k + 1}</option>)}
                        </select>
                      </Field>
                      <NumberInput label="Start (s)" value={e.startSec} onChange={(n) => setEvent(e.id, { startSec: n })} hint={e.contractionIndex != null ? 'Set by the contraction' : undefined} />
                      <NumberInput label="Length (s)" value={e.durationSec} onChange={(n) => setEvent(e.id, { durationSec: n })} />
                      <NumberInput label={e.kind === 'acceleration' ? 'Rise (bpm)' : 'Drop (bpm)'} value={e.amplitudeBpm} onChange={(n) => setEvent(e.id, { amplitudeBpm: n })} />
                      <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-700" onClick={() => set({ events: draft.events.filter((x) => x.id !== e.id) })}>Remove</button>
                    </div>
                  ))}
                </div>
                <button type="button" className="mt-3 rounded border border-slate-300 px-3 py-1.5 text-sm" onClick={() => set({ events: [...draft.events, { id: newId(), kind: 'late_decel', startSec: Math.min(draft.stageDurationSec - 200, 300 + draft.events.length * 300), durationSec: 90, amplitudeBpm: 30, contractionIndex: null }] })}>Add event</button>
              </fieldset>
            </>
          )}

          <OximetryAuthoring draft={draft} set={set} />

          <fieldset className="rounded-md border border-slate-200 p-4">
            <legend className="px-1 text-sm font-semibold text-slate-800">Signal gaps</legend>
            {draft.gaps.length === 0 && <p className="text-sm text-slate-500">No signal loss.</p>}
            <div className="space-y-3">
              {draft.gaps.map((g, i) => (
                <div key={g.id} className="grid items-end gap-3 rounded border border-slate-100 bg-slate-50 p-3 md:grid-cols-4" data-testid="gap-row">
                  <Field label={`Gap ${i + 1} channel`}>
                    <select className={inputCls} value={g.channel} onChange={(e) => setGap(g.id, { channel: e.target.value as GapChannel })}>
                      {draft.fetalChannelsEnabled && <><option value="fhr">Fetal heart rate</option><option value="toco">Contractions (external TOCO)</option></>}
                      <option value="maternal">Maternal pulse</option>{draft.oximetry && <option value="spo2">SpO₂ (pulse oximetry)</option>}{(draft.fetalChannelsEnabled || draft.oximetry) && <option value="all">All channels</option>}
                    </select>
                  </Field>
                  <NumberInput label="Start (s)" value={g.startSec} onChange={(n) => setGap(g.id, { startSec: n })} />
                  <NumberInput label="Length (s)" value={g.durationSec} onChange={(n) => setGap(g.id, { durationSec: n })} />
                  <button type="button" className="rounded border border-slate-300 px-2 py-1.5 text-sm text-slate-700" onClick={() => set({ gaps: draft.gaps.filter((x) => x.id !== g.id) })}>Remove</button>
                </div>
              ))}
            </div>
            <button type="button" className="mt-3 rounded border border-slate-300 px-3 py-1.5 text-sm" onClick={() => set({ gaps: [...draft.gaps, { id: newId(), channel: draft.fetalChannelsEnabled ? 'fhr' : 'maternal', startSec: Math.min(draft.stageDurationSec - 60, 600), durationSec: 30 }] })}>Add signal gap</button>
          </fieldset>

          {errors.length > 0 && (
            <ul role="alert" className="list-disc space-y-1 rounded border border-red-200 bg-red-50 p-3 pl-6 text-sm text-red-800">{errors.map((m) => <li key={m}>{m}</li>)}</ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={save} disabled={!dirty || errors.length > 0} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">Save stage</button>
            <button type="button" onClick={() => { setDraft(structuredClone(saved)); setStatus({ kind: 'idle' }); }} disabled={!dirty} className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Discard changes</button>
            {dirty && <span className="text-xs text-slate-500">Unsaved changes</span>}
          </div>
          {status.kind === 'saved' && <p role="status" className="text-sm text-green-700">{status.message}</p>}
          {status.kind === 'error' && <p role="alert" className="text-sm text-red-700">{status.message}</p>}

          <div className="rounded-md border-2 border-dashed border-amber-400 p-3">
            <p className="mb-2 text-sm font-semibold text-amber-900">Author preview: the whole stage, including events learners have not reached. Learners never see this.</p>
            {preview ? <MonitoringChart window={preview} viewStartSec={0} viewEndSec={draft.stageDurationSec} fetal={draft.fetalChannelsEnabled} oximetry={!!activeOximetry(draft)} marks={[]} hoverSec={null} onHover={() => {}} reviewing={false} /> : <p className="text-sm text-slate-500">Fix the problems above to see the tracing.</p>}
          </div>
        </>
      )}
    </section>
  );
}

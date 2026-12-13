import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
/** One read of the saved settings: the config and the revision it was read at, always kept together. */
export interface VersionedConfig { config: AuthorConfig; revision: number }
export interface MonitoringAuthoringProps {
  profile: Profile | null | undefined;
  stages: AuthoringStage[];
  /** Return `{ config, revision }` for optimistic concurrency; a bare config means the caller has no revisions. */
  loadConfig: (stageId: string) => Promise<AuthorConfig | VersionedConfig>;
  /** Saves against `baseRevision` (the revision the draft was loaded from). Throw an error with `status: 409` on a conflict. */
  saveConfig: (stageId: string, config: AuthorConfig, baseRevision: number | null) => Promise<void | { revision: number }>;
  /** The signed-in user. Changing it drops every draft and any read still in flight. */
  accountKey?: string;
}

export const FROZEN_AT_CASE_START = 'Settings are frozen at Case Start for each attempt. Saving applies to new attempts only; attempts already started keep the settings captured at their Case Start.';

const isVersioned = (r: unknown): r is VersionedConfig =>
  !!r && typeof r === 'object' && 'config' in r && 'revision' in r && typeof (r as { revision: unknown }).revision === 'number';
const isConflict = (e: unknown) => (e as { status?: unknown } | null)?.status === 409;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
/** Top-level settings that differ between two configs (for the conflict message). */
const changedFields = (a: AuthorConfig, b: AuthorConfig) =>
  Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).filter((k) => JSON.stringify((a as unknown as Record<string, unknown>)[k]) !== JSON.stringify((b as unknown as Record<string, unknown>)[k]));

/** What the draft was loaded from: config and revision from the SAME response, for the SAME account and stage. */
interface Base { key: string; stageId: string; revision: number | null; config: AuthorConfig }
type Status = { kind: 'idle' | 'saved' | 'error' | 'conflict'; message?: string; serverRevision?: number | null; changed?: string[] };

const num = (v: string) => (v.trim() === '' ? NaN : Number(v));
const inputCls = 'mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm';
const Field = ({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) => (
  <label className="block text-xs font-medium text-slate-600">{label}{children}{hint && <span className="block font-normal text-slate-500">{hint}</span>}</label>
);

function NumberInput({ label, value, onChange, hint, min, max }: { label: string; value: number | null; onChange: (n: number) => void; hint?: string; min?: number; max?: number }) {
  return <Field label={label} hint={hint}><input type="number" className={inputCls} value={value == null || Number.isNaN(value) ? '' : value} min={min} max={max} onChange={(e) => onChange(num(e.target.value))} /></Field>;
}

export default function MonitoringAuthoring({ profile, stages, loadConfig, saveConfig, accountKey }: MonitoringAuthoringProps) {
  const allowed = isSuperAdmin(profile);
  const [stageId, setStageId] = useState(stages[0]?.id ?? '');
  const [base, setBase] = useState<Base | null>(null);
  const [draft, setDraft] = useState<AuthorConfig | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  // Every read gets a ticket; only the latest ticket for the CURRENT account+stage may fill the draft. A late answer to an
  // earlier read (A -> B -> A) is dropped, so the draft's config and its base revision always come from one response.
  const seq = useRef(0);
  const key = `${accountKey ?? ''}::${stageId}`;
  const keyRef = useRef(key);
  keyRef.current = key;
  const stageLabel = stages.find((s) => s.id === stageId)?.label ?? stageId;

  const load = useCallback(async (sid: string, k: string): Promise<boolean> => {
    const ticket = ++seq.current;
    const current = () => ticket === seq.current && keyRef.current === k;
    let r: AuthorConfig | VersionedConfig;
    try { r = await loadConfig(sid); } catch (e) { if (current()) throw e; return false; }
    if (!current()) return false; // stale: a newer read or another room/account owns the editor now
    const v = isVersioned(r) ? r : { config: r, revision: null };
    setBase({ key: k, stageId: sid, revision: v.revision, config: v.config });
    setDraft(structuredClone(v.config));
    return true;
  }, [loadConfig]);

  useEffect(() => {
    if (!allowed || !stageId) return;
    setBase(null); setDraft(null); setStatus({ kind: 'idle' });
    load(stageId, key).catch((e) => setStatus({ kind: 'error', message: errText(e) }));
    return () => { seq.current++; }; // leaving this account/stage invalidates any read still in flight
  }, [allowed, stageId, key, load]);

  const errors = useMemo(() => (draft ? validateConfig(draft) : []), [draft]);
  const dirty = draft != null && base != null && JSON.stringify(draft) !== JSON.stringify(base.config);
  const preview = useMemo(() => (draft && errors.length === 0 ? sampleStage(draft, 0, draft.stageDurationSec) : null), [draft, errors.length]);

  // No silent loss: closing/reloading the tab or following an in-app link with a dirty draft or a save in flight asks first.
  useEffect(() => {
    if (!dirty && !saving) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.('a[href]');
      if (!a || a.getAttribute('target') === '_blank') return;
      if (!window.confirm('You have unsaved Monitoring settings. Leave this page and discard them?')) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('click', onClick, true);
    return () => { window.removeEventListener('beforeunload', onBeforeUnload); document.removeEventListener('click', onClick, true); };
  }, [dirty, saving]);

  if (!allowed) return <p role="alert" className="rounded border border-red-200 bg-red-50 p-4 text-sm text-red-800">Monitoring authoring is available to Super Admins only.</p>;

  const set = (patch: Partial<AuthorConfig>) => { setDraft((d) => (d ? { ...d, ...patch } : d)); setStatus((st) => (st.kind === 'conflict' ? st : { kind: 'idle' })); };
  const setEvent = (id: string, patch: Partial<MonitoringEvent>) => set({ events: draft!.events.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
  const setGap = (id: string, patch: Partial<SignalGap>) => set({ gaps: draft!.gaps.map((g) => (g.id === id ? { ...g, ...patch } : g)) });
  const switchStage = (id: string) => {
    if (id === stageId || savingRef.current) return;
    if (dirty && !window.confirm(`Discard your unsaved changes to ${stageLabel}?`)) return;
    setStageId(id);
  };
  const save = async () => {
    if (!draft || !base || errors.length || savingRef.current) return; // single flight
    savingRef.current = true; setSaving(true);
    const sent = structuredClone(draft); const k = key; const sid = stageId; const baseRevision = base.revision;
    try {
      const r = await saveConfig(sid, sent, baseRevision);
      if (keyRef.current !== k) return;
      const revision = r && typeof r === 'object' && typeof r.revision === 'number' ? r.revision : baseRevision;
      setBase({ key: k, stageId: sid, revision, config: sent });
      setStatus({ kind: 'saved', message: `Saved${revision != null ? ` as version ${revision}` : ''}. Applies to new attempts only; attempts already started keep the settings captured at their Case Start.` });
    } catch (e) {
      if (keyRef.current !== k) return;
      if (isConflict(e)) {
        // Keep the draft as it is; show what the server has now; never rebase silently.
        setStatus({ kind: 'conflict', message: `Not saved: someone saved a newer version of ${stages.find((s) => s.id === sid)?.label ?? sid} after you opened it (you edited version ${baseRevision ?? '?'}). Your draft is kept.` });
        loadConfig(sid).then((now) => {
          if (keyRef.current !== k || !isVersioned(now)) return;
          setStatus((st) => (st.kind === 'conflict' ? { ...st, serverRevision: now.revision, changed: changedFields(sent, now.config) } : st));
        }).catch(() => { /* the conflict message stands without the details */ });
      } else {
        setStatus({ kind: 'error', message: `Not saved: ${errText(e)}. Your changes are still here; you can try again.` });
      }
    } finally { savingRef.current = false; setSaving(false); }
  };
  /** Explicit discard: the draft is replaced only after the user confirms AND the server version has loaded. */
  const reloadServerVersion = async () => {
    if (dirty && !window.confirm('Discard your draft and load the version saved on the server?')) return;
    try { if (await load(stageId, key)) setStatus({ kind: 'idle' }); }
    catch (e) { setStatus((st) => ({ ...st, kind: st.kind === 'conflict' ? 'conflict' : 'error', message: `Could not load the server version (${errText(e)}). Your draft is kept.` })); }
  };

  return (
    <section className="space-y-5" aria-label="Monitoring authoring">
      <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Stage">
        {stages.map((s) => (
          <button key={s.id} role="tab" aria-selected={s.id === stageId} type="button" disabled={saving && s.id !== stageId} onClick={() => switchStage(s.id)}
            className={`rounded-md border px-3 py-1.5 text-sm ${s.id === stageId ? 'border-blue-600 bg-blue-50 font-semibold text-blue-800' : 'border-slate-300 text-slate-700'}`}>{s.label}</button>
        ))}
      </div>
      {!draft ? <p className="text-sm text-slate-600">{status.kind === 'error' ? status.message : 'Loading stage…'}</p> : (
        <>
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700">
            <p data-testid="editing-label">Editing <strong>{stageLabel}</strong>{base?.revision != null && <> · saved settings version <strong data-testid="editing-version">{base.revision}</strong></>}</p>
            <p data-testid="frozen-note" className="mt-1 text-xs text-slate-600">{FROZEN_AT_CASE_START}</p>
          </div>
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
            <button type="button" onClick={save} disabled={!dirty || errors.length > 0 || saving} aria-busy={saving} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save stage'}</button>
            <button type="button" onClick={() => { if (base) { setDraft(structuredClone(base.config)); setStatus({ kind: 'idle' }); } }} disabled={!dirty || saving} className="rounded-md border border-slate-300 px-3 py-2 text-sm disabled:opacity-50">Discard changes</button>
            {dirty && <span className="text-xs text-slate-500">Unsaved changes</span>}
          </div>
          {status.kind === 'saved' && <p role="status" className="text-sm text-green-700">{status.message}</p>}
          {status.kind === 'error' && <p role="alert" className="text-sm text-red-700">{status.message}</p>}
          {status.kind === 'conflict' && (
            <div role="alert" data-testid="save-conflict" className="space-y-2 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              <p>{status.message}</p>
              {status.serverRevision != null && <p data-testid="conflict-server">The server now has version {status.serverRevision}.{status.changed && status.changed.length > 0 ? ` Settings that differ from your draft: ${status.changed.join(', ')}.` : ''}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={reloadServerVersion}>Reload server version (discards your draft)</button>
                <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => setStatus({ kind: 'idle' })}>Keep editing</button>
              </div>
            </div>
          )}

          <div className="rounded-md border-2 border-dashed border-amber-400 p-3">
            <p className="mb-2 text-sm font-semibold text-amber-900">Author preview: the whole stage, including events learners have not reached. Learners never see this.</p>
            {preview ? <MonitoringChart window={preview} viewStartSec={0} viewEndSec={draft.stageDurationSec} fetal={draft.fetalChannelsEnabled} oximetry={!!activeOximetry(draft)} marks={[]} hoverSec={null} onHover={() => {}} reviewing={false} /> : <p className="text-sm text-slate-500">Fix the problems above to see the tracing.</p>}
          </div>
        </>
      )}
    </section>
  );
}

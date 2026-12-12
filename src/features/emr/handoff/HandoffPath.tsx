import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { createAttemptClock, formatElapsed } from '../monitoring/clock';
import type { AttemptClock } from '../monitoring/types';
import {
  MAX_ACTION_CHARS, MAX_SIGN_OUT_CHARS, MIN_SIGN_OUT_CHARS, addAction, advance, ensureSnapshot, initialState, isStageComplete,
  loadState, saveState, signOutStage, type KeyValueStorage,
} from './state';
import VitalsFlowsheet, { type FlowsheetRow } from './VitalsFlowsheet';
import { STAGE_IDS, type HandoffSource, type HandoffState, type LearnerStageContent, type StageId, type StageProgress, type TeamCareEntry } from './types';

export interface HandoffMonitoringArgs {
  patientId: string; stageId: StageId; stageIndex: number; attemptId: string; clock: AttemptClock;
  /** Monitoring settings frozen when this stage opened. Use this, never the live config, for the running attempt. */
  monitoring: unknown;
}

export interface HandoffPathProps {
  patientId: string;
  source: HandoffSource;
  storage: KeyValueStorage;
  now?: () => number;
  /** Renders the monitoring tab for the stage that is open. Earlier stages are not re-opened. */
  renderMonitoring?: (args: HandoffMonitoringArgs) => ReactNode;
  /** The monitor's live reading for the open stage, shown in the flowsheet card but kept apart from charted rows. */
  renderLiveReading?: (args: HandoffMonitoringArgs) => ReactNode;
}

type EntryKind = 'team_care' | 'opening_note' | 'learner_action' | 'sign_out';
const KIND: Record<EntryKind, { badge: string; who: string; box: string; pill: string }> = {
  team_care: { badge: 'Team care', who: 'Done by the team, not by you', box: 'border-violet-300 bg-violet-50', pill: 'bg-violet-700 text-white' },
  opening_note: { badge: 'Opening nursing note', who: 'Written for this handoff', box: 'border-slate-300 bg-slate-50', pill: 'bg-slate-700 text-white' },
  learner_action: { badge: 'Your action', who: 'Recorded by you', box: 'border-blue-300 bg-blue-50', pill: 'bg-blue-700 text-white' },
  sign_out: { badge: 'Your sign-out', who: 'Written by you · read-only', box: 'border-green-300 bg-green-50', pill: 'bg-green-700 text-white' },
};

function Entry({ kind, meta, children }: { kind: EntryKind; meta?: string; children: ReactNode }) {
  const k = KIND[kind];
  return (
    <li className={`rounded-md border-l-4 border px-3 py-2 ${k.box}`} data-testid={`entry-${kind}`}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`rounded-full px-2 py-0.5 font-semibold ${k.pill}`}>{k.badge}</span>
        <span className="text-slate-600">{k.who}</span>
        {meta && <span className="ml-auto tabular-nums text-slate-600">{meta}</span>}
      </div>
      <div className="mt-1 whitespace-pre-wrap text-sm text-slate-900">{children}</div>
    </li>
  );
}

const careMeta = (c: TeamCareEntry) => (c.minutesBeforeStart === 0 ? 'as the stage opened' : `${c.minutesBeforeStart} min before this stage`);

/** Everything the learner was given for a stage plus what they wrote in it. Read-only, used for stages already signed out. */
function StageRecord({ content, progress }: { content: LearnerStageContent | null; progress: StageProgress }) {
  return (
    <ul className="space-y-2" aria-label="Stage record, read-only">
      {content?.teamCare.map((c) => <Entry key={c.id} kind="team_care" meta={careMeta(c)}><strong>{c.role}:</strong> {c.text}</Entry>)}
      {content && <Entry kind="opening_note">{content.openingNote}</Entry>}
      {progress.actions.map((a) => <Entry key={a.id} kind="learner_action" meta={formatElapsed(a.atSec)}>{a.text}</Entry>)}
      {progress.signOut && <Entry kind="sign_out" meta={formatElapsed(progress.signOut.atSec)}>{progress.signOut.text}</Entry>}
    </ul>
  );
}

export default function HandoffPath({ patientId, source, storage, now = Date.now, renderMonitoring, renderLiveReading }: HandoffPathProps) {
  const [state, setState] = useState<HandoffState>(() => {
    const saved = loadState(storage, patientId);
    if (saved) return saved;
    const created = initialState(patientId, now());
    saveState(storage, created);
    return created;
  });
  const [label, setLabel] = useState('');
  const [error, setError] = useState('');
  const [actionText, setActionText] = useState('');
  const [signOutText, setSignOutText] = useState('');

  /** Always works from what is saved, so a second click, a second tab or a reload can't apply a step twice. */
  const mutate = (fn: (s: HandoffState) => HandoffState) => {
    const latest = loadState(storage, patientId) ?? state;
    const next = fn(latest);
    if (next !== latest) saveState(storage, next);
    setState(next);
  };

  const index = state.currentIndex;
  const current = state.stages[index];
  const stageId = STAGE_IDS[index];
  const complete = isStageComplete(state, index);
  const isLast = index === STAGE_IDS.length - 1;

  useEffect(() => { let alive = true; source.getMeta().then((m) => alive && setLabel(m.learnerLabel)).catch((e) => alive && setError(String(e?.message ?? e))); return () => { alive = false; }; }, [source]);

  // Open the current stage: fetch its content once and freeze it into the saved progress. No other stage is ever requested.
  useEffect(() => {
    if (current.snapshot) return;
    let alive = true;
    source.getStage(index, index)
      .then((content) => { if (alive) mutate((s) => ensureSnapshot(s, index, content)); })
      .catch((e) => alive && setError(String(e?.message ?? e)));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, index, !!current.snapshot]);

  // Another tab moved the same learner forward.
  useEffect(() => {
    const sync = () => { const s = loadState(storage, patientId); if (s) setState(s); };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storage, patientId]);

  const attemptId = `handoff-${patientId}-${stageId}`;
  const clock = useMemo(() => createAttemptClock(attemptId, storage, now, { startedAtMs: current.startedAtMs }), [attemptId, storage, now, current.startedAtMs]);

  const onContinue = () => {
    // advance() only applies from the stage the click was made on, so a second click finds it already done.
    mutate((s) => advance(s, index, now()));
    setActionText(''); setSignOutText('');
  };

  const earlier = state.stages.slice(0, index);
  // Only stages that have opened. Each row comes from that stage's frozen snapshot, never from a stage ahead.
  const flowsheetRows: FlowsheetRow[] = state.stages.map((p, i) => ({ stageId: STAGE_IDS[i], vitals: p.snapshot?.openingVitals ?? null, isCurrent: i === index }));
  const monitoringArgs = { patientId, stageId, stageIndex: index, attemptId, clock, monitoring: current.snapshot?.monitoring };
  const nextId = STAGE_IDS[index + 1];

  return (
    <section className="space-y-4" aria-label="Handoff path" data-testid="handoff-path">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-slate-900">{label || 'Patient'}</h2>
        <ol className="flex items-center gap-2 text-sm" aria-label="Progress">
          {STAGE_IDS.map((id, i) => {
            const status = i < index || (i === index && complete) ? 'done' : i === index ? 'current' : 'locked';
            return (
              <li key={id} data-testid={`step-${id}`} data-status={status} aria-current={status === 'current' ? 'step' : undefined}
                className={`rounded-full border px-3 py-1 ${status === 'current' ? 'border-blue-600 bg-blue-50 font-semibold text-blue-900' : status === 'done' ? 'border-green-600 bg-green-50 text-green-900' : 'border-slate-300 text-slate-500'}`}>
                Stage {id}{status === 'done' ? ' ✓' : status === 'locked' ? ' · not open' : ''}
              </li>
            );
          })}
        </ol>
      </header>

      {error && <p role="alert" className="rounded border border-red-200 bg-red-50 p-2 text-sm text-red-800">{error}</p>}

      {earlier.length > 0 && (
        <div className="space-y-2" data-testid="previous-stages">
          <h3 className="text-sm font-semibold text-slate-800">Earlier stages <span className="font-normal text-slate-500">(read-only)</span></h3>
          {earlier.map((p, i) => (
            <details key={STAGE_IDS[i]} className="rounded-md border border-slate-300 bg-white p-3" data-testid={`earlier-${STAGE_IDS[i]}`}>
              <summary className="cursor-pointer text-sm font-semibold text-slate-800">Stage {STAGE_IDS[i]} · signed out · read-only</summary>
              <div className="mt-3"><StageRecord content={p.snapshot} progress={p} /></div>
            </details>
          ))}
        </div>
      )}

      <div className="space-y-4 rounded-lg border-2 border-blue-200 bg-white p-4" data-testid={`current-${stageId}`}>
        <h3 className="text-base font-bold text-slate-900">Stage {stageId}{complete ? ' · signed out' : ''}</h3>

        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)]">
          <div>
            {!current.snapshot ? <p role="status" className="text-sm text-slate-600">Opening Stage {stageId}…</p> : (
              <section aria-label="Handed over to you" className="space-y-2">
                <h4 className="text-sm font-semibold text-slate-800">Handed over to you <span className="font-normal text-slate-500">(read-only)</span></h4>
                <ul className="space-y-2">
                  {current.snapshot.teamCare.map((c) => <Entry key={c.id} kind="team_care" meta={careMeta(c)}><strong>{c.role}:</strong> {c.text}</Entry>)}
                  <Entry kind="opening_note">{current.snapshot.openingNote}</Entry>
                </ul>
              </section>
            )}
          </div>
          {current.snapshot && <VitalsFlowsheet rows={flowsheetRows} live={renderLiveReading?.(monitoringArgs)} />}
        </div>

        {current.snapshot && renderMonitoring?.(monitoringArgs)}

        <section aria-label="Your actions" className="space-y-2">
          <h4 className="text-sm font-semibold text-slate-800">Your actions in Stage {stageId}</h4>
          {current.actions.length === 0 && <p className="text-sm text-slate-500">Nothing recorded yet.</p>}
          {current.actions.length > 0 && <ul className="space-y-2">{current.actions.map((a) => <Entry key={a.id} kind="learner_action" meta={formatElapsed(a.atSec)}>{a.text}</Entry>)}</ul>}
          {!complete && (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); mutate((s) => addAction(s, index, actionText, now())); setActionText(''); }}>
              <label className="min-w-[14rem] flex-1 text-xs font-medium text-slate-600">Record an action
                <input value={actionText} maxLength={MAX_ACTION_CHARS} onChange={(e) => setActionText(e.target.value)} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" placeholder="Placeholder: what you did" />
              </label>
              <button type="submit" disabled={!actionText.trim()} className="rounded-md border border-blue-600 px-3 py-1.5 text-sm font-medium text-blue-700 disabled:opacity-50">Add action</button>
            </form>
          )}
        </section>

        <section aria-label="Your sign-out" className="space-y-2">
          <h4 className="text-sm font-semibold text-slate-800">Sign-out to the next nurse</h4>
          {current.signOut ? (
            <ul><Entry kind="sign_out" meta={formatElapsed(current.signOut.atSec)}>{current.signOut.text}</Entry></ul>
          ) : (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); mutate((s) => signOutStage(s, index, signOutText, now())); setSignOutText(''); }}>
              <label className="block text-xs font-medium text-slate-600">Your sign-out (at least {MIN_SIGN_OUT_CHARS} characters; it cannot be edited after you sign out)
                <textarea value={signOutText} maxLength={MAX_SIGN_OUT_CHARS} onChange={(e) => setSignOutText(e.target.value)} rows={3} className="mt-1 w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm" placeholder="Placeholder: handoff summary" />
              </label>
              <button type="submit" disabled={signOutText.trim().length < MIN_SIGN_OUT_CHARS} className="rounded-md bg-slate-800 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Sign out of Stage {stageId}</button>
            </form>
          )}
        </section>

        {complete && !isLast && (
          <div className="border-t border-slate-200 pt-3">
            <button type="button" onClick={onContinue} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700">Continue to Stage {nextId}</button>
          </div>
        )}
        {complete && isLast && <p role="status" className="rounded border border-green-300 bg-green-50 p-3 text-sm font-medium text-green-900" data-testid="path-complete">All three stages are signed out. The handoff path is complete.</p>}
      </div>
    </section>
  );
}

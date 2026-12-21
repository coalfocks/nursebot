import { TelemetryStrip } from './TelemetryStrip';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MonitoringChart, VIEW_WINDOW_SEC } from './MonitoringChart';
import { formatElapsed, loadMarks, loadTestOrders, saveMarks, saveTestOrders, type KeyValueStorage } from './clock';
import { OxygenTimeline } from './OxygenTimeline';
import { FETAL_CHANGED_EVENT } from './fetalConnection';
import { supportLabel } from './oximetry';
import type { AttemptClock, LearnerMark, LearnerMeta, LearnerMonitoringSource, LearnerWindow, OxygenTimelineEntry, SupportDevice, SupportState } from './types';

export interface EmrMonitoringTabProps {
  attemptId: string;
  source: LearnerMonitoringSource;
  clock: AttemptClock;
  storage: KeyValueStorage;
  /** Test hook: how often the live view re-reads the clock. */
  tickMs?: number;
  /** Preview only: shows a form that places a synthetic oxygen order, to demonstrate that an order alone changes nothing. */
  allowTestOrders?: boolean;
}

const PAGE_SEC = 60;

/**
 * Learner view. It only knows the attempt clock and a LearnerMonitoringSource, so it has no way to read
 * future samples, scheduled events, baselines or author settings, and it imports nothing from the authoring side.
 */
export default function EmrMonitoringTab({ attemptId, source, clock, storage, tickMs = 1000, allowTestOrders = false }: EmrMonitoringTabProps) {
  const [meta, setMeta] = useState<LearnerMeta | null>(null);
  const [error, setError] = useState('');
  const [nowSec, setNowSec] = useState(() => Math.floor(clock.elapsedSec()));
  const [reviewEnd, setReviewEnd] = useState<number | null>(null); // null = live
  const [win, setWin] = useState<LearnerWindow | null>(null);
  // Set once the source reports the clock has passed the end of the stage. The clock keeps running; the trace does not.
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [marks, setMarks] = useState<LearnerMark[]>(() => loadMarks(attemptId, storage));
  const [selectedMarkId, setSelectedMarkId] = useState('');
  const selectedMark = marks.find((m) => m.id === selectedMarkId) ?? marks[marks.length - 1];
  const [markLabel, setMarkLabel] = useState('');
  const [testOrders, setTestOrders] = useState<OxygenTimelineEntry[]>(() => (allowTestOrders ? loadTestOrders(attemptId, storage) : []));
  const request = useRef(0);
  // A slower live response is still useful until a newer one arrives. A history jump
  // starts a new group, so late live samples can never replace the reviewed strip.
  const accepted = useRef(0);
  const group = useRef(0);
  const [refresh, setRefresh] = useState(0);
  // Full-screen monitor: the strip over the whole viewport (34 px bar + the channel stack), so all four channels fit even when
  // the EMR page chrome (nav, patient list, sticky banner) leaves little room, e.g. at high browser zoom. Presentation only.
  const sectionRef = useRef<HTMLElement>(null);
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => {
    if (!fullScreen) return;
    // The expanded view is modal. Keep keyboard focus out of the chart and nav behind it.
    const section = sectionRef.current;
    const hidden: HTMLElement[] = [];
    for (let node: HTMLElement | null = section; node && node !== document.body; node = node.parentElement) {
      for (const sibling of Array.from(node.parentElement?.children ?? [])) {
        if (sibling !== node && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          hidden.push(sibling);
        }
      }
    }
    const toggle = section?.querySelector<HTMLButtonElement>('[aria-pressed]');
    toggle?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFullScreen(false);
      if (e.key !== 'Tab' || !section) return;
      const items = section.querySelectorAll<HTMLElement>('button:enabled, input:enabled, select:enabled');
      const first = items[0], last = items[items.length - 1];
      if (document.activeElement === (e.shiftKey ? first : last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      hidden.forEach((el) => { el.inert = false; });
      toggle?.focus();
    };
  }, [fullScreen]);

  useEffect(() => { let alive = true; source.getMeta().then((m) => alive && setMeta(m)).catch((e) => alive && setError(String(e?.message ?? e))); return () => { alive = false; }; }, [source]);

  // Wall-clock based: re-read on every tick and whenever the tab becomes visible again.
  useEffect(() => {
    const sync = () => setNowSec(Math.floor(clock.elapsedSec()));
    const id = setInterval(sync, tickMs);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', sync); window.removeEventListener('focus', sync); };
  }, [clock, tickMs]);

  const liveEnd = endedAt ?? nowSec; // newest sample the learner can look at
  const ended = endedAt != null;
  const completedCase = ended && win?.endReason === 'completed';
  // The fetal strip can start mid-attempt (after a fetal event is recorded server-side); refetch when that happens.
  useEffect(() => {
    const bump = () => setRefresh((n) => n + 1);
    window.addEventListener(FETAL_CHANGED_EVENT, bump);
    return () => window.removeEventListener(FETAL_CHANGED_EVENT, bump);
  }, []);

  const reviewing = reviewEnd != null && reviewEnd < liveEnd;
  const viewEnd = reviewing ? (reviewEnd as number) : liveEnd;
  const cardiac = !!meta?.telemetryEnabled;
  const windowSec = cardiac ? 6 : VIEW_WINDOW_SEC;
  const viewStart = viewEnd - (cardiac ? 8 : VIEW_WINDOW_SEC);

  useEffect(() => {
    const token = ++group.current;
    return () => { group.current = token + 1; };
  }, [source, reviewing, reviewEnd, refresh, ended, cardiac]);

  useEffect(() => {
    if (!meta?.enabled) return;
    const batch = group.current;
    const current = () => batch === group.current && (cardiac && !reviewing ? id > accepted.current : id === request.current);
    const id = ++request.current;
    source.getWindow({ fromSec: Math.max(0, viewStart), toSec: viewEnd })
      .then((w) => { if (current()) { accepted.current = id; setWin(w); setError(''); if (w.traceEndedAtSec != null) setEndedAt(w.traceEndedAtSec); } })
      .catch((e) => { if (current()) { accepted.current = id; setError(String(e?.message ?? e)); } });
  }, [source, meta?.enabled, viewStart, viewEnd, refresh, reviewing, cardiac, reviewEnd, ended]);

  // Full screen scrolls inside the section: after a history jump, bring the strip back into view at the top.
  const stripToTop = useCallback(() => { if (fullScreen && sectionRef.current) sectionRef.current.scrollTop = 0; }, [fullScreen]);
  const goLive = useCallback(() => { setReviewEnd(null); stripToTop(); }, [stripToTop]);
  const scrollBy = (delta: number) => { setReviewEnd(() => Math.min(liveEnd, Math.max(Math.min(windowSec, liveEnd), viewEnd + delta))); stripToTop(); };
  const addMark = () => {
    const next = [...marks, { id: `m-${Date.now()}-${marks.length}`, atSec: nowSec, label: markLabel.trim() || `Mark ${marks.length + 1}` }];
    setSelectedMarkId(next[next.length - 1].id); setMarks(next); saveMarks(attemptId, storage, next); setMarkLabel('');
  };
  const placeTestOrder = (o: { device: SupportDevice; flowLpm: number | null; fio2Pct: number | null }) => {
    const entry: OxygenTimelineEntry = { id: `t-${Date.now()}-${testOrders.length}`, atSec: nowSec, kind: 'ordered', support: { kind: 'device', ...o } };
    const next = [...testOrders, entry];
    setTestOrders(next); saveTestOrders(attemptId, storage, next);
  };
  const removeMark = (id: string) => { const next = marks.filter((m) => m.id !== id); setMarks(next); saveMarks(attemptId, storage, next); };
  const jumpToMark = (m: LearnerMark) => { setReviewEnd(Math.min(liveEnd, Math.max(Math.min(windowSec, liveEnd), m.atSec + (cardiac ? 3 : 60)))); stripToTop(); };

  if (!meta) return <p className="text-sm text-slate-600" role="status">{error || 'Loading monitoring…'}</p>;
  if (!meta.enabled) return <p className="rounded border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700">Monitoring is not used in this room.</p>;
  // Never draw an empty strip labeled Live while the first answer is in flight, or while the clock is ahead of a trace that has ended.
  if (!win) return <p className="text-sm text-slate-600" role="status">{error || 'Loading monitoring…'}</p>;

  const idx = hoverSec != null && win ? hoverSec - win.fromSec : -1;
  const at = (arr: (number | null)[]) => (idx >= 0 && idx < arr.length ? arr[idx] : undefined);
  const show = (v: number | null | undefined, unit: string) => (v === undefined ? '' : v === null ? 'signal lost' : `${v} ${unit}`);
  // Support in place at the hovered point, or at the right edge of the view. Taken only from applied segments, never from orders.
  const probeSec = hoverSec ?? viewEnd;
  const probeIdx = win.spo2.length ? probeSec - win.fromSec : -1;
  const spo2Here = probeIdx >= 0 && probeIdx < win.spo2.length ? win.spo2[probeIdx] : undefined;
  const supportHere: SupportState | undefined = [...win.supportSegments].reverse().find((s) => s.startSec <= probeSec)?.support;
  const timeline = [...win.oxygenTimeline, ...testOrders.filter((o) => o.atSec <= nowSec)]
    .sort((a, b) => a.atSec - b.atSec || (a.kind === b.kind ? 0 : a.kind === 'ordered' ? -1 : 1));
  // Fetal channels are active only from the moment the source says the monitor was connected (never from settings alone).
  const fetalConnectedAt = win.fetalConnectedAtSec;
  const fetalActive = fetalConnectedAt != null;
  const activeChannels = [...(cardiac ? ['ECG lead II'] : fetalActive ? ['Fetal heart rate', 'External TOCO', 'Maternal pulse'] : ['Maternal pulse']), ...(meta.oximetryEnabled ? ['SpO₂ with oxygen support'] : [])];
  const sliderMin = Math.min(windowSec, liveEnd);
  // Interval key for the top bar. The FHR part only when the fetal monitor is connected (FHR is drawn).
  // Full-screen bar while reviewing history: the review controls (Return to live) join the 34 px bar, so the badge shows "Review",
  // the clock drops its visible "Attempt time" label (kept for screen readers and in title) and the gaps tighten. That leaves room
  // for the WHOLE interval key next to Exit full screen at 731x411 (1280x720 at 175% zoom). Presentation only.
  const compactBar = fullScreen && reviewing;
  const intervalKey = cardiac ? '6 s strip · 0.2 s per large box' : fetalActive ? '10 s per division · 1 min bold · FHR 10 bpm/row' : '10 s per division · 1 min bold';

  const statusNotes = (
    <>
        {reviewing && <p role="status" className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-xs text-amber-900">Showing the tracing up to {formatElapsed(viewEnd)}. {ended ? `The trace ended at ${formatElapsed(liveEnd)}.` : `Live is at ${formatElapsed(liveEnd)}.`}</p>}
        {ended && <p role="status" data-testid="trace-ended" className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs text-slate-800">{completedCase ? `The case was completed at ${formatElapsed(liveEnd)}. Monitoring stopped there and nothing was recorded after it.` : `Trace ended at ${formatElapsed(liveEnd)}. The monitor recorded nothing after that.`} You can still scroll back through the tracing.</p>}
        <p className={fetalActive || cardiac ? 'sr-only' : 'text-sm text-slate-600'} data-testid="active-channels">
          Active channels: {activeChannels.join(', ')}.{!fetalActive && !cardiac && ' Fetal monitoring is not connected.'}
        </p>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </>
  );

  return (
    <section ref={sectionRef} className={fullScreen ? 'fixed inset-0 z-[100] flex flex-col overflow-y-auto bg-white' : 'flex h-full flex-col gap-1'} aria-label="Monitoring" data-testid="monitoring-section" data-fullscreen={fullScreen ? 'true' : 'false'} role={fullScreen ? 'dialog' : undefined} aria-modal={fullScreen ? true : undefined}>
      <div className={fullScreen ? 'flex min-h-[34px] shrink-0 flex-wrap items-center justify-between gap-x-2 min-[720px]:h-[34px] min-[720px]:flex-nowrap border-b border-slate-200 px-2' : 'flex shrink-0 flex-wrap items-center justify-between gap-1.5'} data-testid="monitor-header" data-compact={compactBar ? 'true' : 'false'}>
        <div className={`flex min-w-0 flex-wrap items-center ${compactBar ? 'gap-2' : 'gap-3'}`}>
          <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${reviewing ? 'bg-amber-100 text-amber-900' : ended ? 'bg-slate-200 text-slate-800' : 'bg-green-100 text-green-800'}`} data-testid="live-badge">
            <span className={`h-2 w-2 rounded-full ${reviewing ? 'bg-amber-500' : ended ? 'bg-slate-500' : 'animate-pulse bg-green-600'}`} />{reviewing ? (compactBar ? <><span aria-hidden="true">Review</span><span className="sr-only">Reviewing history</span></> : 'Reviewing history') : completedCase ? 'Case completed' : ended ? 'Trace ended' : 'Live'}
          </span>
          <span className="shrink-0 whitespace-nowrap text-sm text-slate-700" data-testid="attempt-clock" title={compactBar ? 'Attempt time' : undefined}><span className={compactBar ? 'sr-only' : undefined}>Attempt time </span><strong className="tabular-nums">{formatElapsed(nowSec)}</strong></span>
          <span className="min-w-0 text-xs text-slate-600" data-testid="interval-key" title={intervalKey}>{intervalKey}</span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {reviewing && (
            <button type="button" onClick={goLive} aria-label={ended ? 'Return to end of trace' : 'Return to live'} className={`rounded-md bg-green-600 font-medium text-white hover:bg-green-700 ${fullScreen ? 'px-2 py-0.5 text-xs' : 'px-3 py-0.5 text-sm'}`}>{compactBar && ended ? 'End of trace' : ended ? 'Return to end of trace' : 'Return to live'}</button>
          )}
          <button type="button" onClick={() => setFullScreen((f) => !f)} aria-pressed={fullScreen} data-testid="monitor-fullscreen-toggle" className="rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 hover:bg-slate-50">{fullScreen ? 'Exit full screen' : 'Full screen'}</button>
        </div>
      </div>
      {cardiac ? (
        error || (reviewing ? win.toSec !== viewEnd : Math.abs(win.toSec - viewEnd) > 3)
          ? <p role="status" className="p-4 text-sm">Waiting for current telemetry…</p>
          : <TelemetryStrip data={win} live={!reviewing && !ended} />
      ) : <MonitoringChart fitFrame window={win} viewStartSec={viewStart} viewEndSec={viewEnd} fetal={fetalActive} fetalConnectedAtSec={fetalConnectedAt} oximetry={meta.oximetryEnabled} marks={marks} hoverSec={hoverSec} onHover={setHoverSec} reviewing={reviewing} endedAtSec={endedAt} />}
      <div className={fullScreen ? 'shrink-0 space-y-1 p-2' : 'shrink-0 space-y-1'}>
      {statusNotes}
      {!cardiac && <div className={meta.oximetryEnabled || hoverSec != null ? 'flex flex-wrap items-center justify-between gap-x-2 rounded border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-950' : 'min-h-[1.625rem]'}>
      <p className="tabular-nums empty:hidden" data-testid="hover-readout">
        {hoverSec != null && win && (<>At {formatElapsed(hoverSec)}{fetalActive && (hoverSec < (fetalConnectedAt as number) ? <> · Fetal monitor not connected</> : <> · FHR {show(at(win.fhr), 'bpm')} · TOCO {show(at(win.toco), 'relative')}</>)} · Maternal pulse {show(at(win.maternal), 'bpm')}</>)}
      </p>
      {meta.oximetryEnabled && (
        <p className="tabular-nums" data-testid="oximetry-readout">
          At <strong className="tabular-nums">{formatElapsed(probeSec)}</strong>{hoverSec == null ? ' (right edge of the view)' : ''}
          {' · '}SpO₂ <strong>{spo2Here === undefined ? '' : spo2Here === null ? 'signal lost' : `${spo2Here}%`}</strong>
          {' · '}Support: <strong>{supportHere ? supportLabel(supportHere) : ''}</strong>
        </p>
      )}
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex min-w-0 flex-[1_1_28rem] flex-wrap items-center gap-1" aria-label="Review history">
        <button type="button" onClick={() => scrollBy(-PAGE_SEC * 5)} disabled={viewEnd <= sliderMin} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-40">&laquo; 5 min</button>
        <button type="button" onClick={() => scrollBy(cardiac ? -6 : -PAGE_SEC)} disabled={viewEnd <= sliderMin} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-40">&lsaquo; {cardiac ? '6 s' : '1 min'}</button>
        <input type="range" aria-label="Scroll tracing" min={sliderMin} max={Math.max(sliderMin, liveEnd)} value={viewEnd} disabled={liveEnd <= sliderMin}
          onChange={(e) => { const v = Number(e.target.value); setReviewEnd(v >= liveEnd ? null : v); }} className="min-w-[7rem] flex-1" />
        <button type="button" onClick={() => scrollBy(cardiac ? 6 : PAGE_SEC)} disabled={!reviewing} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-40">{cardiac ? '6 s' : '1 min'} &rsaquo;</button>
        <button type="button" onClick={() => scrollBy(PAGE_SEC * 5)} disabled={!reviewing} className="rounded border border-slate-300 px-2 py-1 text-xs disabled:opacity-40">5 min &raquo;</button>
      </div>
      <div className="flex min-w-0 flex-[1_1_24rem] flex-wrap items-center gap-1">
        <label htmlFor="mark-label" className="sr-only">Time mark (optional note)</label>
        <input id="mark-label" value={markLabel} maxLength={60} onChange={(e) => setMarkLabel(e.target.value)}
          className="min-w-[8rem] flex-1 rounded-md border border-slate-300 px-2 py-1 text-sm" placeholder="Time mark (optional note)" />
        <button type="button" onClick={addMark} disabled={ended} className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50">Mark current time ({formatElapsed(nowSec)})</button>
      </div>
      </div>
      {selectedMark && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <select aria-label="Time marks" value={selectedMark.id} onChange={(e) => setSelectedMarkId(e.target.value)}
            className="min-w-0 max-w-full flex-1 rounded border border-slate-300 bg-white px-2 py-1">
            {marks.map((m) => <option key={m.id} value={m.id}>{formatElapsed(m.atSec)} · {m.label}</option>)}
          </select>
          <button type="button" onClick={() => jumpToMark(selectedMark)} className="text-blue-700 underline">View</button>
          <button type="button" onClick={() => removeMark(selectedMark.id)} className="text-slate-700 underline">Remove</button>
        </div>
      )}
      {allowTestOrders && meta.oximetryEnabled && <OxygenTimeline entries={timeline} onPlaceTestOrder={allowTestOrders ? placeTestOrder : undefined} />}
      </div>
    </section>
  );
}

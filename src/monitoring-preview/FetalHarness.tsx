import { useEffect, useState } from 'react';
import { FETAL_MODE_LABELS, applyFetalEvent, fetalConnectedAt, loadFetalState, saveFetalState, type FetalEvent, type FetalStartMode } from '../features/emr/monitoring/fetalConnection';
import { formatElapsed } from '../features/emr/monitoring/clock';

export interface FetalHarnessProps {
  attemptId: string;
  mode: FetalStartMode;
  /** Attempt seconds right now (from the same attempt clock the learner tab uses). The harness never touches the clock. */
  nowSec: () => number;
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void };
}

/**
 * TEST HARNESS ONLY. Synthetic buttons that stand in for the real events (a prerequisite, an order, the monitor actually
 * being connected). Rendered outside the learner components, which never receive these controls or the event names.
 */
export default function FetalHarness({ attemptId, mode, nowSec, storage }: FetalHarnessProps) {
  const [state, setState] = useState(() => loadFetalState(attemptId, storage));
  const [message, setMessage] = useState('');
  useEffect(() => { setState(loadFetalState(attemptId, storage)); setMessage(''); }, [attemptId, storage]);

  // Always apply on top of what is saved, so a double-click or a second tab can't record an event twice.
  const fire = (event: FetalEvent) => {
    const latest = loadFetalState(attemptId, storage);
    const result = applyFetalEvent(mode, latest, event, nowSec());
    if (result.applied) saveFetalState(attemptId, storage, result.state);
    setState(result.applied ? result.state : latest);
    setMessage(result.message);
  };
  const at = fetalConnectedAt(mode, state);

  return (
    <div className="space-y-2 rounded border border-amber-300 bg-white p-2 text-xs" data-testid="fetal-harness">
      <p className="font-semibold text-amber-900">Fetal strip start (harness only): {FETAL_MODE_LABELS[mode]}</p>
      {mode === 'off' || mode === 'connected' ? (
        <p className="text-amber-900">No events apply in this mode.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          {mode === 'prerequisite_order_connection' && <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire('prerequisite')}>1. Prerequisite event</button>}
          <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire('order')}>{mode === 'prerequisite_order_connection' ? '2. ' : '1. '}Place fetal monitor order</button>
          <button type="button" className="rounded border border-amber-500 px-2 py-1" onClick={() => fire('connect')}>{mode === 'prerequisite_order_connection' ? '3. ' : '2. '}Connect fetal monitor</button>
        </div>
      )}
      <p className="text-amber-900" data-testid="fetal-harness-state">
        {mode === 'prerequisite_order_connection' && <>Prerequisite: {state.prerequisiteAtSec == null ? 'not yet' : formatElapsed(state.prerequisiteAtSec)} · </>}
        {(mode === 'prerequisite_order_connection' || mode === 'order_connection') && <>Order: {state.orderAtSec == null ? 'not yet' : formatElapsed(state.orderAtSec)} · </>}
        Fetal strip: {at == null ? 'not started' : at === 0 ? 'from the start of the stage' : `started at ${formatElapsed(at)}`}
      </p>
      {message && <p role="status" className="text-amber-900">{message}</p>}
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { createServerAttemptClock, createServerLearnerSource, monitoringApiBase, MonitoringApiError } from './serverApi';
import type { AttemptClock, LearnerMonitoringSource } from './types';

export type EmrMonitoringState =
  | { status: 'off' | 'loading' | 'disabled' }
  | { status: 'error'; message: string }
  | { status: 'enabled'; attemptId: string; source: LearnerMonitoringSource; clock: AttemptClock };

/**
 * Asks the server whether Monitoring applies to this assignment, once per assignment. 'off' means the feature is not
 * built in (or there is no assignment); 'disabled' means the server said this room has no monitoring or this
 * learner may not use it. Both render nothing, so existing rooms look exactly as they did.
 */
export function useEmrMonitoring(assignmentId: string | undefined): EmrMonitoringState {
  const apiOn = monitoringApiBase() != null;
  const [state, setState] = useState<{ forId?: string; value: EmrMonitoringState }>({ value: { status: apiOn && assignmentId ? 'loading' : 'off' } });
  const clock = useMemo(() => (assignmentId ? createServerAttemptClock(assignmentId) : null), [assignmentId]);
  const source = useMemo(() => (assignmentId && clock ? createServerLearnerSource(assignmentId, clock) : null), [assignmentId, clock]);

  useEffect(() => {
    if (!apiOn || !assignmentId || !source || !clock) { setState({ forId: assignmentId, value: { status: 'off' } }); return; }
    let alive = true;
    setState({ forId: assignmentId, value: { status: 'loading' } });
    source.getMeta().then((meta) => {
      if (!alive) return;
      setState({ forId: assignmentId, value: meta.enabled ? { status: 'enabled', attemptId: `emr-${assignmentId}`, source, clock } : { status: 'disabled' } });
    }).catch((e) => {
      if (!alive) return;
      // Not allowed is not an error to show a learner: they simply do not get the tab.
      if (e instanceof MonitoringApiError && (e.status === 403 || e.status === 404)) setState({ forId: assignmentId, value: { status: 'disabled' } });
      else setState({ forId: assignmentId, value: { status: 'error', message: e instanceof Error ? e.message : String(e) } });
    });
    return () => { alive = false; };
  }, [apiOn, assignmentId, source, clock]);

  return state.forId === assignmentId ? state.value : { status: apiOn && assignmentId ? 'loading' : 'off' };
}

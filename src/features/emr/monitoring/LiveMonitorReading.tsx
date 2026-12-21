import { useEffect, useState } from 'react';
import { supportLabel } from './oximetry';
import type { AttemptClock, LearnerMeta, LearnerMonitoringSource, LearnerWindow, SupportState } from './types';

interface Reading {
  /** Attempt second this reading is for. */
  atSec: number;
  maternal: number | null | undefined;
  spo2: number | null | undefined;
  support: SupportState | undefined;
  ended: boolean;
}

/**
 * The monitor's reading right now, shown on its own. It asks the same source the monitor tab uses, for the current second only,
 * so it can only ever show what the monitor shows: a lost signal reads "Signal lost" (never the last good value), support is
 * only what was applied (an order or an undocumented state never becomes a documented device), and nothing here is saved or
 * copied into the chart.
 */
export default function LiveMonitorReading({ source, clock, tickMs = 1000 }: { source: LearnerMonitoringSource; clock: AttemptClock; tickMs?: number }) {
  const [meta, setMeta] = useState<LearnerMeta | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);

  useEffect(() => { let alive = true; source.getMeta().then((m) => alive && setMeta(m)).catch(() => undefined); return () => { alive = false; }; }, [source]);

  useEffect(() => {
    let alive = true;
    const read = () => {
      const now = Math.floor(clock.elapsedSec());
      source.getWindow({ fromSec: now, toSec: now }).then((w: LearnerWindow) => {
        if (!alive) return;
        const current = w.toSec === now && w.fromSec === now; // nothing is shown for a second that was not sampled
        setReading({
          atSec: now,
          maternal: current ? w.maternal[0] : undefined,
          spo2: current ? w.spo2[0] : undefined,
          support: current ? w.supportSegments.at(-1)?.support : undefined,
          ended: w.traceEndedAtSec != null,
        });
      }).catch(() => { if (alive) setReading(null); });
    };
    read();
    const id = setInterval(read, tickMs);
    return () => { alive = false; clearInterval(id); };
  }, [source, clock, tickMs]);

  const show = (v: number | null | undefined, unit: string) => (v === undefined ? 'No reading' : v === null ? 'Signal lost' : (unit === '%' ? `${v}%` : `${v} ${unit}`));

  return (
    <section aria-label="Live monitor reading" className="space-y-2 rounded-md border border-sky-200 bg-sky-50 p-2.5 text-sm" data-testid="live-reading">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-sky-900">Live monitor reading <span className="font-normal normal-case">(not charted)</span></h4>
      {!reading || !meta ? <p className="text-slate-600">Reading…</p> : reading.ended ? (
        <p className="text-slate-700" data-testid="live-ended">The monitor trace has ended. There is no live reading.</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
          <dt className="text-slate-600">{meta.telemetryEnabled ? 'Heart rate' : 'Maternal pulse'}</dt><dd className="font-semibold tabular-nums" data-testid="live-maternal">{show(reading.maternal, 'bpm')}</dd>
          {meta.oximetryEnabled && (<><dt className="text-slate-600">SpO₂</dt><dd className="font-semibold tabular-nums" data-testid="live-spo2">{show(reading.spo2, '%')}</dd></>)}
          {meta.oximetryEnabled && (
            <>
              <dt className="col-span-2 mt-1 border-t border-sky-200 pt-1 text-slate-600">Applied support (as documented)</dt>
              <dd className="col-span-2 font-semibold" data-testid="live-support">{reading.support ? supportLabel(reading.support) : 'No reading'}</dd>
            </>
          )}
        </dl>
      )}
      <p className="text-xs text-slate-600">Straight from the monitor. It is not entered in the flowsheet unless someone charts it.</p>
    </section>
  );
}

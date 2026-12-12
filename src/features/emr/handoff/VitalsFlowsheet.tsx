import type { ReactNode } from 'react';
import { supportLabel } from '../monitoring/oximetry';
import type { OpeningVitals, StageId } from './types';

export interface FlowsheetRow { stageId: StageId; vitals: OpeningVitals | null; isCurrent: boolean }

const none = <span className="text-slate-500">Not recorded</span>;
const val = (v: number | null, unit = '') => (v == null ? none : <>{v}{unit}</>);

/**
 * Charted observations for the stages the learner has reached, newest last. Read-only. Every value was entered by staff
 * for that stage; nothing here is filled from the monitor, from an order, or from a stage that has not opened.
 * Each row is a small two-column list, so it stays readable on a phone without a wide table.
 */
export default function VitalsFlowsheet({ rows, live }: { rows: FlowsheetRow[]; live?: ReactNode }) {
  return (
    <aside aria-label="Vitals flowsheet" className="space-y-3 rounded-lg border border-slate-300 bg-white p-3" data-testid="vitals-flowsheet">
      <h4 className="text-sm font-semibold text-slate-900">Vitals flowsheet <span className="font-normal text-slate-500">(read-only)</span></h4>
      <ol className="space-y-2">
        {rows.map((r) => (
          <li key={r.stageId} data-testid={`flowsheet-${r.stageId}`} className={`rounded-md border px-2.5 py-2 text-sm ${r.isCurrent ? 'border-blue-300 bg-blue-50' : 'border-slate-200 bg-slate-50'}`}>
            <p className="text-xs font-semibold text-slate-700">
              Stage {r.stageId} · opening observation{r.isCurrent ? ' · this stage' : ''}
              {r.vitals && <span className="ml-1 font-normal text-slate-500">{r.vitals.minutesBeforeStart === 0 ? 'as the stage opened' : `${r.vitals.minutesBeforeStart} min before the stage`}</span>}
            </p>
            {!r.vitals ? <p className="mt-1 text-slate-500">No observation charted.</p> : (
              <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 sm:grid-cols-[auto_1fr_auto_1fr]">
                <dt className="text-slate-600">BP</dt><dd className="tabular-nums" data-testid="v-bp">{r.vitals.sbp == null && r.vitals.dbp == null ? none : <>{r.vitals.sbp ?? '?'}/{r.vitals.dbp ?? '?'} mmHg</>}</dd>
                <dt className="text-slate-600">HR</dt><dd className="tabular-nums" data-testid="v-hr">{val(r.vitals.hr, ' bpm')}</dd>
                <dt className="text-slate-600">RR</dt><dd className="tabular-nums" data-testid="v-rr">{val(r.vitals.rr, ' /min')}</dd>
                <dt className="text-slate-600">Temp</dt><dd className="tabular-nums" data-testid="v-temp">{val(r.vitals.tempC, ' °C')}</dd>
                <dt className="text-slate-600">SpO₂</dt><dd className="tabular-nums" data-testid="v-spo2">{val(r.vitals.spo2, '%')}</dd>
                <dt className="text-slate-600">Support</dt><dd data-testid="v-support">{supportLabel(r.vitals.support)}</dd>
              </dl>
            )}
          </li>
        ))}
      </ol>
      {live}
    </aside>
  );
}

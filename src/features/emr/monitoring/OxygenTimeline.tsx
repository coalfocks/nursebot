import { useState } from 'react';
import { formatElapsed } from './clock';
import { DEVICE_LABELS, FIO2_LIMITS, FLOW_LIMITS, supportLabel } from './oximetry';
import type { OxygenTimelineEntry, SupportDevice } from './types';

export interface OxygenTimelineProps {
  entries: OxygenTimelineEntry[];
  /** Preview only: lets a tester place a synthetic order to see that it changes nothing else. Never set in a learner build. */
  onPlaceTestOrder?: (order: { device: SupportDevice; flowLpm: number | null; fio2Pct: number | null }) => void;
}

const optionalNumber = (v: string) => (v.trim() === '' ? null : Number(v));

/**
 * Vitals timeline for oxygen. "Ordered" rows are requests. "Applied" rows are what was documented as actually in place.
 * Only applied rows move the support strip or relate to the saturation trace; an order alone does neither.
 */
export function OxygenTimeline({ entries, onPlaceTestOrder }: OxygenTimelineProps) {
  const [device, setDevice] = useState<SupportDevice>('nasal_cannula');
  const [flow, setFlow] = useState('');
  const [fio2, setFio2] = useState('');
  const flowVal = optionalNumber(flow);
  const fio2Val = optionalNumber(fio2);
  const flowBad = flowVal != null && !(flowVal >= FLOW_LIMITS[0] && flowVal <= FLOW_LIMITS[1]);
  const fio2Bad = fio2Val != null && !(fio2Val >= FIO2_LIMITS[0] && fio2Val <= FIO2_LIMITS[1]);

  return (
    <section className="rounded-md border border-slate-200 p-3" aria-label="Oxygen timeline" data-testid="oxygen-timeline">
      <h3 className="text-sm font-semibold text-slate-800">Oxygen and oximetry timeline</h3>
      <p className="mt-1 text-xs text-slate-600">
        <strong>Ordered</strong> is a request. <strong>Applied</strong> is what was documented as actually in place. An order does not change the support shown on the tracing, and it says nothing about the saturation.
      </p>
      <ol className="mt-3 space-y-1.5 text-sm" aria-label="Ordered and applied oxygen support">
        {entries.map((e) => (
          <li key={e.id} data-testid={`timeline-${e.kind}`} className={`flex flex-wrap items-center gap-2 rounded border px-2 py-1.5 ${e.kind === 'ordered' ? 'border-dashed border-blue-300 bg-white' : 'border-green-200 bg-green-50'}`}>
            <strong className="w-14 tabular-nums">{formatElapsed(e.atSec)}</strong>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${e.kind === 'ordered' ? 'border border-blue-400 text-blue-800' : 'bg-green-600 text-white'}`}>{e.kind === 'ordered' ? 'Ordered' : 'Applied'}</span>
            <span>{e.isStart ? 'At start: ' : ''}{supportLabel(e.support)}</span>
          </li>
        ))}
      </ol>
      {onPlaceTestOrder && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2 rounded border border-dashed border-slate-300 p-2 text-xs"
          aria-label="Place a test oxygen order (preview tool)"
          onSubmit={(ev) => { ev.preventDefault(); if (flowBad || fio2Bad) return; onPlaceTestOrder({ device, flowLpm: flowVal, fio2Pct: fio2Val }); setFlow(''); setFio2(''); }}
        >
          <strong className="w-full text-slate-700">Preview tool (not part of the learner tab): place a synthetic oxygen order</strong>
          <label className="block font-medium text-slate-600">Device
            <select value={device} onChange={(e) => setDevice(e.target.value as SupportDevice)} className="mt-1 block rounded border border-slate-300 px-2 py-1 text-sm">
              {(Object.keys(DEVICE_LABELS) as SupportDevice[]).map((d) => <option key={d} value={d}>{DEVICE_LABELS[d]}</option>)}
            </select>
          </label>
          <label className="block font-medium text-slate-600">Flow (L/min, optional)
            <input type="number" step="0.5" value={flow} onChange={(e) => setFlow(e.target.value)} className="mt-1 block w-24 rounded border border-slate-300 px-2 py-1 text-sm" />
          </label>
          <label className="block font-medium text-slate-600">FiO₂ (%, optional)
            <input type="number" value={fio2} onChange={(e) => setFio2(e.target.value)} className="mt-1 block w-24 rounded border border-slate-300 px-2 py-1 text-sm" />
          </label>
          <button type="submit" disabled={flowBad || fio2Bad} className="rounded border border-blue-600 px-3 py-1.5 text-sm font-medium text-blue-700 disabled:opacity-50">Place order</button>
          {(flowBad || fio2Bad) && <span role="alert" className="text-red-700">{flowBad ? `Flow must be ${FLOW_LIMITS[0]} to ${FLOW_LIMITS[1]} L/min.` : `FiO₂ must be ${FIO2_LIMITS[0]} to ${FIO2_LIMITS[1]}%.`}</span>}
        </form>
      )}
    </section>
  );
}

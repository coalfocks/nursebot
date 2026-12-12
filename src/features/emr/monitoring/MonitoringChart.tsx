import { useMemo } from 'react';
import type { LearnerMark, LearnerWindow } from './types';
import { formatElapsed } from './clock';

export const VIEW_WINDOW_SEC = 600;
const W = 1000, GUTTER = 56, RIGHT = 12, PLOT_W = W - GUTTER - RIGHT;
const PANELS = {
  fhr: { h: 240, min: 60, max: 210, step: 30, unit: 'bpm', label: 'Fetal heart rate', color: '#0f172a' },
  toco: { h: 120, min: 0, max: 100, step: 25, unit: 'relative activity', label: 'Contractions (external TOCO)', color: '#7c3aed' },
  maternal: { h: 90, min: 40, max: 160, step: 40, unit: 'bpm', label: 'Maternal pulse', color: '#be123c' },
} as const;
type PanelKey = keyof typeof PANELS;
const GAP = 14, AXIS_H = 30;

export interface ChartProps {
  window: LearnerWindow | null;
  viewStartSec: number;
  viewEndSec: number;
  fetal: boolean;
  marks: LearnerMark[];
  hoverSec: number | null;
  onHover: (sec: number | null) => void;
  reviewing: boolean;
  /** Set when the trace has ended: draws an end marker if it is inside the view. */
  endedAtSec?: number | null;
}

export const xFor = (sec: number, start: number, end: number) => GUTTER + ((sec - start) / (end - start)) * PLOT_W;
export const secFor = (xPx: number, start: number, end: number) => start + ((xPx - GUTTER) / PLOT_W) * (end - start);

function pathFor(values: (number | null)[], fromSec: number, start: number, end: number, y0: number, min: number, max: number, h: number): string {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    const x = xFor(fromSec + i, start, end);
    const y = y0 + h - ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * h;
    d += `${pen ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`;
    pen = true;
  });
  return d;
}

export function MonitoringChart({ window: win, viewStartSec, viewEndSec, fetal, marks, hoverSec, onHover, reviewing, endedAtSec = null }: ChartProps) {
  const panels = (fetal ? ['fhr', 'toco', 'maternal'] : ['maternal']) as PanelKey[];
  const layout = useMemo(() => {
    let y = 4;
    return panels.map((key) => { const top = y; y += PANELS[key].h + GAP; return { key, top }; });
  }, [fetal]); // eslint-disable-line react-hooks/exhaustive-deps
  const totalH = (layout.length ? layout[layout.length - 1].top + PANELS[layout[layout.length - 1].key].h : 0) + AXIS_H;
  const axisTop = totalH - AXIS_H;
  const firstMinute = Math.ceil(Math.max(0, viewStartSec) / 60) * 60;
  const ticks: number[] = [];
  for (let s = firstMinute; s <= viewEndSec; s += 60) ticks.push(s);
  const bottom = layout.length ? layout[layout.length - 1].top + PANELS[layout[layout.length - 1].key].h : 0;
  const zeroX = xFor(0, viewStartSec, viewEndSec);

  return (
    <svg
      viewBox={`0 0 ${W} ${totalH}`}
      className="block w-full select-none rounded-md border border-slate-300 bg-white"
      role="img"
      aria-label={`Monitoring tracing from ${formatElapsed(Math.max(0, viewStartSec))} to ${formatElapsed(viewEndSec)}${reviewing ? ', reviewing history' : endedAtSec != null ? ', trace ended' : ', live'}`}
      data-testid="monitoring-chart"
      onMouseMove={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        const xPx = ((e.clientX - rect.left) / rect.width) * W;
        const sec = secFor(xPx, viewStartSec, viewEndSec);
        onHover(xPx >= GUTTER && xPx <= W - RIGHT && sec >= 0 && sec <= viewEndSec ? Math.floor(sec) : null);
      }}
      onMouseLeave={() => onHover(null)}
    >
      {layout.map(({ key, top }) => {
        const p = PANELS[key];
        const values = win ? (win[key] as (number | null)[]) : [];
        const grid: number[] = [];
        for (let v = p.min; v <= p.max; v += p.step) grid.push(v);
        const yFor = (v: number) => top + p.h - ((v - p.min) / (p.max - p.min)) * p.h;
        return (
          <g key={key} data-testid={`panel-${key}`}>
            <rect x={GUTTER} y={top} width={PLOT_W} height={p.h} fill="#f8fafc" stroke="#cbd5e1" />
            {key === 'fhr' && <rect x={GUTTER} y={yFor(160)} width={PLOT_W} height={yFor(110) - yFor(160)} fill="#dcfce7" opacity={0.6} />}
            {zeroX > GUTTER && <rect x={GUTTER} y={top} width={Math.min(PLOT_W, zeroX - GUTTER)} height={p.h} fill="#e2e8f0" opacity={0.7} />}
            {grid.map((v) => (
              <g key={v}>
                <line x1={GUTTER} x2={W - RIGHT} y1={yFor(v)} y2={yFor(v)} stroke="#e2e8f0" />
                <text x={GUTTER - 6} y={yFor(v) + 3} fontSize={10} textAnchor="end" fill="#475569">{v}</text>
              </g>
            ))}
            {ticks.map((s) => <line key={s} x1={xFor(s, viewStartSec, viewEndSec)} x2={xFor(s, viewStartSec, viewEndSec)} y1={top} y2={top + p.h} stroke="#e2e8f0" />)}
            <text x={GUTTER + 6} y={top + 13} fontSize={11} fontWeight={600} fill="#334155">{p.label} ({p.unit})</text>
            <path d={pathFor(values, win?.fromSec ?? 0, viewStartSec, viewEndSec, top, p.min, p.max, p.h)} fill="none" stroke={p.color} strokeWidth={1.6} strokeLinejoin="round" data-testid={`trace-${key}`} />
          </g>
        );
      })}
      {marks.filter((m) => m.atSec >= viewStartSec && m.atSec <= viewEndSec).map((m) => {
        const x = xFor(m.atSec, viewStartSec, viewEndSec);
        return (
          <g key={m.id} data-testid="chart-mark">
            <line x1={x} x2={x} y1={4} y2={bottom} stroke="#d97706" strokeWidth={1.5} strokeDasharray="4 3" />
            <text x={x + 3} y={bottom - 4} fontSize={10} fill="#b45309">{m.label}</text>
          </g>
        );
      })}
      {endedAtSec != null && endedAtSec >= viewStartSec && endedAtSec <= viewEndSec && (
        <g data-testid="trace-end-marker">
          <line x1={xFor(endedAtSec, viewStartSec, viewEndSec)} x2={xFor(endedAtSec, viewStartSec, viewEndSec)} y1={4} y2={bottom} stroke="#475569" strokeWidth={2} />
          <text x={xFor(endedAtSec, viewStartSec, viewEndSec) - 6} y={16} fontSize={11} fontWeight={600} textAnchor="end" fill="#334155">Trace ended</text>
        </g>
      )}
      {hoverSec != null && <line x1={xFor(hoverSec, viewStartSec, viewEndSec)} x2={xFor(hoverSec, viewStartSec, viewEndSec)} y1={4} y2={bottom} stroke="#0ea5e9" strokeWidth={1} />}
      <g data-testid="time-axis">
        {ticks.map((s, i) => (
          <g key={s}>
            <line x1={xFor(s, viewStartSec, viewEndSec)} x2={xFor(s, viewStartSec, viewEndSec)} y1={axisTop} y2={axisTop + 6} stroke="#64748b" />
            {(i % 2 === 0 || ticks.length < 6) && <text x={xFor(s, viewStartSec, viewEndSec)} y={axisTop + 19} fontSize={10} textAnchor="middle" fill="#475569">{formatElapsed(s)}</text>}
          </g>
        ))}
      </g>
    </svg>
  );
}

import { useId, useMemo } from 'react';
import type { LearnerMark, StageSamples, SupportState } from './types';
import { formatElapsed } from './clock';
import { supportLabel, supportShortLabel } from './oximetry';

export const VIEW_WINDOW_SEC = 600;
const W = 1000, GUTTER = 56, RIGHT = 12, PLOT_W = W - GUTTER - RIGHT;
const PANELS = {
  fhr: { h: 240, min: 60, max: 210, step: 30, unit: 'bpm', label: 'Fetal heart rate', color: '#0f172a' },
  toco: { h: 120, min: 0, max: 100, step: 25, unit: 'relative activity', label: 'Contractions (external TOCO)', color: '#7c3aed' },
  maternal: { h: 90, min: 40, max: 160, step: 40, unit: 'bpm', label: 'Maternal pulse', color: '#be123c' },
  spo2: { h: 110, min: 70, max: 100, step: 10, unit: '%', label: 'SpO₂ (pulse oximetry)', color: '#0369a1' },
} as const;
type PanelKey = keyof typeof PANELS;
const GAP = 14, AXIS_H = 30, SUPPORT_H = 28;

export interface ChartProps {
  window: StageSamples | null;
  viewStartSec: number;
  viewEndSec: number;
  fetal: boolean;
  /** Show the SpO₂ strip and the applied-support strip under it. Works with or without the fetal channels. */
  oximetry?: boolean;
  marks: LearnerMark[];
  hoverSec: number | null;
  onHover: (sec: number | null) => void;
  reviewing: boolean;
  /** Set when the trace has ended: draws an end marker if it is inside the view. */
  endedAtSec?: number | null;
  /** Second the fetal strip began. Before it, the fetal panels are hatched "Not connected" and carry no data. */
  fetalConnectedAtSec?: number | null;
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

function supportStyle(s: SupportState): { fill: string; stroke: string; dash?: string } {
  if (s.kind === 'room_air') return { fill: '#f1f5f9', stroke: '#94a3b8' };
  if (s.kind === 'unknown') return { fill: '#fffbeb', stroke: '#b45309', dash: '4 3' };
  return { fill: '#dbeafe', stroke: '#2563eb' };
}

export function MonitoringChart({ window: win, viewStartSec, viewEndSec, fetal, oximetry = false, marks, hoverSec, onHover, reviewing, endedAtSec = null, fetalConnectedAtSec = null }: ChartProps) {
  const hatchId = useId().replace(/:/g, '');
  const panels = [...(fetal ? ['fhr', 'toco', 'maternal'] : ['maternal']), ...(oximetry ? ['spo2'] : [])] as PanelKey[];
  const layout = useMemo(() => {
    let y = 4;
    return panels.map((key) => { const top = y; y += PANELS[key].h + GAP; return { key, top }; });
  }, [fetal, oximetry]); // eslint-disable-line react-hooks/exhaustive-deps
  const panelsBottom = layout.length ? layout[layout.length - 1].top + PANELS[layout[layout.length - 1].key].h : 0;
  const supportTop = panelsBottom + 6;
  const bottom = oximetry ? supportTop + SUPPORT_H : panelsBottom;
  const totalH = bottom + AXIS_H;
  const axisTop = totalH - AXIS_H;
  const firstMinute = Math.ceil(Math.max(0, viewStartSec) / 60) * 60;
  const ticks: number[] = [];
  for (let s = firstMinute; s <= viewEndSec; s += 60) ticks.push(s);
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
            {(key === 'fhr' || key === 'toco') && fetalConnectedAtSec != null && fetalConnectedAtSec > Math.max(0, viewStartSec) && (() => {
              const x1 = xFor(Math.max(0, viewStartSec), viewStartSec, viewEndSec);
              const x2 = xFor(Math.min(fetalConnectedAtSec, viewEndSec), viewStartSec, viewEndSec);
              return (
                <g data-testid={`not-connected-${key}`}>
                  <defs><pattern id={`nc-${hatchId}`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#cbd5e1" strokeWidth="2" /></pattern></defs>
                  <rect x={x1} y={top} width={Math.max(0, x2 - x1)} height={p.h} fill={`url(#nc-${hatchId})`} opacity={0.9} />
                  {x2 - x1 > 90 && <text x={x1 + 6} y={top + p.h / 2} fontSize={11} fill="#475569" fontWeight={600}>Not connected</text>}
                </g>
              );
            })()}
            {key === 'fhr' && fetalConnectedAtSec != null && fetalConnectedAtSec > 0 && fetalConnectedAtSec >= viewStartSec && fetalConnectedAtSec <= viewEndSec && (
              <g data-testid="fetal-connected-marker">
                <line x1={xFor(fetalConnectedAtSec, viewStartSec, viewEndSec)} x2={xFor(fetalConnectedAtSec, viewStartSec, viewEndSec)} y1={top} y2={top + p.h} stroke="#0f766e" strokeWidth={1.5} strokeDasharray="5 3" />
                <text x={xFor(fetalConnectedAtSec, viewStartSec, viewEndSec) + (xFor(fetalConnectedAtSec, viewStartSec, viewEndSec) > W - 230 ? -4 : 4)} textAnchor={xFor(fetalConnectedAtSec, viewStartSec, viewEndSec) > W - 230 ? 'end' : 'start'} y={top + p.h - 6} fontSize={10} fill="#0f766e" fontWeight={600}>Fetal monitor connected {formatElapsed(fetalConnectedAtSec)}</text>
              </g>
            )}
            <path d={pathFor(values, win?.fromSec ?? 0, viewStartSec, viewEndSec, top, p.min, p.max, p.h)} fill="none" stroke={p.color} strokeWidth={1.6} strokeLinejoin="round" data-testid={`trace-${key}`} />
          </g>
        );
      })}
      {oximetry && (
        <g data-testid="support-strip">
          <text x={GUTTER - 6} y={supportTop + 11} fontSize={9} textAnchor="end" fill="#475569">Applied</text>
          <text x={GUTTER - 6} y={supportTop + 22} fontSize={9} textAnchor="end" fill="#475569">support</text>
          <rect x={GUTTER} y={supportTop} width={PLOT_W} height={SUPPORT_H} fill="#f8fafc" stroke="#cbd5e1" />
          {(win?.supportSegments ?? []).map((seg, i) => {
            const s0 = Math.max(seg.startSec, viewStartSec, 0);
            const s1 = Math.min(seg.endSec, viewEndSec);
            if (s1 <= s0) return null;
            const x1 = xFor(s0, viewStartSec, viewEndSec);
            const w = xFor(s1, viewStartSec, viewEndSec) - x1;
            const style = supportStyle(seg.support);
            return (
              <svg key={`${seg.startSec}-${i}`} x={x1} y={supportTop} width={w} height={SUPPORT_H} overflow="hidden" data-testid="support-segment" data-support={supportLabel(seg.support)}>
                <title>{supportLabel(seg.support)}</title>
                <rect x={0} y={0} width={w} height={SUPPORT_H} fill={style.fill} stroke={style.stroke} strokeDasharray={style.dash} />
                <text x={5} y={17} fontSize={10.5} fontWeight={600} fill="#1e293b">{supportShortLabel(seg.support)}</text>
              </svg>
            );
          })}
        </g>
      )}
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

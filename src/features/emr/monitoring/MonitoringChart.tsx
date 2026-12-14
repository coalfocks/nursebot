import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LearnerMark, StageSamples, SupportState } from './types';
import { formatElapsed } from './clock';
import { supportLabel, supportShortLabel } from './oximetry';

export const VIEW_WINDOW_SEC = 600;

/** Vertical grid: a thin line every 10 s and a darker one on every whole minute, at the same x in every channel. */
export const GRID_STEP_SEC = 10;
export const MAJOR_GRID_SEC = 60;
/** FHR scale: a tick and grid line every 10 bpm (darker every 30 bpm, as on fetal monitor paper). */
export const FHR_TICK_BPM = 10;
/**
 * The whole plot stack (minute labels + every channel) is sized to fit the viewport, so all channels can be seen together on
 * a laptop screen and at high browser zoom without an inner scrollbar: height = viewport height - 34 px, capped at 490 px
 * (1280x720 -> 490 px, 731x411 CSS px, i.e. 1280x720 at 175% zoom -> 377 px), never below 240 px.
 */
export const PLOT_STACK_MAX_PX = 490;
export const PLOT_STACK_MIN_PX = 240;
export const VIEWPORT_MARGIN_PX = 34;
export const plotStackHeight = (viewportHeightPx: number): number =>
  Math.round(Math.min(PLOT_STACK_MAX_PX, Math.max(PLOT_STACK_MIN_PX, viewportHeightPx - VIEWPORT_MARGIN_PX)));

const DEFAULT_W = 1000, GUTTER = 56, RIGHT = 12;
/** Value ranges and colours are unchanged; `weight` is each channel's share of the plot height when all four are shown. */
const PANELS = {
  fhr: { weight: 0.42, min: 60, max: 210, step: FHR_TICK_BPM, unit: 'bpm', axis: 'FHR bpm', label: 'Fetal heart rate', color: '#0f172a' },
  toco: { weight: 0.21, min: 0, max: 100, step: 25, unit: 'relative activity', axis: 'TOCO', label: 'Contractions (external TOCO)', color: '#7c3aed' },
  maternal: { weight: 0.16, min: 40, max: 160, step: 40, unit: 'bpm', axis: 'MHR bpm', label: 'Maternal pulse', color: '#be123c' },
  spo2: { weight: 0.21, min: 70, max: 100, step: 10, unit: '%', axis: 'SpO₂ %', label: 'SpO₂ (pulse oximetry)', color: '#0369a1' },
} as const;
type PanelKey = keyof typeof PANELS;
/** Minute labels sit in this band above the first channel. */
export const TOP_H = 18;
const GAP = 6, BOTTOM_PAD = 4, SUPPORT_H = 24, SUPPORT_GAP = 6;
const FULL_PANEL_GAPS = 3 * GAP;

export interface ChartProps {
  window: StageSamples | null;
  viewStartSec: number;
  viewEndSec: number;
  fetal: boolean;
  /** Show the SpO₂ channel. Works with or without the fetal channels. */
  oximetry?: boolean;
  /** Author preview only: draws the applied-support band under the channels. The learner monitor shows support as a readout instead. */
  showSupportStrip?: boolean;
  marks: LearnerMark[];
  hoverSec: number | null;
  onHover: (sec: number | null) => void;
  reviewing: boolean;
  /** Set when the trace has ended: draws an end marker if it is inside the view. */
  endedAtSec?: number | null;
  /** Second the fetal strip began. Before it, the fetal panels are hatched "Not connected" and carry no data. */
  fetalConnectedAtSec?: number | null;
  /** Height of the full four-channel stack in CSS px. Default: fitted to the viewport (plotStackHeight). */
  stackHeightPx?: number;
}

/** Seconds that get a vertical grid line in [start, end]: every 10 s from 0:00, major on whole minutes. */
export function gridSeconds(start: number, end: number, stepSec = GRID_STEP_SEC): { sec: number; major: boolean }[] {
  const out: { sec: number; major: boolean }[] = [];
  for (let s = Math.ceil(Math.max(0, start) / stepSec) * stepSec; s <= end; s += stepSec) out.push({ sec: s, major: s % MAJOR_GRID_SEC === 0 });
  return out;
}

/** Whole minutes in [start, end] that get a label above the strip (thinned only when minutes are too close to read). */
export function minuteLabels(start: number, end: number, plotWidthPx: number): number[] {
  const pxPerMin = (plotWidthPx * MAJOR_GRID_SEC) / Math.max(1, end - start);
  const every = [1, 2, 5, 10, 15, 30, 60].find((m) => m * pxPerMin >= 40) ?? 60;
  const out: number[] = [];
  for (let s = Math.ceil(Math.max(0, start) / MAJOR_GRID_SEC) * MAJOR_GRID_SEC; s <= end; s += MAJOR_GRID_SEC) if ((s / MAJOR_GRID_SEC) % every === 0) out.push(s);
  return out;
}

/** Scale ticks for a channel (FHR: 60, 70, … 210). */
export const scaleTicks = (key: PanelKey): number[] => {
  const p = PANELS[key]; const out: number[] = [];
  for (let v = p.min; v <= p.max; v += p.step) out.push(v);
  return out;
};

export interface ChartLayout { width: number; height: number; plotLeft: number; plotWidth: number; panels: { key: PanelKey; top: number; h: number }[]; panelsBottom: number; supportTop: number | null; bottom: number }

/** Pure layout: where every channel goes for a given width and full-stack height. */
export function chartLayout(keys: PanelKey[], width: number, stackHeight: number, supportStrip: boolean): ChartLayout {
  const unit = stackHeight - TOP_H - BOTTOM_PAD - FULL_PANEL_GAPS; // px shared by the four channels in a full stack
  // Each channel's height is fixed by the full four-channel stack (cumulative rounding, so the four add up to exactly
  // stackHeight px) and does not change when another channel appears, e.g. when the fetal monitor is connected mid-attempt.
  const heights = {} as Record<PanelKey, number>;
  let acc = 0;
  (Object.keys(PANELS) as PanelKey[]).forEach((key) => { const from = Math.round(acc * unit); acc += PANELS[key].weight; heights[key] = Math.round(acc * unit) - from; });
  let y = TOP_H;
  const panels = keys.map((key) => { const top = y; y += heights[key] + GAP; return { key, top, h: heights[key] }; });
  const panelsBottom = panels.length ? panels[panels.length - 1].top + panels[panels.length - 1].h : TOP_H;
  const supportTop = supportStrip ? panelsBottom + SUPPORT_GAP : null;
  const bottom = supportTop != null ? supportTop + SUPPORT_H : panelsBottom;
  return { width, height: bottom + BOTTOM_PAD, plotLeft: GUTTER, plotWidth: width - GUTTER - RIGHT, panels, panelsBottom, supportTop, bottom };
}

export const xFor = (sec: number, start: number, end: number, width = DEFAULT_W) => GUTTER + ((sec - start) / (end - start)) * (width - GUTTER - RIGHT);
export const secFor = (xPx: number, start: number, end: number, width = DEFAULT_W) => start + ((xPx - GUTTER) / (width - GUTTER - RIGHT)) * (end - start);

function pathFor(values: (number | null)[], fromSec: number, start: number, end: number, width: number, y0: number, min: number, max: number, h: number): string {
  let d = '';
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) { pen = false; return; }
    const x = xFor(fromSec + i, start, end, width);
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

const viewportHeight = () => (typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768);

/** Width of the element in CSS px (falls back to 1000 where layout is not measured, e.g. tests). */
function useMeasuredWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_W);
  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const read = () => { const w = Math.floor(el.getBoundingClientRect().width); if (w > GUTTER + RIGHT + 50) setWidth(w); };
    read();
    if (typeof ResizeObserver === 'undefined') { window.addEventListener('resize', read); return () => window.removeEventListener('resize', read); }
    const ro = new ResizeObserver(read); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

function useViewportStackHeight(override?: number) {
  const [h, setH] = useState(() => plotStackHeight(viewportHeight()));
  useEffect(() => {
    if (override != null) return;
    const read = () => setH(plotStackHeight(viewportHeight()));
    window.addEventListener('resize', read);
    return () => window.removeEventListener('resize', read);
  }, [override]);
  return override ?? h;
}

export function MonitoringChart({ window: win, viewStartSec, viewEndSec, fetal, oximetry = false, showSupportStrip = false, marks, hoverSec, onHover, reviewing, endedAtSec = null, fetalConnectedAtSec = null, stackHeightPx }: ChartProps) {
  const hatchId = useId().replace(/:/g, '');
  const [wrapRef, W] = useMeasuredWidth();
  const stackH = useViewportStackHeight(stackHeightPx);
  const supportStrip = oximetry && showSupportStrip;
  const layout = useMemo(() => chartLayout([...(fetal ? ['fhr', 'toco', 'maternal'] : ['maternal']), ...(oximetry ? ['spo2'] : [])] as PanelKey[], W, stackH, supportStrip), [fetal, oximetry, W, stackH, supportStrip]);
  const { height: totalH, plotWidth, panelsBottom, supportTop, bottom } = layout;
  const x = (sec: number) => xFor(sec, viewStartSec, viewEndSec, W);
  const grid = gridSeconds(viewStartSec, viewEndSec);
  // Very long author previews: keep only the minute lines when 10 s lines would be closer than 3 px.
  const minorVisible = (plotWidth * GRID_STEP_SEC) / Math.max(1, viewEndSec - viewStartSec) >= 3;
  const minutes = minuteLabels(viewStartSec, viewEndSec, plotWidth);
  const zeroX = x(0);

  return (
    <div ref={wrapRef} className="w-full" data-testid="monitoring-chart-frame">
      <svg
        viewBox={`0 0 ${W} ${totalH}`}
        width="100%"
        height={totalH}
        style={{ height: totalH }}
        className="block w-full select-none rounded-md border border-slate-300 bg-white"
        role="img"
        aria-label={`Monitoring tracing from ${formatElapsed(Math.max(0, viewStartSec))} to ${formatElapsed(viewEndSec)}${reviewing ? ', reviewing history' : endedAtSec != null ? ', trace ended' : ', live'}`}
        data-testid="monitoring-chart"
        data-plot-left={GUTTER}
        data-plot-width={plotWidth}
        data-view-start={viewStartSec}
        data-view-end={viewEndSec}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const xPx = ((e.clientX - rect.left) / rect.width) * W;
          const sec = secFor(xPx, viewStartSec, viewEndSec, W);
          onHover(xPx >= GUTTER && xPx <= W - RIGHT && sec >= 0 && sec <= viewEndSec ? Math.floor(sec) : null);
        }}
        onMouseLeave={() => onHover(null)}
      >
        <g data-testid="minute-labels">
          {minutes.map((s) => {
            const mx = x(s);
            const anchor = mx < GUTTER + 16 ? 'start' : mx > W - RIGHT - 16 ? 'end' : 'middle';
            return <text key={s} x={mx} y={TOP_H - 5} fontSize={10.5} fontWeight={600} textAnchor={anchor} fill="#334155" data-testid="minute-label" data-sec={s}>{formatElapsed(s)}</text>;
          })}
        </g>
        {layout.panels.map(({ key, top, h }) => {
          const p = PANELS[key];
          const values = win ? (win[key] as (number | null)[]) : [];
          const ticks = scaleTicks(key);
          const yFor = (v: number) => top + h - ((v - p.min) / (p.max - p.min)) * h;
          const pxPerStep = (h * p.step) / (p.max - p.min);
          // FHR: every 10 bpm is ticked; numbers on every tick when there is room, otherwise every 30 bpm.
          const labelled = (v: number) => key !== 'fhr' || pxPerStep >= 11 || (v - p.min) % 30 === 0;
          const darkRow = (v: number) => key === 'fhr' && (v - p.min) % 30 === 0;
          return (
            <g key={key} data-testid={`panel-${key}`} data-top={top} data-height={h} data-min={p.min} data-max={p.max}>
              <rect x={GUTTER} y={top} width={plotWidth} height={h} fill="#f8fafc" stroke="#94a3b8" />
              {key === 'fhr' && <rect x={GUTTER} y={yFor(160)} width={plotWidth} height={yFor(110) - yFor(160)} fill="#dcfce7" opacity={0.6} />}
              {zeroX > GUTTER && <rect x={GUTTER} y={top} width={Math.min(plotWidth, zeroX - GUTTER)} height={h} fill="#e2e8f0" opacity={0.7} />}
              <g data-testid={`vgrid-${key}`}>
                {grid.filter((g) => g.major || minorVisible).map((g) => (
                  <line key={g.sec} x1={x(g.sec)} x2={x(g.sec)} y1={top} y2={top + h} stroke={g.major ? '#94a3b8' : '#e2e8f0'} strokeWidth={g.major ? 1 : 0.75} data-testid="vgrid-line" data-sec={g.sec} data-major={g.major ? 'true' : 'false'} />
                ))}
              </g>
              <g data-testid={`scale-${key}`}>
                {ticks.map((v) => (
                  <g key={v} data-testid="scale-tick" data-value={v}>
                    <line x1={GUTTER} x2={W - RIGHT} y1={yFor(v)} y2={yFor(v)} stroke={darkRow(v) ? '#cbd5e1' : '#e2e8f0'} strokeWidth={0.75} />
                    <line x1={GUTTER - 4} x2={GUTTER} y1={yFor(v)} y2={yFor(v)} stroke="#64748b" />
                    {labelled(v) && <text x={GUTTER - 6} y={yFor(v) + 3} fontSize={9.5} textAnchor="end" fill="#475569" data-testid="scale-label">{v}</text>}
                  </g>
                ))}
              </g>
              <text transform={`translate(11 ${top + h / 2}) rotate(-90)`} fontSize={9.5} fontWeight={600} textAnchor="middle" fill="#334155" data-testid={`axis-title-${key}`}>{p.axis}</text>
              <text x={GUTTER + 6} y={top + 12} fontSize={10.5} fontWeight={600} fill="#334155" stroke="#f8fafc" strokeWidth={3} paintOrder="stroke">{p.label} ({p.unit})</text>
              {(key === 'fhr' || key === 'toco') && fetalConnectedAtSec != null && fetalConnectedAtSec > Math.max(0, viewStartSec) && (() => {
                const x1 = x(Math.max(0, viewStartSec));
                const x2 = x(Math.min(fetalConnectedAtSec, viewEndSec));
                return (
                  <g data-testid={`not-connected-${key}`}>
                    <defs><pattern id={`nc-${hatchId}`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="8" stroke="#cbd5e1" strokeWidth="2" /></pattern></defs>
                    <rect x={x1} y={top} width={Math.max(0, x2 - x1)} height={h} fill={`url(#nc-${hatchId})`} opacity={0.9} />
                    {x2 - x1 > 90 && <text x={x1 + 6} y={top + h / 2} fontSize={11} fill="#475569" fontWeight={600}>Not connected</text>}
                  </g>
                );
              })()}
              {key === 'fhr' && fetalConnectedAtSec != null && fetalConnectedAtSec > 0 && fetalConnectedAtSec >= viewStartSec && fetalConnectedAtSec <= viewEndSec && (
                <g data-testid="fetal-connected-marker">
                  <line x1={x(fetalConnectedAtSec)} x2={x(fetalConnectedAtSec)} y1={top} y2={top + h} stroke="#0f766e" strokeWidth={1.5} strokeDasharray="5 3" />
                  <text x={x(fetalConnectedAtSec) + (x(fetalConnectedAtSec) > W - 230 ? -4 : 4)} textAnchor={x(fetalConnectedAtSec) > W - 230 ? 'end' : 'start'} y={top + h - 6} fontSize={10} fill="#0f766e" fontWeight={600}>Fetal monitor connected {formatElapsed(fetalConnectedAtSec)}</text>
                </g>
              )}
              <path d={pathFor(values, win?.fromSec ?? 0, viewStartSec, viewEndSec, W, top, p.min, p.max, h)} fill="none" stroke={p.color} strokeWidth={1.6} strokeLinejoin="round" data-testid={`trace-${key}`} />
            </g>
          );
        })}
        {supportTop != null && (
          <g data-testid="support-strip">
            <text x={GUTTER - 6} y={supportTop + 10} fontSize={9} textAnchor="end" fill="#475569">Applied</text>
            <text x={GUTTER - 6} y={supportTop + 20} fontSize={9} textAnchor="end" fill="#475569">support</text>
            <rect x={GUTTER} y={supportTop} width={plotWidth} height={SUPPORT_H} fill="#f8fafc" stroke="#cbd5e1" />
            {(win?.supportSegments ?? []).map((seg, i) => {
              const s0 = Math.max(seg.startSec, viewStartSec, 0);
              const s1 = Math.min(seg.endSec, viewEndSec);
              if (s1 <= s0) return null;
              const x1 = x(s0);
              const w = x(s1) - x1;
              const style = supportStyle(seg.support);
              return (
                <svg key={`${seg.startSec}-${i}`} x={x1} y={supportTop} width={w} height={SUPPORT_H} overflow="hidden" data-testid="support-segment" data-support={supportLabel(seg.support)}>
                  <title>{supportLabel(seg.support)}</title>
                  <rect x={0} y={0} width={w} height={SUPPORT_H} fill={style.fill} stroke={style.stroke} strokeDasharray={style.dash} />
                  <text x={5} y={16} fontSize={10.5} fontWeight={600} fill="#1e293b">{supportShortLabel(seg.support)}</text>
                </svg>
              );
            })}
          </g>
        )}
        {marks.filter((m) => m.atSec >= viewStartSec && m.atSec <= viewEndSec).map((m) => (
          <g key={m.id} data-testid="chart-mark">
            <line x1={x(m.atSec)} x2={x(m.atSec)} y1={TOP_H} y2={bottom} stroke="#d97706" strokeWidth={1.5} strokeDasharray="4 3" />
            <text x={x(m.atSec) + 3} y={bottom - 4} fontSize={10} fill="#b45309" stroke="#ffffff" strokeWidth={3} paintOrder="stroke">{m.label}</text>
          </g>
        ))}
        {endedAtSec != null && endedAtSec >= viewStartSec && endedAtSec <= viewEndSec && (
          <g data-testid="trace-end-marker">
            <line x1={x(endedAtSec)} x2={x(endedAtSec)} y1={TOP_H} y2={bottom} stroke="#475569" strokeWidth={2} />
            <text x={x(endedAtSec) - 6} y={TOP_H + 26} fontSize={11} fontWeight={600} textAnchor="end" fill="#334155" stroke="#f8fafc" strokeWidth={3} paintOrder="stroke">Trace ended</text>
          </g>
        )}
        {hoverSec != null && <line x1={x(hoverSec)} x2={x(hoverSec)} y1={TOP_H} y2={panelsBottom} stroke="#0ea5e9" strokeWidth={1} />}
      </svg>
    </div>
  );
}

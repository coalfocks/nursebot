// Pure layout for the monitoring chart (no React). Presentation only: value ranges and the sample-to-time mapping are unchanged.

export const GUTTER = 56, RIGHT = 12;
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

/** Value ranges and colours are unchanged; `weight` is each channel's share of the plot height when all four are shown. */
export const PANELS = {
  fhr: { weight: 0.42, min: 60, max: 210, step: FHR_TICK_BPM, unit: 'bpm', axis: 'FHR bpm', label: 'Fetal heart rate', color: '#0f172a' },
  toco: { weight: 0.21, min: 0, max: 100, step: 25, unit: 'relative activity', axis: 'TOCO', label: 'Contractions (external TOCO)', color: '#7c3aed' },
  maternal: { weight: 0.16, min: 40, max: 160, step: 40, unit: 'bpm', axis: 'MHR bpm', label: 'Maternal pulse', color: '#be123c' },
  spo2: { weight: 0.21, min: 70, max: 100, step: 10, unit: '%', axis: 'SpO₂ %', label: 'SpO₂ (pulse oximetry)', color: '#0369a1' },
} as const;
export type PanelKey = keyof typeof PANELS;
/** Minute labels sit in this band above the first channel. */
export const TOP_H = 18;
export const SUPPORT_H = 24;
const GAP = 6, BOTTOM_PAD = 4, SUPPORT_GAP = 6;
const FULL_PANEL_GAPS = 3 * GAP;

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


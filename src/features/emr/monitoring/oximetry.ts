import type {
  AuthorConfig, OxygenTimelineEntry, OximetryConfig, SupportDevice, SupportSegment, SupportState,
} from './types';

export const DEVICE_LABELS: Record<SupportDevice, string> = {
  nasal_cannula: 'Nasal cannula',
  simple_mask: 'Simple face mask',
  non_rebreather: 'Non-rebreather mask',
  venturi_mask: 'Venturi mask',
  high_flow: 'High-flow nasal cannula',
  other: 'Other device',
};

export const FLOW_LIMITS: [number, number] = [0.5, 60];
export const FIO2_LIMITS: [number, number] = [21, 100];

/**
 * Plain-language label for a support state. Flow and FiO2 appear only when documented; a device with no
 * documented flow says so, and FiO2 is never derived from the device or the flow.
 */
export function supportLabel(s: SupportState): string {
  if (s.kind === 'room_air') return 'Room air';
  if (s.kind === 'unknown') return 'Support not documented';
  const parts = [DEVICE_LABELS[s.device] ?? 'Device', s.flowLpm != null ? `${s.flowLpm} L/min` : 'flow not documented'];
  if (s.fio2Pct != null) parts.push(`FiO₂ ${s.fio2Pct}%`);
  return parts.join(' · ');
}

/** Short form for the strip on the chart. */
export function supportShortLabel(s: SupportState): string {
  if (s.kind !== 'device') return supportLabel(s);
  const parts = [DEVICE_LABELS[s.device] ?? 'Device'];
  if (s.flowLpm != null) parts.push(`${s.flowLpm} L/min`);
  if (s.fio2Pct != null) parts.push(`FiO₂ ${s.fio2Pct}%`);
  return parts.join(' ');
}

/** The oximetry settings learners get: null when the section is absent or switched off (its saved values stay untouched). */
export const activeOximetry = (config: Pick<AuthorConfig, 'oximetry'>): OximetryConfig | null => (config.oximetry && config.oximetry.enabled !== false ? config.oximetry : null);

export const defaultOximetry = (): OximetryConfig => ({
  enabled: true,
  startSpo2: 98,
  startSupport: { kind: 'room_air' },
  points: [],
  supportChanges: [],
  orders: [],
});

const byTime = <T extends { atSec: number }>(rows: T[]): T[] => [...rows].sort((a, b) => a.atSec - b.atSec);

/** Support actually applied at time t. Orders are never consulted here. */
export function supportAt(o: OximetryConfig, t: number): SupportState {
  let current = o.startSupport;
  for (const c of byTime(o.supportChanges)) { if (c.atSec <= t) current = c.support; else break; }
  return current;
}

/** Applied support over [fromSec, toSec], one segment per stretch with the same state. */
export function supportSegments(o: OximetryConfig, fromSec: number, toSec: number): SupportSegment[] {
  if (toSec < fromSec) return [];
  const starts: { startSec: number; support: SupportState }[] = [{ startSec: 0, support: o.startSupport }];
  for (const c of byTime(o.supportChanges)) {
    if (c.atSec <= 0) starts[0] = { startSec: 0, support: c.support };
    else starts.push({ startSec: c.atSec, support: c.support });
  }
  const out: SupportSegment[] = [];
  starts.forEach((s, i) => {
    const next = i + 1 < starts.length ? starts[i + 1].startSec : Number.POSITIVE_INFINITY;
    if (s.startSec > toSec || next <= fromSec) return;
    out.push({ startSec: Math.max(s.startSec, fromSec), endSec: Math.min(next, toSec), support: s.support });
  });
  return out;
}

/** The vitals timeline up to nowSec: the starting state, every applied change and every order, each labeled for what it is. */
export function buildOxygenTimeline(o: OximetryConfig, nowSec: number): OxygenTimelineEntry[] {
  const rows: OxygenTimelineEntry[] = [{ id: 'start', atSec: 0, kind: 'applied', support: o.startSupport, isStart: true }];
  for (const c of o.supportChanges) if (c.atSec <= nowSec && c.atSec > 0) rows.push({ id: c.id, atSec: c.atSec, kind: 'applied', support: c.support });
  for (const r of o.orders) if (r.atSec <= nowSec) rows.push({ id: r.id, atSec: r.atSec, kind: 'ordered', support: r.support });
  // Same-second ties: the order is listed before what was applied, never the other way round.
  return rows.sort((a, b) => a.atSec - b.atSec || (a.kind === b.kind ? 0 : a.kind === 'ordered' ? -1 : 1));
}

const inRange = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;

export function supportProblems(s: SupportState | undefined, label: string, allowUnknown: boolean): string[] {
  if (!s) return [`${label}: choose a support state.`];
  if (s.kind === 'room_air') return [];
  if (s.kind === 'unknown') return allowUnknown ? [] : [`${label}: an order cannot be "unknown".`];
  if (s.kind !== 'device' || !(s.device in DEVICE_LABELS)) return [`${label}: choose a device.`];
  const out: string[] = [];
  if (s.flowLpm != null && !inRange(s.flowLpm, ...FLOW_LIMITS)) out.push(`${label}: flow must be ${FLOW_LIMITS[0]} to ${FLOW_LIMITS[1]} L/min, or left blank if not documented.`);
  if (s.fio2Pct != null && !inRange(s.fio2Pct, ...FIO2_LIMITS)) out.push(`${label}: FiO₂ must be ${FIO2_LIMITS[0]} to ${FIO2_LIMITS[1]}%, or left blank if not documented.`);
  return out;
}

/** Problems with the oximetry section; empty means it can be saved. */
export function validateOximetry(config: AuthorConfig): string[] {
  const o = activeOximetry(config); // a switched-off section is not validated; it is checked again when it is turned back on
  if (!o) return [];
  const errors: string[] = [];
  const dur = config.stageDurationSec;
  if (!inRange(o.startSpo2, 50, 100)) errors.push('Starting SpO₂ must be 50 to 100%.');
  errors.push(...supportProblems(o.startSupport, 'Starting support', true));
  const seen = (rows: { atSec: number }[], label: string) => {
    const times = new Set<number>();
    rows.forEach((r) => { if (times.has(r.atSec)) errors.push(`${label}: two entries at ${r.atSec} seconds. Use different times.`); times.add(r.atSec); });
  };
  o.points.forEach((p, i) => {
    const label = `SpO₂ sample ${i + 1}`;
    if (!inRange(p.atSec, 0, dur)) errors.push(`${label}: time must be inside the stage.`);
    if (!inRange(p.spo2, 50, 100)) errors.push(`${label}: SpO₂ must be 50 to 100%.`);
  });
  seen(o.points, 'SpO₂ samples');
  o.supportChanges.forEach((c, i) => {
    const label = `Support change ${i + 1}`;
    if (!inRange(c.atSec, 0, dur)) errors.push(`${label}: time must be inside the stage.`);
    errors.push(...supportProblems(c.support, label, true));
  });
  seen(o.supportChanges, 'Support changes');
  o.orders.forEach((r, i) => {
    const label = `Order ${i + 1}`;
    if (!inRange(r.atSec, 0, dur)) errors.push(`${label}: time must be inside the stage.`);
    errors.push(...supportProblems(r.support, label, false));
  });
  return errors;
}

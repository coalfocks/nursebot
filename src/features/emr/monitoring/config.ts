import { telemetryErrors } from './telemetry';
import type { AuthorConfig, MonitoringEvent, MonitoringEventKind, SignalGap } from './types';
import { listContractions, resolveEventStart } from './engine';
import { validateOximetry } from './oximetry';

export const EVENT_KIND_LABELS: Record<MonitoringEventKind, string> = {
  acceleration: 'Acceleration',
  early_decel: 'Early deceleration',
  late_decel: 'Late deceleration',
  variable_decel: 'Variable deceleration',
  prolonged_decel: 'Prolonged deceleration',
};

/** Allowed duration (s) and amplitude (bpm) per event kind. */
export const EVENT_LIMITS: Record<MonitoringEventKind, { duration: [number, number]; amplitude: [number, number] }> = {
  acceleration: { duration: [15, 300], amplitude: [10, 60] },
  early_decel: { duration: [60, 240], amplitude: [10, 60] },
  late_decel: { duration: [60, 240], amplitude: [10, 80] },
  variable_decel: { duration: [30, 180], amplitude: [20, 100] },
  prolonged_decel: { duration: [120, 600], amplitude: [30, 100] },
};

export const defaultConfig = (overrides: Partial<AuthorConfig> = {}): AuthorConfig => ({
  version: 1,
  enabled: true,
  fetalChannelsEnabled: true,
  seed: 1,
  stageDurationSec: 1800,
  fhr: { baselineBpm: 140, variability: 'moderate' },
  maternal: { baselineBpm: 84, variabilityBpm: 6 },
  contractions: { firstStartSec: 90, intervalSec: 240, durationSec: 90, peakActivity: 60, restingActivity: 10, count: null },
  oximetry: null,
  events: [],
  gaps: [],
  ...overrides,
});

const inRange = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const VARIABILITIES = ['absent', 'minimal', 'moderate', 'marked'];
const GAP_CHANNELS = ['fhr', 'toco', 'maternal', 'spo2', 'all'];

/** Returns a list of problems; empty means the config can be saved. */
export function validateConfig(config: AuthorConfig): string[] {
  const errors: string[] = telemetryErrors(config);
  if (config.version !== 1) errors.push('Unsupported config version.');
  if (!inRange(config.stageDurationSec, 60, 14400)) errors.push('Stage length must be 60 to 14,400 seconds.');
  if (!Number.isInteger(config.seed) || config.seed < 0 || config.seed > 0x7fffffff) errors.push('Seed must be a whole number from 0 to 2,147,483,647.');
  if (!inRange(config.maternal?.baselineBpm, 40, 180)) errors.push('Maternal pulse baseline must be 40 to 180 bpm.');
  if (!inRange(config.maternal?.variabilityBpm, 0, 30)) errors.push('Maternal pulse variability must be 0 to 30 bpm.');
  config.gaps.forEach((g: SignalGap, i: number) => {
    const label = `Signal gap ${i + 1}`;
    if (!GAP_CHANNELS.includes(g.channel)) errors.push(`${label}: choose a channel.`);
    if (!inRange(g.durationSec, 5, 900)) errors.push(`${label}: length must be 5 to 900 seconds.`);
    if (!inRange(g.startSec, 0, config.stageDurationSec) || g.startSec + g.durationSec > config.stageDurationSec) errors.push(`${label}: must fit inside the stage.`);
  });
  if (config.fetalStart !== undefined && !['connected', 'order_connection', 'prerequisite_order_connection'].includes(config.fetalStart)) errors.push('Choose when the fetal strip starts.');
  errors.push(...validateOximetry(config));
  if (!config.fetalChannelsEnabled) return errors; // fetal settings are ignored (and not generated) when the channels are off
  if (!inRange(config.fhr?.baselineBpm, 60, 200)) errors.push('Fetal baseline must be 60 to 200 bpm.');
  if (!VARIABILITIES.includes(config.fhr?.variability)) errors.push('Choose a variability level.');
  const c = config.contractions;
  if (c) {
    if (!inRange(c.firstStartSec, 0, config.stageDurationSec)) errors.push('First contraction must start inside the stage.');
    if (!inRange(c.durationSec, 30, 180)) errors.push('Contraction length must be 30 to 180 seconds.');
    if (!inRange(c.intervalSec, 60, 900)) errors.push('Contraction interval must be 60 to 900 seconds.');
    else if (inRange(c.durationSec, 30, 180) && c.intervalSec < c.durationSec + 15) errors.push('Contraction interval must be at least 15 seconds longer than the contraction.');
    if (!inRange(c.peakActivity, 10, 100)) errors.push('Contraction peak must be 10 to 100 relative units.');
    if (!inRange(c.restingActivity, 0, 30)) errors.push('Resting level must be 0 to 30 relative units.');
    if (c.count != null && (!Number.isInteger(c.count) || c.count < 1 || c.count > 500)) errors.push('Contraction count must be 1 to 500, or blank for the whole stage.');
  }
  const seen = new Set<string>();
  const spans: { id: string; label: string; start: number; end: number }[] = [];
  config.events.forEach((e: MonitoringEvent, i: number) => {
    const label = `Event ${i + 1} (${EVENT_KIND_LABELS[e.kind] ?? 'unknown'})`;
    const limits = EVENT_LIMITS[e.kind];
    if (!limits) { errors.push(`${label}: unknown type.`); return; }
    if (seen.has(e.id)) errors.push(`${label}: duplicate id.`);
    seen.add(e.id);
    if (!inRange(e.durationSec, ...limits.duration)) errors.push(`${label}: length must be ${limits.duration[0]} to ${limits.duration[1]} seconds.`);
    if (!inRange(e.amplitudeBpm, ...limits.amplitude)) errors.push(`${label}: size must be ${limits.amplitude[0]} to ${limits.amplitude[1]} bpm.`);
    if (e.contractionIndex != null) {
      if (!c) errors.push(`${label}: tied to a contraction, but this stage has no contractions.`);
      else if (!Number.isInteger(e.contractionIndex) || e.contractionIndex < 0 || !listContractions(config, Number.POSITIVE_INFINITY).some((x) => x.index === e.contractionIndex)) errors.push(`${label}: contraction ${(e.contractionIndex ?? 0) + 1} does not exist.`);
    } else if (!inRange(e.startSec, 0, config.stageDurationSec)) errors.push(`${label}: start must be inside the stage.`);
    const start = resolveEventStart(e, config);
    const end = start + e.durationSec;
    if (start < 0 || end > config.stageDurationSec) errors.push(`${label}: must fit inside the stage.`);
    spans.push({ id: e.id, label, start, end });
  });
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) if (spans[i].start < spans[i - 1].end) errors.push(`${spans[i].label} overlaps ${spans[i - 1].label}.`);
  return errors;
}

export const newId = (): string => (globalThis.crypto?.randomUUID?.() ?? `id-${Math.random().toString(36).slice(2)}-${Date.now()}`);

import type {
  AuthorConfig, LearnerMonitoringSource, LearnerWindow, MonitoringChannel, MonitoringEvent, AttemptClock,
} from './types';
import { VARIABILITY_AMPLITUDE_BPM } from './types';

export const MAX_WINDOW_SEC = 1800;
export const LATE_DECEL_LAG_SEC = 20;

/* ---------- deterministic noise (same seed + time => same value, in any window order) ---------- */
const CHANNEL_SALT: Record<MonitoringChannel, number> = { fhr: 0x9e3779b1, toco: 0x85ebca6b, maternal: 0xc2b2ae35 };

function hash01(seed: number, salt: number, i: number): number {
  let h = (seed ^ salt) >>> 0;
  h = Math.imul(h ^ (i + 0x7f4a7c15), 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 0x100000000;
}

/** Smooth value noise in [-1, 1] with lattice spacing `spacing` seconds. */
function valueNoise(seed: number, salt: number, t: number, spacing: number): number {
  const x = t / spacing;
  const i = Math.floor(x);
  const f = x - i;
  const a = hash01(seed, salt, i) * 2 - 1;
  const b = hash01(seed, salt, i + 1) * 2 - 1;
  const s = (1 - Math.cos(Math.PI * f)) / 2;
  return a + (b - a) * s;
}

function fractalNoise(seed: number, channel: MonitoringChannel, t: number, spacings: [number, number][]): number {
  let total = 0;
  let weights = 0;
  spacings.forEach(([spacing, weight], k) => {
    total += weight * valueNoise(seed, CHANNEL_SALT[channel] + k * 0x1b873593, t, spacing);
    weights += weight;
  });
  return total / weights;
}

/* ---------- contractions ---------- */
export interface ResolvedContraction { index: number; startSec: number; peakSec: number; endSec: number }

export function listContractions(config: AuthorConfig, untilSec = config.stageDurationSec): ResolvedContraction[] {
  const p = config.contractions;
  if (!p || !config.fetalChannelsEnabled) return [];
  const out: ResolvedContraction[] = [];
  for (let i = 0; p.count == null || i < p.count; i++) {
    const startSec = p.firstStartSec + i * p.intervalSec;
    if (startSec > untilSec || startSec > config.stageDurationSec) break;
    out.push({ index: i, startSec, peakSec: startSec + p.durationSec * 0.4, endSec: startSec + p.durationSec });
  }
  return out;
}

function contractionShape(u: number): number {
  // u in [0,1] across the contraction; faster rise (first 40%), slower fall.
  if (u <= 0 || u >= 1) return 0;
  if (u < 0.4) return Math.pow(Math.sin((Math.PI / 2) * (u / 0.4)), 2);
  return Math.pow(Math.cos((Math.PI / 2) * ((u - 0.4) / 0.6)), 2);
}

/* ---------- FHR events ---------- */
export function resolveEventStart(event: MonitoringEvent, config: AuthorConfig): number {
  if (event.contractionIndex == null || !config.contractions) return event.startSec;
  const c = listContractions(config, Number.POSITIVE_INFINITY).find((x) => x.index === event.contractionIndex);
  if (!c) return event.startSec;
  if (event.kind === 'early_decel') return c.peakSec - event.durationSec / 2;
  if (event.kind === 'late_decel') return c.peakSec + LATE_DECEL_LAG_SEC - event.durationSec / 2;
  return c.startSec;
}

function eventShape(event: MonitoringEvent, u: number): number {
  if (u <= 0 || u >= 1) return 0;
  switch (event.kind) {
    case 'early_decel':
    case 'late_decel':
    case 'acceleration':
      return (1 - Math.cos(2 * Math.PI * u)) / 2; // gradual, symmetric
    case 'variable_decel': {
      const edge = Math.min(15 / event.durationSec, 0.3); // abrupt onset and recovery
      if (u < edge) return Math.sin((Math.PI / 2) * (u / edge));
      if (u > 1 - edge) return Math.sin((Math.PI / 2) * ((1 - u) / edge));
      return 1;
    }
    case 'prolonged_decel': {
      const edge = Math.min(30 / event.durationSec, 0.25);
      if (u < edge) return (1 - Math.cos(Math.PI * (u / edge))) / 2;
      if (u > 1 - edge) return (1 - Math.cos(Math.PI * ((1 - u) / edge))) / 2;
      return 1;
    }
  }
}

function eventDelta(resolved: { event: MonitoringEvent; startSec: number }[], t: number): number {
  let delta = 0;
  for (const { event, startSec } of resolved) {
    const u = (t - startSec) / event.durationSec;
    if (u <= 0 || u >= 1) continue;
    const s = eventShape(event, u) * event.amplitudeBpm;
    delta += event.kind === 'acceleration' ? s : -s;
  }
  return delta;
}

/* ---------- sampling ---------- */
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function inGap(config: AuthorConfig, channel: MonitoringChannel, t: number): boolean {
  return config.gaps.some((g) => (g.channel === 'all' || g.channel === channel) && t >= g.startSec && t < g.startSec + g.durationSec);
}

/** Full-fidelity samples for authors and tests. Learners only ever reach this through buildLearnerWindow. */
export function sampleStage(config: AuthorConfig, fromSec: number, toSec: number, stepSec = 1): LearnerWindow {
  const from = Math.floor(fromSec);
  const to = Math.floor(toSec);
  const n = to >= from ? Math.floor((to - from) / stepSec) + 1 : 0;
  const fetal = config.fetalChannelsEnabled;
  const contractions = listContractions(config, to);
  const resolved = config.events.map((event) => ({ event, startSec: resolveEventStart(event, config) }));
  const amp = VARIABILITY_AMPLITUDE_BPM[config.fhr.variability];
  const fhr: (number | null)[] = [];
  const toco: (number | null)[] = [];
  const maternal: (number | null)[] = [];
  for (let k = 0; k < n; k++) {
    const t = from + k * stepSec;
    if (fetal) {
      if (inGap(config, 'fhr', t)) fhr.push(null);
      else {
        const noise = amp === 0 ? 0 : (amp / 2) * fractalNoise(config.seed, 'fhr', t, [[7, 0.5], [3, 0.3], [1.3, 0.2]]) * 1.6;
        fhr.push(Math.round(clamp(config.fhr.baselineBpm + noise + eventDelta(resolved, t), 50, 230)));
      }
      if (inGap(config, 'toco', t)) toco.push(null);
      else {
        const p = config.contractions;
        let pressure = p ? p.restingActivity : 8;
        if (p) for (const c of contractions) { const u = (t - c.startSec) / p.durationSec; if (u > 0 && u < 1) pressure += p.peakActivity * contractionShape(u); }
        pressure += 0.8 * fractalNoise(config.seed, 'toco', t, [[9, 0.6], [2.5, 0.4]]);
        toco.push(Math.round(clamp(pressure, 0, 120)));
      }
    }
    if (inGap(config, 'maternal', t)) maternal.push(null);
    else {
      let v = config.maternal.baselineBpm + (config.maternal.variabilityBpm / 2) * fractalNoise(config.seed, 'maternal', t, [[25, 0.7], [6, 0.3]]);
      const p = config.contractions;
      if (fetal && p) for (const c of contractions) { const u = (t - c.startSec) / p.durationSec; if (u > 0 && u < 1) v += 5 * contractionShape(u); }
      maternal.push(Math.round(clamp(v, 30, 200)));
    }
  }
  return { fromSec: from, toSec: from + (n > 0 ? (n - 1) * stepSec : 0), stepSec, fhr, toco, maternal };
}

/**
 * The learner boundary. Anything after nowSec (and before 0) is cut off here, and the result has no
 * events, baselines or schedule, only samples that have already happened.
 */
export function buildLearnerWindow(config: AuthorConfig, nowSec: number, request: { fromSec: number; toSec: number }): LearnerWindow {
  const now = Math.max(0, Math.floor(nowSec));
  const to = Math.min(Math.floor(request.toSec), now, config.stageDurationSec);
  const from = Math.max(0, Math.floor(request.fromSec), to - MAX_WINDOW_SEC);
  // Only revealed once it has happened: before the end nothing tells a learner how long the stage is.
  const ended = now >= config.stageDurationSec ? { traceEndedAtSec: config.stageDurationSec } : {};
  if (!config.enabled || to < from) return { fromSec: from, toSec: from, stepSec: 1, fhr: [], toco: [], maternal: [], ...ended };
  return { ...sampleStage(config, from, to, 1), ...ended };
}

export function createLocalLearnerSource(getConfig: () => AuthorConfig, clock: AttemptClock): LearnerMonitoringSource {
  return {
    async getMeta() { const c = getConfig(); return { enabled: c.enabled, fetalChannelsEnabled: c.enabled && c.fetalChannelsEnabled }; },
    async getWindow(request) { return buildLearnerWindow(getConfig(), clock.elapsedSec(), request); },
  };
}

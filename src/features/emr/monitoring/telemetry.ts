import type { AuthorConfig } from './types';

export type Rhythm = 'sinus' | 'irregular' | 'ectopy';
export type Segment = { atSec: number; bpm: number; rhythm: Rhythm };
export type Telemetry = { segments: Segment[] };
export type Strip = { start: number; hz: number; microvolts: (number | null)[] };

export function telemetryErrors(c: AuthorConfig): string[] {
  if (c.telemetry == null) return [];
  const rows = c.telemetry.segments;
  if (c.fetalChannelsEnabled) return ['Choose either cardiac telemetry or fetal monitoring.'];
  if (!Array.isArray(rows) || !rows.length || rows.length > 24) return ['Use 1 to 24 rhythm segments.'];
  const errors: string[] = [];
  rows.forEach((row, i) => {
    if (!Number.isInteger(row.atSec) || row.atSec >= c.stageDurationSec ||
        (i ? row.atSec <= rows[i - 1].atSec : row.atSec !== 0)) {
      errors.push('Start at zero and enter changes in increasing order before the stage ends.');
    }
    if (!['sinus', 'irregular', 'ectopy'].includes(row.rhythm) ||
      !Number.isInteger(row.bpm) || row.bpm < 35 || row.bpm > 180) {
      errors.push('Choose a rhythm and a whole-number rate of 35 to 180 bpm.');
    }
  });
  return [...new Set(errors)];
}

export const segmentAt = (plan: Telemetry, second: number) =>
  plan.segments.reduce((current, s) => s.atSec <= second ? s : current, plan.segments[0]);

// Synthetic Lead II, independent of charted vitals. All timing is in case seconds.
// Jitter the beat positions, not the running clock. Overlapping windows must agree.
const bell = (x: number, center: number, width: number) => Math.exp(-0.5 * ((x - center) / width) ** 2);
function beat(t: number, rr: number, irregular: boolean, pvc: boolean) {
  if (pvc) return 660 * bell(t, -.035, .027) - 1040 * bell(t, .035, .036) + 370 * bell(t, Math.min(.3, .53 * rr), Math.min(.075, .12 * rr));
  const p = irregular ? 0 : 125 * bell(t, -Math.min(.16, rr * .32), Math.min(.029, .06 * rr));
  const qrs = -148 * bell(t, -.024, .008) + 1030 * bell(t, 0, .010) - 264 * bell(t, .028, .012);
  return p + qrs + 270 * bell(t, Math.min(.27, rr * .46), Math.min(.054, rr * .09));
}

function jitter(i: number, seed: number) {
  let x = Math.imul(i + seed, 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296 - .5;
}

export function makeStrip(c: AuthorConfig, from: number, to: number): Strip {
  const hz = 125;
  // Limit data volume even if a learner requests hours of history.
  const start = Math.max(0, Math.ceil(from), Math.floor(to) - 12);
  const microvolts: Strip['microvolts'] = [];
  const plan = c.telemetry;
  if (!plan) return { start, hz, microvolts };
  const gaps = c.gaps.filter(g => g.channel === 'maternal' || g.channel === 'all');
  for (let tick = start * hz; tick <= Math.floor(to) * hz; tick++) {
    const time = tick / hz;
    if (gaps.some(g => time >= g.startSec && time < g.startSec + g.durationSec)) {
      microvolts.push(null);
      continue;
    }
    const s = segmentAt(plan, time);
    const rr = 60 / s.bpm;
    const offset = time - s.atSec;
    const irregular = s.rhythm === 'irregular';
    let uv = 14 * Math.sin(time * 1.7) + 7 * jitter(tick, c.seed);
    if (irregular) uv += 26 * Math.sin(time * 41) + 18 * Math.sin(time * 59);
    const nearest = Math.floor(offset / rr);
    for (let i = Math.max(0, nearest - 2); i <= nearest + 1; i++) {
      const pvc = s.rhythm === 'ectopy' && i % 6 === 4;
      const delta = pvc ? -.30 : jitter(i, c.seed) * (irregular ? .54 : .04);
      uv += beat(offset - (i + .5 + delta) * rr, rr, irregular, pvc);
    }
    microvolts.push(Math.round(uv));
  }
  return { start, hz, microvolts };
}

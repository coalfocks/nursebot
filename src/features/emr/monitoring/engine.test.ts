import { describe, expect, it } from 'vitest';
import { buildLearnerWindow, createLocalLearnerSource, listContractions, resolveEventStart, sampleStage } from './engine';
import { defaultConfig, validateConfig } from './config';
import { createAttemptClock, formatElapsed, loadMarks, saveMarks } from './clock';
import type { AuthorConfig } from './types';

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m }; };
const mean = (xs: (number | null)[]) => { const v = xs.filter((x): x is number => x != null); return v.reduce((a, b) => a + b, 0) / v.length; };

describe('signal engine', () => {
  it('is deterministic for the same seed and independent of how the window is split', () => {
    const c = defaultConfig({ seed: 42 });
    const whole = sampleStage(c, 0, 599);
    const parts = [sampleStage(c, 0, 299), sampleStage(c, 300, 599)];
    expect([...parts[0].fhr, ...parts[1].fhr]).toEqual(whole.fhr);
    expect([...parts[0].toco, ...parts[1].toco]).toEqual(whole.toco);
    expect(sampleStage(defaultConfig({ seed: 43 }), 0, 599).fhr).not.toEqual(whole.fhr);
  });
  it('keeps the FHR around the baseline and variability widens the trace', () => {
    const calm = sampleStage(defaultConfig({ fhr: { baselineBpm: 140, variability: 'absent' } }), 0, 599);
    expect(new Set(calm.fhr).size).toBe(1);
    const mod = sampleStage(defaultConfig({ fhr: { baselineBpm: 140, variability: 'moderate' } }), 0, 599);
    const marked = sampleStage(defaultConfig({ fhr: { baselineBpm: 140, variability: 'marked' } }), 0, 599);
    const range = (w: typeof mod) => Math.max(...(w.fhr as number[])) - Math.min(...(w.fhr as number[]));
    expect(Math.abs(mean(mod.fhr) - 140)).toBeLessThan(4);
    expect(range(marked)).toBeGreaterThan(range(mod));
    expect(range(mod)).toBeGreaterThan(range(sampleStage(defaultConfig({ fhr: { baselineBpm: 140, variability: 'minimal' } }), 0, 599)));
  });
  it('places contractions on schedule and TOCO peaks at the configured relative activity', () => {
    const c = defaultConfig({ contractions: { firstStartSec: 60, intervalSec: 200, durationSec: 100, peakActivity: 70, restingActivity: 10, count: 3 } });
    expect(listContractions(c).map((x) => x.startSec)).toEqual([60, 260, 460]);
    const w = sampleStage(c, 0, 700);
    const peak = Math.max(...(w.toco as number[]));
    expect(peak).toBeGreaterThan(70); expect(peak).toBeLessThanOrEqual(82);
    expect(w.toco[650]).toBeLessThan(15); // after the third contraction nothing else fires
    expect(w.toco[100]).toBeGreaterThan(40);
  });
  it('a late decel nadir follows the contraction peak; an early decel nadir coincides with it', () => {
    const base = defaultConfig({ fhr: { baselineBpm: 140, variability: 'absent' }, contractions: { firstStartSec: 100, intervalSec: 300, durationSec: 100, peakActivity: 60, restingActivity: 10, count: null } });
    const nadirAt = (kind: 'late_decel' | 'early_decel') => {
      const c: AuthorConfig = { ...base, events: [{ id: 'e', kind, startSec: 0, durationSec: 80, amplitudeBpm: 30, contractionIndex: 0 }] };
      const w = sampleStage(c, 0, 400); const min = Math.min(...(w.fhr as number[]));
      expect(min).toBe(110);
      const at = (w.fhr as number[]).flatMap((v, i) => (v === min ? [i] : [])); // flat bottom after rounding: use its middle
      return (at[0] + at[at.length - 1]) / 2;
    };
    const peak = listContractions(base)[0].peakSec; // 140
    expect(Math.abs(nadirAt('early_decel') - peak)).toBeLessThanOrEqual(1);
    expect(nadirAt('late_decel') - peak).toBeGreaterThanOrEqual(18);
  });
  it('variable decels drop faster than late decels', () => {
    const c = defaultConfig({ fhr: { baselineBpm: 140, variability: 'absent' }, contractions: null, events: [
      { id: 'v', kind: 'variable_decel', startSec: 100, durationSec: 60, amplitudeBpm: 60 },
      { id: 'l', kind: 'late_decel', startSec: 300, durationSec: 120, amplitudeBpm: 60 },
    ] });
    const w = sampleStage(c, 0, 600).fhr as number[];
    const steepest = (from: number, to: number) => Math.max(...w.slice(from, to).map((v, i, a) => (i ? a[i - 1] - v : 0)));
    expect(steepest(100, 160)).toBeGreaterThan(steepest(300, 420) * 2);
  });
  it('signal gaps blank only the chosen channels', () => {
    const c = defaultConfig({ gaps: [{ id: 'g1', channel: 'fhr', startSec: 100, durationSec: 20 }, { id: 'g2', channel: 'all', startSec: 300, durationSec: 10 }] });
    const w = sampleStage(c, 0, 400);
    expect(w.fhr.slice(100, 120).every((v) => v === null)).toBe(true);
    expect(w.toco[110]).not.toBeNull(); expect(w.maternal[110]).not.toBeNull();
    expect([w.fhr[305], w.toco[305], w.maternal[305]]).toEqual([null, null, null]);
    expect(w.fhr[120]).not.toBeNull();
  });
  it('fetal channels off removes FHR and TOCO but keeps maternal pulse', () => {
    const w = sampleStage(defaultConfig({ fetalChannelsEnabled: false }), 0, 120);
    expect(w.fhr).toEqual([]); expect(w.toco).toEqual([]); expect(w.maternal).toHaveLength(121);
  });
});

describe('learner boundary', () => {
  const config = defaultConfig({ events: [{ id: 'future', kind: 'prolonged_decel', startSec: 900, durationSec: 240, amplitudeBpm: 70 }] });
  it('never returns samples after the attempt clock, even when asked', () => {
    const w = buildLearnerWindow(config, 300, { fromSec: 0, toSec: 5000 });
    expect(w.toSec).toBe(300); expect(w.fhr).toHaveLength(301);
    expect(buildLearnerWindow(config, 300, { fromSec: 400, toSec: 900 }).fhr).toEqual([]);
    expect(buildLearnerWindow(config, 300, { fromSec: -500, toSec: 10 }).fromSec).toBe(0);
  });
  it('contains no config, events or schedule fields', () => {
    const w = buildLearnerWindow(config, 1200, { fromSec: 800, toSec: 1200 });
    expect(Object.keys(w).sort()).toEqual(['fhr', 'fromSec', 'maternal', 'stepSec', 'toSec', 'toco']);
    expect(JSON.stringify(w)).not.toMatch(/prolonged|amplitude|baseline|seed/);
    const meta = createLocalLearnerSource(() => config, { attemptId: 'a', elapsedSec: () => 10 }).getMeta();
    return expect(meta).resolves.toEqual({ enabled: true, fetalChannelsEnabled: true });
  });
  it('only says the trace ended once the clock has passed the end of the stage', () => {
    const c = defaultConfig({ stageDurationSec: 1800 });
    expect(buildLearnerWindow(c, 1799, { fromSec: 1200, toSec: 1799 }).traceEndedAtSec).toBeUndefined();
    const atEnd = buildLearnerWindow(c, 1800, { fromSec: 1200, toSec: 1800 });
    expect(atEnd.traceEndedAtSec).toBe(1800); expect(atEnd.toSec).toBe(1800);
    // 42:24 into a 30-minute stage: the view asks for 1944-2544, nothing was recorded there, but the learner is told where the trace stopped.
    const past = buildLearnerWindow(c, 2544, { fromSec: 1944, toSec: 2544 });
    expect(past.traceEndedAtSec).toBe(1800); expect(past.fhr).toEqual([]);
    const lastSamples = buildLearnerWindow(c, 2544, { fromSec: 1200, toSec: 1800 });
    expect(lastSamples.toSec).toBe(1800); expect(lastSamples.fhr).toHaveLength(601);
  });
  it('caps window size and returns nothing when disabled', () => {
    expect(buildLearnerWindow({ ...config, stageDurationSec: 14400 }, 14000, { fromSec: 0, toSec: 14000 }).fhr.length).toBeLessThanOrEqual(1801);
    expect(buildLearnerWindow({ ...config, enabled: false }, 300, { fromSec: 0, toSec: 300 }).fhr).toEqual([]);
  });
  it('the real future event only shows up once the clock reaches it', () => {
    const min = (now: number) => Math.min(...(buildLearnerWindow({ ...config, contractions: null }, now, { fromSec: 0, toSec: now }).fhr as number[]));
    expect(min(850)).toBeGreaterThan(120);
    expect(min(1100)).toBeLessThan(100);
  });
});

describe('attempt clock', () => {
  it('derives elapsed time from wall time, survives reload and does not restart', () => {
    const s = memory(); let t = 1_000_000;
    const a = createAttemptClock('att-1', s, () => t);
    t += 30_000; expect(a.elapsedSec()).toBe(30);
    t += 3_600_000; // tab hidden for an hour: timers frozen, wall clock not
    const reloaded = createAttemptClock('att-1', s, () => t);
    expect(reloaded.elapsedSec()).toBe(3630);
    expect(createAttemptClock('att-2', s, () => t).elapsedSec()).toBe(0);
  });
  it('shift (preview tool) persists; marks round-trip and bad data is ignored', () => {
    const s = memory(); const t = 5000;
    const a = createAttemptClock('x', s, () => t); a.shift(120);
    expect(createAttemptClock('x', s, () => t).elapsedSec()).toBe(120);
    saveMarks('x', s, [{ id: 'm1', atSec: 12, label: 'Called provider' }]);
    expect(loadMarks('x', s)).toEqual([{ id: 'm1', atSec: 12, label: 'Called provider' }]);
    s.setItem('emr-monitoring:marks:y', '{not json'); expect(loadMarks('y', s)).toEqual([]);
    expect(formatElapsed(3725)).toBe('1:02:05'); expect(formatElapsed(65)).toBe('1:05');
  });
});

describe('config validation', () => {
  it('accepts the default and rejects out-of-range, overlapping and out-of-stage settings', () => {
    expect(validateConfig(defaultConfig())).toEqual([]);
    expect(validateConfig(defaultConfig({ fhr: { baselineBpm: 20, variability: 'moderate' } }))).toHaveLength(1);
    const overlap = defaultConfig({ events: [
      { id: 'a', kind: 'late_decel', startSec: 100, durationSec: 120, amplitudeBpm: 30 },
      { id: 'b', kind: 'variable_decel', startSec: 150, durationSec: 60, amplitudeBpm: 40 } ] });
    expect(validateConfig(overlap).join(' ')).toMatch(/overlaps/);
    expect(validateConfig(defaultConfig({ events: [{ id: 'a', kind: 'late_decel', startSec: 1750, durationSec: 120, amplitudeBpm: 30 }] })).join(' ')).toMatch(/inside the stage/);
    expect(validateConfig(defaultConfig({ contractions: { firstStartSec: 0, intervalSec: 100, durationSec: 100, peakActivity: 50, restingActivity: 10, count: null } })).join(' ')).toMatch(/15 seconds longer/);
    expect(validateConfig(defaultConfig({ events: [{ id: 'a', kind: 'early_decel', startSec: 0, durationSec: 80, amplitudeBpm: 20, contractionIndex: 99 }] })).join(' ')).toMatch(/does not exist/);
    expect(validateConfig(defaultConfig({ gaps: [{ id: 'g', channel: 'fhr', startSec: 1790, durationSec: 60 }] })).join(' ')).toMatch(/Signal gap 1/);
  });
  it('ignores fetal settings when the channels are off but still checks maternal values and gaps', () => {
    expect(validateConfig(defaultConfig({ fetalChannelsEnabled: false, fhr: { baselineBpm: 5, variability: 'x' as never } }))).toEqual([]);
    expect(validateConfig(defaultConfig({ fetalChannelsEnabled: false, maternal: { baselineBpm: 300, variabilityBpm: 5 } }))).toHaveLength(1);
  });
  it('resolves contraction-tied events', () => {
    const c = defaultConfig();
    const e = { id: 'e', kind: 'early_decel' as const, startSec: 0, durationSec: 80, amplitudeBpm: 20, contractionIndex: 1 };
    const peak = listContractions(c)[1].peakSec;
    expect(resolveEventStart(e, c)).toBe(peak - 40);
  });
});

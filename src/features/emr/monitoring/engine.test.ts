import { describe, expect, it } from 'vitest';
import { defaultOximetry, supportAt, supportLabel } from './oximetry';
import { applyFetalEvent, emptyFetalState, fetalConnectedAt, fetalStartMode, loadFetalState, saveFetalState, fetalKey } from './fetalConnection';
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
    expect(Object.keys(w).sort()).toEqual(['fetalConnectedAtSec', 'fhr', 'fromSec', 'maternal', 'oxygenTimeline', 'spo2', 'stepSec', 'supportSegments', 'toSec', 'toco']);
    expect(JSON.stringify(w)).not.toMatch(/prolonged|amplitude|baseline|seed/);
    const meta = createLocalLearnerSource(() => config, { attemptId: 'a', elapsedSec: () => 10 }).getMeta();
    return expect(meta).resolves.toEqual({ enabled: true, fetalChannelsEnabled: true, oximetryEnabled: false });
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

describe('pulse oximetry and oxygen support', () => {
  const nc = (flowLpm: number | null, fio2Pct: number | null = null) => ({ kind: 'device' as const, device: 'nasal_cannula' as const, flowLpm, fio2Pct });
  const base = () => defaultConfig({
    fetalChannelsEnabled: false, contractions: null, stageDurationSec: 1800,
    oximetry: {
      ...defaultOximetry(), startSpo2: 98,
      points: [{ id: 'p1', atSec: 300, spo2: 92 }, { id: 'p2', atSec: 600, spo2: 96 }],
      supportChanges: [{ id: 'a1', atSec: 400, support: nc(2) }],
      orders: [{ id: 'o1', atSec: 200, support: nc(2) }, { id: 'o2', atSec: 900, support: nc(4, 36) }],
    },
  });

  it('draws SpO2 through the authored samples exactly, on the same clock, including postpartum', () => {
    const w = sampleStage(base(), 0, 700);
    expect(w.fhr).toEqual([]); expect(w.toco).toEqual([]); // postpartum: fetal off
    expect(w.spo2).toHaveLength(701);
    expect(w.spo2[0]).toBe(98); expect(w.spo2[300]).toBe(92); expect(w.spo2[600]).toBe(96);
    expect(w.spo2[150]).toBeGreaterThanOrEqual(93); expect(w.spo2[150]).toBeLessThanOrEqual(98);
    expect(sampleStage(base(), 0, 700).spo2).toEqual(w.spo2); // same tracing every time
    expect(sampleStage(base(), 300, 320).spo2).toEqual(w.spo2.slice(300, 321)); // independent of window
  });
  it('signal gaps blank SpO2 only on the chosen channel; "all" blanks it too', () => {
    const c = base(); c.gaps = [{ id: 'g', channel: 'spo2', startSec: 100, durationSec: 30 }];
    const w = sampleStage(c, 90, 140);
    expect(w.spo2[9]).not.toBeNull(); expect(w.spo2[10]).toBeNull(); expect(w.spo2[39]).toBeNull(); expect(w.spo2[40]).not.toBeNull();
    expect(w.maternal[15]).not.toBeNull();
    c.gaps = [{ id: 'g', channel: 'maternal', startSec: 100, durationSec: 30 }];
    expect(sampleStage(c, 100, 110).spo2.every((v) => v != null)).toBe(true);
    c.gaps = [{ id: 'g', channel: 'all', startSec: 100, durationSec: 30 }];
    expect(sampleStage(c, 100, 110).spo2.every((v) => v === null)).toBe(true);
  });
  it('support comes only from applied changes: room air, unknown, or the applied device with documented values', () => {
    const o = base().oximetry!;
    expect(supportAt(o, 399)).toEqual({ kind: 'room_air' });
    expect(supportAt(o, 400)).toEqual(nc(2));
    expect(supportLabel({ kind: 'room_air' })).toBe('Room air');
    expect(supportLabel({ kind: 'unknown' })).toBe('Support not documented');
    expect(supportLabel(nc(2))).toBe('Nasal cannula · 2 L/min'); // no FiO2 shown or invented when not documented
    expect(supportLabel(nc(4, 36))).toBe('Nasal cannula · 4 L/min · FiO₂ 36%');
    expect(supportLabel(nc(null))).toBe('Nasal cannula · flow not documented');
    expect(supportLabel({ kind: 'device', device: 'simple_mask', flowLpm: null, fio2Pct: 40 })).toBe('Simple face mask · flow not documented · FiO₂ 40%');
    const w = buildLearnerWindow(base(), 700, { fromSec: 0, toSec: 700 });
    expect(w.supportSegments.map((s) => [s.startSec, s.endSec, supportLabel(s.support)])).toEqual([[0, 400, 'Room air'], [400, 700, 'Nasal cannula · 2 L/min']]);
    const unknownStart = base(); unknownStart.oximetry!.startSupport = { kind: 'unknown' };
    expect(buildLearnerWindow(unknownStart, 100, { fromSec: 0, toSec: 100 }).supportSegments).toEqual([{ startSec: 0, endSec: 100, support: { kind: 'unknown' } }]);
  });
  it('an order never changes support or the saturation, and is listed as Ordered next to what was applied', () => {
    const without = base(); without.oximetry!.orders = [];
    const withOrders = base();
    const a = buildLearnerWindow(without, 1000, { fromSec: 0, toSec: 1000 });
    const b = buildLearnerWindow(withOrders, 1000, { fromSec: 0, toSec: 1000 });
    expect(b.spo2).toEqual(a.spo2);
    expect(b.supportSegments).toEqual(a.supportSegments);
    expect(a.oxygenTimeline.map((e) => [e.atSec, e.kind])).toEqual([[0, 'applied'], [400, 'applied']]);
    expect(b.oxygenTimeline.map((e) => [e.atSec, e.kind])).toEqual([[0, 'applied'], [200, 'ordered'], [400, 'applied'], [900, 'ordered']]);
    // an order with a much stronger device still leaves support at what was applied
    const stronger = base(); stronger.oximetry!.orders.push({ id: 'o3', atSec: 450, support: nc(15, 90) });
    expect(buildLearnerWindow(stronger, 800, { fromSec: 0, toSec: 800 }).supportSegments.at(-1)?.support).toEqual(nc(2));
    expect(buildLearnerWindow(stronger, 800, { fromSec: 0, toSec: 800 }).spo2).toEqual(buildLearnerWindow(without, 800, { fromSec: 0, toSec: 800 }).spo2);
  });
  it('a learner never receives future orders, support changes or samples', () => {
    const w = buildLearnerWindow(base(), 350, { fromSec: 0, toSec: 5000 });
    expect(w.oxygenTimeline.map((e) => e.id)).toEqual(['start', 'o1']);
    expect(w.supportSegments).toEqual([{ startSec: 0, endSec: 350, support: { kind: 'room_air' } }]);
    expect(w.spo2).toHaveLength(351);
    expect(JSON.stringify(w)).not.toMatch(/"o2"|"p2"|"a1"|"fio2Pct":36/);
  });
  it('reports oximetry in the learner meta only when configured', async () => {
    const clock = { attemptId: 'a', elapsedSec: () => 10 };
    expect((await createLocalLearnerSource(() => base(), clock).getMeta()).oximetryEnabled).toBe(true);
    expect((await createLocalLearnerSource(() => defaultConfig(), clock).getMeta()).oximetryEnabled).toBe(false);
    expect(buildLearnerWindow(defaultConfig(), 100, { fromSec: 0, toSec: 100 }).spo2).toEqual([]);
  });
  it('validates the oximetry section', () => {
    const errs = (mut: (o: NonNullable<AuthorConfig['oximetry']>) => void) => { const c = base(); mut(c.oximetry!); return validateConfig(c).join(' | '); };
    expect(validateConfig(base())).toEqual([]);
    expect(errs((o) => { o.startSpo2 = 20; })).toMatch(/Starting SpO₂/);
    expect(errs((o) => { o.points[0].spo2 = 101; })).toMatch(/SpO₂ sample 1/);
    expect(errs((o) => { o.points[1].atSec = 300; })).toMatch(/two entries/);
    expect(errs((o) => { o.supportChanges[0].atSec = 5000; })).toMatch(/Support change 1: time/);
    expect(errs((o) => { o.supportChanges[0].support = nc(100); })).toMatch(/flow must be/);
    expect(errs((o) => { o.supportChanges[0].support = nc(2, 10); })).toMatch(/FiO₂ must be/);
    expect(errs((o) => { o.orders[0].support = { kind: 'unknown' }; })).toMatch(/cannot be "unknown"/);
    expect(errs((o) => { o.supportChanges[0].support = nc(null, null); })).toBe(''); // flow and FiO2 may be left undocumented
  });
});

describe('switching oximetry off keeps the authored values', () => {
  const on = () => defaultConfig({
    fetalChannelsEnabled: false, contractions: null, stageDurationSec: 1200,
    gaps: [{ id: 'g', channel: 'spo2', startSec: 700, durationSec: 30 }],
    oximetry: {
      ...defaultOximetry(), startSpo2: 98,
      points: [{ id: 'p1', atSec: 500, spo2: 96 }, { id: 'p2', atSec: 1200, spo2: 95 }],
      supportChanges: [{ id: 'a1', atSec: 400, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }],
      orders: [{ id: 'o1', atSec: 350, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }],
    },
  });
  it('hides and deactivates SpO2, support, orders and gaps for learners while off', async () => {
    const off = on(); off.oximetry!.enabled = false;
    const w = buildLearnerWindow(off, 1000, { fromSec: 0, toSec: 1000 });
    expect(w.spo2).toEqual([]); expect(w.supportSegments).toEqual([]); expect(w.oxygenTimeline).toEqual([]);
    expect(sampleStage(off, 0, 1000).spo2).toEqual([]);
    expect(JSON.stringify(w)).not.toMatch(/nasal|"o1"|"a1"/);
    expect((await createLocalLearnerSource(() => off, { attemptId: 'a', elapsedSec: () => 10 }).getMeta()).oximetryEnabled).toBe(false);
    expect(w.maternal.some((v) => v === null)).toBe(false); // the stored SpO2 gap does not blank another channel
  });
  it('keeps every authored value in the config while off, and turning it back on restores identical output', () => {
    const before = on();
    const off = structuredClone(before); off.oximetry!.enabled = false;
    expect(off.oximetry!.points).toEqual(before.oximetry!.points);
    expect(off.oximetry!.supportChanges).toEqual(before.oximetry!.supportChanges);
    expect(off.oximetry!.orders).toEqual(before.oximetry!.orders);
    expect(off.gaps).toEqual(before.gaps);
    const reenabled = structuredClone(off); reenabled.oximetry!.enabled = true;
    expect(sampleStage(reenabled, 0, 1200)).toEqual(sampleStage(before, 0, 1200));
    expect(sampleStage(reenabled, 695, 735).spo2.filter((v) => v === null)).toHaveLength(30); // the gap came back
  });
  it('treats configs saved before the flag existed as on, and does not validate a section that is off', () => {
    const legacy = on(); delete legacy.oximetry!.enabled;
    expect(sampleStage(legacy, 0, 10).spo2).toHaveLength(11);
    const off = on(); off.oximetry!.enabled = false; off.oximetry!.startSpo2 = 5; // would be invalid if it were on
    expect(validateConfig(off)).toEqual([]);
    off.oximetry!.enabled = true;
    expect(validateConfig(off).join(' ')).toMatch(/Starting SpO₂/);
  });
});

describe('fetal strip start timing', () => {
  const cfg = (fetalStart?: 'connected' | 'order_connection' | 'prerequisite_order_connection', extra: Partial<AuthorConfig> = {}) => defaultConfig({
    stageDurationSec: 1800, fetalStart,
    oximetry: { ...defaultOximetry(), startSpo2: 98, points: [{ id: 'p', atSec: 900, spo2: 95 }], supportChanges: [{ id: 'a', atSec: 300, support: { kind: 'room_air' } }] },
    events: [{ id: 'future-decel', kind: 'prolonged_decel', startSec: 1200, durationSec: 240, amplitudeBpm: 60 }],
    ...extra,
  });
  const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };
  const connectedState = (order: number, connect: number) => ({ prerequisiteAtSec: null, orderAtSec: order, connectedAtSec: connect });

  it('resolves the mode: off wins, otherwise the chosen timing, defaulting to connected', () => {
    expect(fetalStartMode({ fetalChannelsEnabled: false, fetalStart: 'order_connection' })).toBe('off'); // timing is remembered while off
    expect(fetalStartMode({ fetalChannelsEnabled: true })).toBe('connected');
    expect(fetalStartMode({ fetalChannelsEnabled: true, fetalStart: 'prerequisite_order_connection' })).toBe('prerequisite_order_connection');
    expect(fetalConnectedAt('connected', emptyFetalState())).toBe(0);
    expect(fetalConnectedAt('off', connectedState(1, 2))).toBeNull();
    expect(fetalConnectedAt('order_connection', emptyFetalState())).toBeNull();
  });
  it('order + connection: connecting without an order is refused, and nothing is remembered', () => {
    let s = emptyFetalState();
    const early = applyFetalEvent('order_connection', s, 'connect', 100);
    expect(early.applied).toBe(false); expect(early.state).toBe(s);
    s = applyFetalEvent('order_connection', s, 'order', 120).state;
    expect(s.orderAtSec).toBe(120); expect(s.connectedAtSec).toBeNull();
    const done = applyFetalEvent('order_connection', s, 'connect', 200);
    expect(done.applied).toBe(true); expect(done.state).toEqual({ prerequisiteAtSec: null, orderAtSec: 120, connectedAtSec: 200 });
    expect(applyFetalEvent('order_connection', done.state, 'connect', 900).state).toBe(done.state); // a repeat changes nothing
    expect(applyFetalEvent('order_connection', done.state, 'order', 900).state).toBe(done.state);
    expect(applyFetalEvent('order_connection', emptyFetalState(), 'prerequisite', 5).applied).toBe(false); // no prerequisite in this mode
  });
  it('prerequisite + order + connection: only in that order; an order that arrives too early is refused, not saved', () => {
    let s = emptyFetalState();
    expect(applyFetalEvent('prerequisite_order_connection', s, 'order', 10).applied).toBe(false);
    expect(applyFetalEvent('prerequisite_order_connection', s, 'connect', 10).applied).toBe(false);
    s = applyFetalEvent('prerequisite_order_connection', s, 'prerequisite', 20).state;
    expect(applyFetalEvent('prerequisite_order_connection', s, 'connect', 25).applied).toBe(false); // still no order
    expect(s.orderAtSec).toBeNull(); // the earlier refused order was not remembered
    s = applyFetalEvent('prerequisite_order_connection', s, 'order', 30).state;
    s = applyFetalEvent('prerequisite_order_connection', s, 'connect', 40).state;
    expect(s).toEqual({ prerequisiteAtSec: 20, orderAtSec: 30, connectedAtSec: 40 });
  });
  it('off and connected modes take no events', () => {
    expect(applyFetalEvent('off', emptyFetalState(), 'connect', 5).applied).toBe(false);
    expect(applyFetalEvent('connected', emptyFetalState(), 'order', 5).applied).toBe(false);
  });
  it('gives a learner no fetal data at all until the monitor is connected', () => {
    for (const mode of ['order_connection', 'prerequisite_order_connection'] as const) {
      const w = buildLearnerWindow(cfg(mode), 1500, { fromSec: 0, toSec: 1500 }, { prerequisiteAtSec: 10, orderAtSec: 20, connectedAtSec: null });
      expect(w.fetalConnectedAtSec).toBeNull(); expect(w.fhr).toEqual([]); expect(w.toco).toEqual([]);
      expect(w.maternal).toHaveLength(1501); expect(w.spo2).toHaveLength(1501); // the other channels run from 0:00
    }
    expect(buildLearnerWindow(cfg('order_connection'), 1500, { fromSec: 0, toSec: 1500 }).fetalConnectedAtSec).toBeNull();
  });
  it('starts the strip at the connection second with no backfill, in any window and after any scroll', () => {
    const c = cfg('order_connection'); const st = connectedState(500, 650);
    const w = buildLearnerWindow(c, 1000, { fromSec: 0, toSec: 1000 }, st);
    expect(w.fetalConnectedAtSec).toBe(650);
    expect(w.fhr.slice(0, 650).every((v) => v === null)).toBe(true); expect(w.toco.slice(0, 650).every((v) => v === null)).toBe(true);
    expect(w.fhr[650]).not.toBeNull(); expect(w.fhr.slice(650).filter((v) => v !== null).length).toBeGreaterThan(300);
    const early = buildLearnerWindow(c, 1000, { fromSec: 100, toSec: 300 }, st); // reviewing history from before the connection
    expect(early.fhr.every((v) => v === null)).toBe(true); expect(early.fetalConnectedAtSec).toBe(650);
    // values from the connection on are the same tracing the author sees, not a fresh one
    expect(w.fhr.slice(700, 720)).toEqual(sampleStage(c, 700, 719).fhr);
  });
  it('never changes maternal pulse, SpO2, support, or the learner clock-bound limits when the monitor connects', () => {
    const c = cfg('prerequisite_order_connection');
    const before = buildLearnerWindow(c, 1000, { fromSec: 0, toSec: 1000 }, emptyFetalState());
    const after = buildLearnerWindow(c, 1000, { fromSec: 0, toSec: 1000 }, { prerequisiteAtSec: 100, orderAtSec: 200, connectedAtSec: 400 });
    expect(after.maternal).toEqual(before.maternal); expect(after.spo2).toEqual(before.spo2);
    expect(after.supportSegments).toEqual(before.supportSegments); expect(after.oxygenTimeline).toEqual(before.oxygenTimeline);
    expect(after.toSec).toBe(before.toSec); expect(after.fromSec).toBe(before.fromSec);
  });
  it('does not reveal future events: a scheduled decel past the clock never appears, connected or not', () => {
    const c = cfg('order_connection'); const st = connectedState(10, 20);
    const w = buildLearnerWindow(c, 900, { fromSec: 0, toSec: 5000 }, st);
    expect(w.toSec).toBe(900); expect(Math.min(...(w.fhr.filter((v) => v !== null) as number[]))).toBeGreaterThan(110); // the 1200s decel is not there yet
    expect(JSON.stringify(w)).not.toMatch(/future-decel|prolonged|prerequisite|order_connection/);
  });
  it('keeps the connection time and state across a reload, and distrusts a saved state that skips the order', () => {
    const st = store();
    saveFetalState('att', st, connectedState(100, 160));
    expect(loadFetalState('att', st)).toEqual(connectedState(100, 160));
    st.raw.set(fetalKey('att'), JSON.stringify({ prerequisiteAtSec: null, orderAtSec: null, connectedAtSec: 50 }));
    expect(loadFetalState('att', st)).toEqual(emptyFetalState());
    st.raw.set(fetalKey('att'), 'not json'); expect(loadFetalState('att', st)).toEqual(emptyFetalState());
  });
  it('validates the chosen timing', () => {
    expect(validateConfig(cfg('order_connection'))).toEqual([]);
    expect(validateConfig(cfg('nonsense' as never)).join(' ')).toMatch(/when the fetal strip starts/);
  });
});

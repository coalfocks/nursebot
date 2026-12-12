import { describe, expect, it } from 'vitest';
import { DISABLED_META, harnessFetalEvent, metaResponse, parseWindowRequest, validateConfigForSave, windowResponse } from './handlers';
import { defaultConfig } from '../config';
import { defaultOximetry } from '../oximetry';
import { emptyFetalState } from '../fetalConnection';
import type { AuthorConfig } from '../types';

const cfg = (extra: Partial<AuthorConfig> = {}) => defaultConfig({
  stageDurationSec: 1800,
  events: [{ id: 'secret-event', kind: 'prolonged_decel', startSec: 1200, durationSec: 240, amplitudeBpm: 60 }],
  oximetry: { ...defaultOximetry(), orders: [{ id: 'secret-order', atSec: 900, support: { kind: 'device', device: 'non_rebreather', flowLpm: 15, fio2Pct: 90 } }] },
  ...extra,
});

describe('monitoring server handlers', () => {
  it('returns only samples up to the server clock, whatever range the client asks for', () => {
    const w = windowResponse({ enabled: true, config: cfg(), elapsedSec: 300.9 }, { fromSec: 0, toSec: 99999 });
    expect(w.toSec).toBe(300); expect(w.maternal).toHaveLength(301); expect(w.elapsedSec).toBe(300.9);
    const beyond = windowResponse({ enabled: true, config: cfg(), elapsedSec: 300 }, { fromSec: 400, toSec: 900 });
    expect(beyond.maternal).toEqual([]); expect(beyond.fhr).toEqual([]);
  });
  it('never includes the config, events, schedule or future orders in a response', () => {
    const w = windowResponse({ enabled: true, config: cfg(), elapsedSec: 500 }, { fromSec: 0, toSec: 500 });
    const text = JSON.stringify(w);
    expect(text).not.toMatch(/secret-event|secret-order|prolonged|non_rebreather|baselineBpm|seed|stageDurationSec|"events"|"gaps"/);
    expect(JSON.stringify(metaResponse({ enabled: true, config: cfg(), elapsedSec: 5 }))).not.toMatch(/secret|events|seed/);
  });
  it('reports nothing for a disabled or missing config', () => {
    expect(metaResponse({ enabled: false })).toEqual(DISABLED_META);
    const w = windowResponse({ enabled: false }, { fromSec: 0, toSec: 10 });
    expect(w.maternal).toEqual([]); expect(w.spo2).toEqual([]); expect(w.oxygenTimeline).toEqual([]);
  });
  it('gives the fetal strip only from the saved connection time', () => {
    const c = cfg({ fetalStart: 'order_connection' });
    const pending = windowResponse({ enabled: true, config: c, fetalState: emptyFetalState(), elapsedSec: 700 }, { fromSec: 0, toSec: 700 });
    expect(pending.fhr).toEqual([]); expect(pending.fetalConnectedAtSec).toBeNull(); expect(pending.maternal).toHaveLength(701);
    const connected = windowResponse({ enabled: true, config: c, fetalState: { prerequisiteAtSec: null, orderAtSec: 500, connectedAtSec: 600 }, elapsedSec: 700 }, { fromSec: 0, toSec: 700 });
    expect(connected.fetalConnectedAtSec).toBe(600); expect(connected.fhr.slice(0, 600).every((v) => v === null)).toBe(true); expect(connected.fhr[650]).not.toBeNull();
  });
  it('parses window requests strictly and ignores a client-sent clock', () => {
    expect(parseWindowRequest({ fromSec: 1, toSec: 2 })).toEqual({ ok: true, fromSec: 1, toSec: 2 });
    expect(parseWindowRequest({ fromSec: 'x', toSec: 2 }).ok).toBe(false); expect(parseWindowRequest(null).ok).toBe(false); expect(parseWindowRequest({ fromSec: 1 }).ok).toBe(false);
    const p = parseWindowRequest({ fromSec: 0, toSec: 10, nowSec: 99999, elapsedSec: 99999 });
    expect(p).toEqual({ ok: true, fromSec: 0, toSec: 10 });
    expect(windowResponse({ enabled: true, config: cfg(), elapsedSec: 5 }, p as { fromSec: number; toSec: number }).toSec).toBe(5);
  });
  it('validates configs before they are saved', () => {
    expect(validateConfigForSave(cfg())).toEqual([]);
    expect(validateConfigForSave(null)[0]).toMatch(/object/); expect(validateConfigForSave([])[0]).toMatch(/object/);
    expect(validateConfigForSave({ ...cfg(), stageDurationSec: 5 }).join(' ')).toMatch(/Stage length/);
    expect(validateConfigForSave({ version: 1 }).length).toBeGreaterThan(0);
  });
  it('applies harness fetal events in order and reports refusals', () => {
    const c = cfg({ fetalStart: 'prerequisite_order_connection' });
    const early = harnessFetalEvent({ config: c, fetalState: emptyFetalState(), elapsedSec: 20 }, 'connect');
    expect(early.applied).toBe(false);
    const pre = harnessFetalEvent({ config: c, fetalState: emptyFetalState(), elapsedSec: 20 }, 'prerequisite');
    expect(pre.applied).toBe(true); expect(pre.to?.prerequisiteAtSec).toBe(20);
    expect(harnessFetalEvent({ config: c, fetalState: emptyFetalState(), elapsedSec: 5 }, 'bogus' as never).ok).toBe(false);
  });
  it('stops a completed attempt at its completion second and keeps the history', () => {
    const w = windowResponse({ enabled: true, config: cfg(), elapsedSec: 75.4, ended: true }, { fromSec: 0, toSec: 99999 });
    expect(w.ended).toBe(true); expect(w.toSec).toBe(75); expect(w.maternal).toHaveLength(76); expect(w.traceEndedAtSec).toBe(75); expect(w.endReason).toBe('completed');
    const history = windowResponse({ enabled: true, config: cfg(), elapsedSec: 75.4, ended: true }, { fromSec: 10, toSec: 30 });
    expect(history.maternal).toHaveLength(21); expect(history.traceEndedAtSec).toBe(75); // reviewing earlier seconds still works
    const after = windowResponse({ enabled: true, config: cfg(), elapsedSec: 75.4, ended: true }, { fromSec: 100, toSec: 500 });
    expect(after.maternal).toEqual([]); expect(after.fhr).toEqual([]); expect(after.spo2).toEqual([]);
    expect(metaResponse({ enabled: true, config: cfg(), elapsedSec: 75.4, ended: true }).ended).toBe(true);
    expect(windowResponse({ enabled: true, config: cfg(), elapsedSec: 75 }, { fromSec: 0, toSec: 99999 }).ended).toBe(false);
  });
  it('does not blame completion when the stage had already run out', () => {
    const w = windowResponse({ enabled: true, config: cfg({ stageDurationSec: 60 }), elapsedSec: 200, ended: true }, { fromSec: 0, toSec: 99999 });
    expect(w.traceEndedAtSec).toBe(60); expect(w.endReason).toBeUndefined(); expect(w.ended).toBe(true);
  });
  it('takes no fetal harness events once the attempt has ended', () => {
    const c = cfg({ fetalStart: 'order_connection' });
    const r = harnessFetalEvent({ config: c, fetalState: emptyFetalState(), elapsedSec: 70, ended: true }, 'order');
    expect(r.ok).toBe(true); expect(r.applied).toBe(false); expect(r.message).toMatch(/completed/); expect(r.to).toBeUndefined();
  });
});

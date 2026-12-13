import { describe, expect, it } from 'vitest';
import type { VitalSigns } from './types';
import { formatVitalValue, parseVitalInput, selectLatestVitals, sortVitalsLatestFirst } from './vitalSelection';

const vital = (id: string, timestamp: string, extra: Partial<VitalSigns> = {}): VitalSigns => ({
  id,
  patientId: 'synthetic',
  timestamp,
  temperature: 98,
  ...extra,
});

describe('selectLatestVitals', () => {
  it('prefers the active assignment over newer baseline history', () => {
    const selected = selectLatestVitals([
      vital('baseline', '2026-10-16T18:10:00Z', { oxygenSaturation: 95 }),
      vital('attempt', '2026-10-16T17:00:00Z', { assignmentId: 'a', overrideScope: 'assignment', oxygenSaturation: 90 }),
    ], 'a');
    expect(selected?.id).toBe('attempt');
    expect(selected?.oxygenSaturation).toBe(90);
  });

  it('reproduces the Overview bug: correcting t1 must not make it latest (collection time wins over updated_at)', () => {
    const t1 = vital('t1', '2026-12-13T08:00:00Z', { heartRate: 130, createdAt: '2026-12-13T08:00:01Z', updatedAt: '2026-12-13T12:00:00Z' });
    const t2 = vital('t2', '2026-12-13T09:00:00Z', { heartRate: 110, createdAt: '2026-12-13T09:00:01Z', updatedAt: '2026-12-13T09:00:01Z' });
    const t3 = vital('t3', '2026-12-13T10:00:00Z', { heartRate: 92, createdAt: '2026-12-13T10:00:01Z', updatedAt: '2026-12-13T10:00:01Z' });
    // What main's Overview did: rows ordered by updated_at desc, take [0].
    const legacy = [t1, t2, t3].sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
    expect(legacy.id).toBe('t1');
    const selected = selectLatestVitals([t1, t2, t3]);
    expect(selected?.id).toBe('t3');
    expect(selected?.heartRate).toBe(92);
  });

  it('adding an earlier observation does not displace latest; adding a later one does', () => {
    const base = [vital('t2', '2026-12-13T09:00:00Z'), vital('t3', '2026-12-13T10:00:00Z')];
    expect(selectLatestVitals([...base, vital('early', '2026-12-13T07:00:00Z', { createdAt: '2026-12-13T13:00:00Z' })])?.id).toBe('t3');
    expect(selectLatestVitals([...base, vital('late', '2026-12-13T11:00:00Z')])?.id).toBe('late');
  });

  it('breaks collection-time ties deterministically by created_at desc then id desc', () => {
    const ts = '2026-12-13T10:00:00Z';
    const a = vital('a', ts, { createdAt: '2026-12-13T10:00:01Z' });
    const b = vital('b', ts, { createdAt: '2026-12-13T10:00:05Z' });
    expect(selectLatestVitals([a, b])?.id).toBe('b');
    expect(selectLatestVitals([b, a])?.id).toBe('b');
    const x = vital('x', ts);
    const y = vital('y', ts);
    expect(selectLatestVitals([x, y])?.id).toBe('y');
    expect(selectLatestVitals([y, x])?.id).toBe('y');
  });

  it('treats sub-second precision as distinct collection times', () => {
    const a = vital('a', '2026-12-13T10:00:00.123456Z');
    const b = vital('b', '2026-12-13T10:00:00.124Z');
    expect(sortVitalsLatestFirst([a, b]).map((v) => v.id)).toEqual(['b', 'a']);
  });

  it('never leaks another attempt into the active attempt', () => {
    const rows = [
      vital('mine', '2026-12-13T09:00:00Z', { assignmentId: 'active', overrideScope: 'assignment' }),
      vital('earlier-attempt', '2026-12-13T11:00:00Z', { assignmentId: 'completed', overrideScope: 'assignment' }),
      vital('other-learner', '2026-12-13T12:00:00Z', { assignmentId: 'other', overrideScope: 'assignment' }),
    ];
    expect(selectLatestVitals(rows, 'active')?.id).toBe('mine');
  });

  it('falls back to room/baseline rows (never other attempts) when the active attempt has none', () => {
    const rows = [
      vital('room', '2026-12-13T09:00:00Z', { overrideScope: 'room', roomId: 1 }),
      vital('other', '2026-12-13T12:00:00Z', { assignmentId: 'other', overrideScope: 'assignment' }),
    ];
    expect(selectLatestVitals(rows, 'active')?.id).toBe('room');
    expect(selectLatestVitals(rows)?.id).toBe('room');
  });

  it('keeps zero readings on the selected latest row', () => {
    const selected = selectLatestVitals([vital('z', '2026-12-13T10:00:00Z', { pain: 0, oxygenSaturation: 94 })]);
    expect(selected?.pain).toBe(0);
    expect(selected?.oxygenSaturation).toBe(94);
  });
});

describe('zero-safe vital formatting/parsing', () => {
  it('displays 0 as 0 and only missing values as an em dash', () => {
    expect(formatVitalValue(0)).toBe('0');
    expect(formatVitalValue(98.6)).toBe('98.6');
    expect(formatVitalValue(94)).toBe('94');
    expect(formatVitalValue(undefined)).toBe('—');
    expect(formatVitalValue(null)).toBe('—');
    expect(formatVitalValue(Number.NaN)).toBe('—');
  });

  it('parses form input without dropping zero or rounding', () => {
    expect(parseVitalInput('0')).toBe(0);
    expect(parseVitalInput(0)).toBe(0);
    expect(parseVitalInput('98.6')).toBe(98.6);
    expect(parseVitalInput('36.7')).toBe(36.7);
    expect(parseVitalInput('')).toBeUndefined();
    expect(parseVitalInput('  ')).toBeUndefined();
    expect(parseVitalInput(undefined)).toBeUndefined();
    expect(parseVitalInput('abc')).toBeUndefined();
  });
});

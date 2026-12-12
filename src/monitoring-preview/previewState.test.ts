import { describe, expect, it } from 'vitest';
import { STAGE_KEY, migrateLegacy, readStoredStage } from './previewState';
import { createAttemptClock } from '../features/emr/monitoring/clock';
import { defaultConfig } from '../features/emr/monitoring/config';
import { PREVIEW_STAGES } from './fixtures';
import type { AuthorConfig } from '../features/emr/monitoring/types';

const store = (seed: Record<string, string> = {}) => { const m = new Map(Object.entries(seed)); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

describe('preview stage persistence', () => {
  it('opens Stage 1 on a first visit, and the saved stage after a reload', () => {
    expect(readStoredStage(store(), PREVIEW_STAGES)).toBe('stage-1');
    expect(readStoredStage(store({ [STAGE_KEY]: 'stage-3' }), PREVIEW_STAGES)).toBe('stage-3');
  });
  it('ignores a saved stage that no longer exists', () => {
    expect(readStoredStage(store({ [STAGE_KEY]: 'stage-99' }), PREVIEW_STAGES)).toBe('stage-1');
  });
  it('keeps each stage on its own attempt clock across a reload', () => {
    const storage = store(); let t = 5_000_000;
    const s3 = createAttemptClock('preview-attempt-stage-3', storage, () => t); s3.shift(600);
    t += 120_000;
    const s1 = createAttemptClock('preview-attempt-stage-1', storage, () => t);
    t += 60_000;
    const s3Reloaded = createAttemptClock('preview-attempt-stage-3', storage, () => t);
    expect(Math.round(s3Reloaded.elapsedSec())).toBe(780);
    expect(Math.round(s1.elapsedSec())).toBe(60);
  });
  it('migrates configs saved with the old mmHg field names', () => {
    const legacy = defaultConfig({ contractions: { firstStartSec: 1, intervalSec: 200, durationSec: 80, peakMmHg: 70, restingToneMmHg: 12, count: null } as never }) as AuthorConfig;
    const c = migrateLegacy(legacy).contractions!;
    expect(c.peakActivity).toBe(70); expect(c.restingActivity).toBe(12);
    expect(JSON.stringify(c)).not.toMatch(/mmHg/i);
  });
});

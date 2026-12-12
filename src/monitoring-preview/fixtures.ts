import { defaultConfig } from '../features/emr/monitoring/config';
import type { AuthorConfig } from '../features/emr/monitoring/types';

// Synthetic teaching fixtures only. No patient data, nothing from production.
export const PREVIEW_STAGES = [
  { id: 'stage-1', label: 'Stage 1 · Active labor' },
  { id: 'stage-2', label: 'Stage 2 · Pushing' },
  { id: 'stage-3', label: 'Stage 3 · Postpartum (fetal channels off)' },
];

export const FIXTURE_CONFIGS: Record<string, AuthorConfig> = {
  'stage-1': defaultConfig({
    seed: 1101, stageDurationSec: 2400,
    fhr: { baselineBpm: 140, variability: 'moderate' },
    contractions: { firstStartSec: 60, intervalSec: 180, durationSec: 80, peakActivity: 65, restingActivity: 10, count: null },
    events: [
      { id: 's1-acc', kind: 'acceleration', startSec: 20, durationSec: 40, amplitudeBpm: 18 },
      { id: 's1-late1', kind: 'late_decel', startSec: 0, durationSec: 100, amplitudeBpm: 30, contractionIndex: 4 },
      { id: 's1-late2', kind: 'late_decel', startSec: 0, durationSec: 100, amplitudeBpm: 40, contractionIndex: 5 },
      { id: 's1-late3', kind: 'late_decel', startSec: 0, durationSec: 110, amplitudeBpm: 50, contractionIndex: 6 },
    ],
    gaps: [{ id: 's1-gap', channel: 'toco', startSec: 1500, durationSec: 40 }],
  }),
  'stage-2': defaultConfig({
    seed: 2202, stageDurationSec: 1800,
    fhr: { baselineBpm: 150, variability: 'minimal' },
    maternal: { baselineBpm: 104, variabilityBpm: 8 },
    contractions: { firstStartSec: 45, intervalSec: 120, durationSec: 70, peakActivity: 80, restingActivity: 12, count: null },
    events: [
      { id: 's2-var1', kind: 'variable_decel', startSec: 0, durationSec: 60, amplitudeBpm: 60, contractionIndex: 2 },
      { id: 's2-var2', kind: 'variable_decel', startSec: 0, durationSec: 75, amplitudeBpm: 70, contractionIndex: 4 },
      { id: 's2-prolonged', kind: 'prolonged_decel', startSec: 900, durationSec: 240, amplitudeBpm: 60 },
    ],
    gaps: [{ id: 's2-gap', channel: 'fhr', startSec: 600, durationSec: 25 }],
  }),
  'stage-3': defaultConfig({
    seed: 3303, stageDurationSec: 1800, fetalChannelsEnabled: false, contractions: null,
    maternal: { baselineBpm: 92, variabilityBpm: 10 }, events: [],
    gaps: [{ id: 's3-gap', channel: 'maternal', startSec: 420, durationSec: 20 }],
  }),
};

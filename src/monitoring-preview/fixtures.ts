import { defaultConfig } from '../features/emr/monitoring/config';
import type { AuthorConfig } from '../features/emr/monitoring/types';

// Synthetic teaching fixtures only. No patient data, nothing from production.
export const PREVIEW_STAGES = [
  { id: 'stage-1', label: 'Stage 1 · Active labor' },
  { id: 'stage-2', label: 'Stage 2 · Pushing' },
  { id: 'stage-3', label: 'Stage 3 · Postpartum (fetal channels off)' },
  { id: 'stage-4', label: 'Stage 4 · Test: fetal strip after order + connection' },
  { id: 'stage-5', label: 'Stage 5 · Test: fetal strip after prerequisite + order + connection' },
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
    // Generic synthetic oximetry. The order at 16:00 changes nothing; support starts only at the applied change at 18:00,
    // and the saturation only recovers after that. The 4 L/min order at 25:00 is never applied in this stage.
    oximetry: {
      startSpo2: 98, startSupport: { kind: 'room_air' },
      points: [
        { id: 's1-p1', atSec: 600, spo2: 97 }, { id: 's1-p2', atSec: 900, spo2: 93 }, { id: 's1-p3', atSec: 1080, spo2: 92 },
        { id: 's1-p4', atSec: 1320, spo2: 96 }, { id: 's1-p5', atSec: 2000, spo2: 97 },
      ],
      supportChanges: [{ id: 's1-a1', atSec: 1080, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }],
      orders: [
        { id: 's1-o1', atSec: 960, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } },
        { id: 's1-o2', atSec: 1500, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 4, fio2Pct: null } },
      ],
    },
    gaps: [{ id: 's1-gap', channel: 'toco', startSec: 1500, durationSec: 40 }, { id: 's1-spo2-gap', channel: 'spo2', startSec: 1700, durationSec: 35 }],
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
    // Starts with support not documented, then room air is documented, then a face mask with flow and FiO2 both documented.
    oximetry: {
      startSpo2: 96, startSupport: { kind: 'unknown' },
      points: [{ id: 's2-p1', atSec: 400, spo2: 96 }, { id: 's2-p2', atSec: 800, spo2: 91 }, { id: 's2-p3', atSec: 1000, spo2: 95 }, { id: 's2-p4', atSec: 1500, spo2: 97 }],
      supportChanges: [
        { id: 's2-a1', atSec: 300, support: { kind: 'room_air' } },
        { id: 's2-a2', atSec: 840, support: { kind: 'device', device: 'simple_mask', flowLpm: 8, fio2Pct: 40 } },
        { id: 's2-a3', atSec: 1400, support: { kind: 'device', device: 'simple_mask', flowLpm: 6, fio2Pct: null } },
      ],
      orders: [{ id: 's2-o1', atSec: 780, support: { kind: 'device', device: 'simple_mask', flowLpm: 8, fio2Pct: 40 } }],
    },
    gaps: [{ id: 's2-gap', channel: 'fhr', startSec: 600, durationSec: 25 }, { id: 's2-spo2-gap', channel: 'spo2', startSec: 1100, durationSec: 30 }],
  }),
  'stage-3': defaultConfig({
    seed: 3303, stageDurationSec: 1800, fetalChannelsEnabled: false, contractions: null,
    maternal: { baselineBpm: 92, variabilityBpm: 10 }, events: [],
    oximetry: {
      startSpo2: 99, startSupport: { kind: 'room_air' },
      points: [{ id: 's3-p1', atSec: 600, spo2: 98 }, { id: 's3-p2', atSec: 1000, spo2: 94 }, { id: 's3-p3', atSec: 1300, spo2: 97 }],
      supportChanges: [{ id: 's3-a1', atSec: 1150, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 3, fio2Pct: null } }],
      orders: [{ id: 's3-o1', atSec: 1100, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 3, fio2Pct: null } }],
    },
    gaps: [{ id: 's3-gap', channel: 'maternal', startSec: 420, durationSec: 20 }, { id: 's3-spo2-gap', channel: 'spo2', startSec: 1500, durationSec: 25 }],
  }),
  // Test stages for the two conditional fetal start modes. Maternal pulse and SpO2 run from 0:00 and never depend on the connection.
  'stage-4': defaultConfig({
    seed: 4404, stageDurationSec: 1800, fetalStart: 'order_connection',
    fhr: { baselineBpm: 142, variability: 'moderate' },
    contractions: { firstStartSec: 60, intervalSec: 150, durationSec: 75, peakActivity: 70, restingActivity: 10, count: null },
    events: [{ id: 's4-late', kind: 'late_decel', startSec: 0, durationSec: 100, amplitudeBpm: 35, contractionIndex: 6 }],
    oximetry: { startSpo2: 98, startSupport: { kind: 'room_air' }, points: [{ id: 's4-p1', atSec: 600, spo2: 97 }, { id: 's4-p2', atSec: 1500, spo2: 96 }], supportChanges: [], orders: [] },
  }),
  'stage-5': defaultConfig({
    seed: 5505, stageDurationSec: 1800, fetalStart: 'prerequisite_order_connection',
    fhr: { baselineBpm: 148, variability: 'moderate' },
    contractions: { firstStartSec: 60, intervalSec: 150, durationSec: 75, peakActivity: 70, restingActivity: 10, count: null },
    events: [{ id: 's5-var', kind: 'variable_decel', startSec: 0, durationSec: 60, amplitudeBpm: 50, contractionIndex: 7 }],
    oximetry: { startSpo2: 97, startSupport: { kind: 'room_air' }, points: [{ id: 's5-p1', atSec: 900, spo2: 96 }], supportChanges: [], orders: [] },
  }),
};

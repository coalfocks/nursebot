// Fixed synthetic case for the chart data-series identity test (layout changes must not move a single plotted sample).
import { defaultConfig } from './config';
import { sampleStage } from './engine';
import type { AuthorConfig, StageSamples } from './types';

export const FIXTURE_VIEW = { start: 300, end: 900 } as const;
export const fixtureConfig = (): AuthorConfig => defaultConfig({
  seed: 11,
  stageDurationSec: 1800,
  events: [
    { id: 'acc', kind: 'acceleration', startSec: 420, durationSec: 30, amplitudeBpm: 25 },
    { id: 'pro', kind: 'prolonged_decel', startSec: 700, durationSec: 150, amplitudeBpm: 95 },
  ],
  gaps: [{ id: 'g1', channel: 'fhr', startSec: 520, durationSec: 20 }, { id: 'g2', channel: 'spo2', startSec: 610, durationSec: 15 }],
  oximetry: { enabled: true, startSpo2: 97, startSupport: { kind: 'room_air' }, points: [{ id: 'p1', atSec: 500, spo2: 72 }, { id: 'p2', atSec: 800, spo2: 95 }], supportChanges: [{ id: 's1', atSec: 650, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }], orders: [] },
});
export const fixtureWindow = (): StageSamples => ({ ...sampleStage(fixtureConfig(), FIXTURE_VIEW.start, FIXTURE_VIEW.end), fetalConnectedAtSec: 0 });

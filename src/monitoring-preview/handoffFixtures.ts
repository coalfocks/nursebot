import { defaultConfig } from '../features/emr/monitoring/config';
import type { AuthorConfig, OximetryConfig, SupportState } from '../features/emr/monitoring/types';
import type { HandoffPatientConfig, OpeningVitals, StageId, TeamCareEntry } from '../features/emr/handoff/types';

// Placeholders only. No case content, no prompts, nothing from production. Replace through the Super Admin editor.

const care = (id: string, role: string, text: string, minutesBeforeStart: number): TeamCareEntry => ({ id, role, text, minutesBeforeStart });

// Placeholder observation numbers. SpO2 and applied support match where that stage's monitor starts, so the flowsheet and the monitor agree.
const VITAL_NUMBERS: Record<string, [number, number, number, number, number, number]> = {
  'hp1-A': [118, 72, 84, 16, 36.8, 20], 'hp1-B': [122, 74, 88, 18, 36.9, 15], 'hp1-C': [116, 70, 80, 16, 36.7, 10],
  'hp2-A': [120, 76, 86, 16, 36.8, 25], 'hp2-B': [124, 78, 92, 18, 37.0, 15], 'hp2-C': [114, 68, 82, 16, 36.8, 5],
};
const openingVitals = (monitoringStageId: string): OpeningVitals => {
  const [sbp, dbp, hr, rr, tempC, minutesBeforeStart] = VITAL_NUMBERS[monitoringStageId];
  const ox = HANDOFF_MONITORING_CONFIGS[monitoringStageId].oximetry!;
  return { minutesBeforeStart, sbp, dbp, hr, rr, tempC, spo2: ox.startSpo2, support: structuredClone(ox.startSupport) };
};

const stage = (patient: string, id: StageId, care_: TeamCareEntry[], monitoringStageId: string) => ({
  id,
  monitoringStageId,
  authoring: {
    openingNote: `[Placeholder] Opening nursing note for Stage ${id}, synthetic patient ${patient}. Replace with case content.`,
    teamCare: care_,
    openingVitals: openingVitals(monitoringStageId),
  },
});

/** Shown in the test harness only; the learner path never sees these. */
export const HANDOFF_PATIENT_DESCRIPTIONS: Record<string, string> = {
  hp1: 'Maternal-only throughout (A, B and C: fetal channels off)',
  hp2: 'Fetal channels in A and B; maternal-only in C (after delivery)',
};

const mat = (seed: number, baselineBpm: number, extra: Partial<AuthorConfig> = {}) => defaultConfig({
  seed, stageDurationSec: 1200, fetalChannelsEnabled: false, contractions: null, events: [],
  maternal: { baselineBpm, variabilityBpm: 8 }, ...extra,
});
const fetal = (seed: number, baselineBpm: number, extra: Partial<AuthorConfig> = {}) => defaultConfig({
  seed, stageDurationSec: 1200, fetalChannelsEnabled: true, events: [],
  fhr: { baselineBpm, variability: 'moderate' },
  contractions: { firstStartSec: 60, intervalSec: 200, durationSec: 80, peakActivity: 65, restingActivity: 10, count: null },
  maternal: { baselineBpm: 86, variabilityBpm: 6 }, ...extra,
});

// Generic synthetic oximetry for all six stages. Each stage starts exactly where the previous one ended (same SpO2 and the
// same applied support), so continuity across A -> B -> C can be tested. In every stage an order is placed BEFORE the matching
// applied change and the saturation does not move until support is actually applied.
const RA = { kind: 'room_air' } as const;
const NC2 = { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } as const;
const MASK6 = { kind: 'device', device: 'simple_mask', flowLpm: 6, fio2Pct: 40 } as const;
const pts = (stage: string, rows: [number, number][]) => rows.map(([atSec, spo2], i) => ({ id: `${stage}-p${i + 1}`, atSec, spo2 }));
const ox = (stage: string, startSpo2: number, startSupport: SupportState, points: [number, number][], applied: [number, SupportState][] = [], orders: [number, SupportState][] = []): OximetryConfig => ({
  startSpo2, startSupport, points: pts(stage, points),
  supportChanges: applied.map(([atSec, support], i) => ({ id: `${stage}-a${i + 1}`, atSec, support })),
  orders: orders.map(([atSec, support], i) => ({ id: `${stage}-o${i + 1}`, atSec, support })),
});
const gap = (stage: string, startSec: number, durationSec: number) => ({ id: `${stage}-spo2-gap`, channel: 'spo2' as const, startSec, durationSec });

/** Monitoring configs for the six handoff stages. Edited through the same Monitoring authoring page as the others. */
export const HANDOFF_MONITORING_CONFIGS: Record<string, AuthorConfig> = {
  // Patient 1 (maternal-only throughout): room air -> nasal cannula applied in B -> weaned to room air in C.
  'hp1-A': mat(4101, 88, { oximetry: ox('h1a', 98, RA, [[500, 96], [1200, 95]]), gaps: [gap('h1a', 700, 30)] }),
  'hp1-B': mat(4102, 94, { oximetry: ox('h1b', 95, RA, [[400, 94], [520, 93], [900, 97], [1200, 97]], [[560, NC2]], [[480, NC2]]), gaps: [gap('h1b', 1000, 20)] }),
  'hp1-C': mat(4103, 82, { oximetry: ox('h1c', 97, NC2, [[300, 97], [700, 96], [1200, 96]], [[600, RA]], [[300, RA]]), gaps: [gap('h1c', 0, 25)] }),
  // Patient 2 (fetal channels in A and B, maternal-only in C): support not documented at first -> room air -> face mask -> weaned to cannula.
  'hp2-A': fetal(4201, 140, { oximetry: ox('h2a', 97, { kind: 'unknown' }, [[300, 97], [800, 95], [1200, 96]], [[300, RA]]), gaps: [gap('h2a', 900, 30)] }),
  'hp2-B': fetal(4202, 146, { oximetry: ox('h2b', 96, RA, [[600, 94], [760, 91], [1000, 95], [1200, 95]], [[780, MASK6]], [[700, MASK6]]), gaps: [gap('h2b', 400, 20)] }), // pulse oximetry is independent of the fetal channels
  'hp2-C': mat(4203, 90, { oximetry: ox('h2c', 95, MASK6, [[500, 96], [900, 97], [1200, 97]], [[840, NC2]], [[540, NC2]]), gaps: [gap('h2c', 1100, 30)] }), // after delivery: fetal channels off, SpO2 continues
};

export const HANDOFF_PATIENTS: HandoffPatientConfig[] = [
  {
    id: 'hp1',
    learnerLabel: 'Synthetic patient 1',
    stages: [
      stage('1', 'A', [care('p1-a-c1', 'Placeholder team', '[Placeholder] Team care before Stage A (patient 1).', 20)], 'hp1-A'),
      stage('1', 'B', [care('p1-b-c1', 'Placeholder team', '[Placeholder] Earlier team care before Stage B (patient 1).', 45), care('p1-b-c2', 'Placeholder team', '[Placeholder] Later team care before Stage B (patient 1).', 15)], 'hp1-B'),
      stage('1', 'C', [care('p1-c-c1', 'Placeholder team', '[Placeholder] Team care before Stage C (patient 1).', 30)], 'hp1-C'),
    ],
  },
  {
    id: 'hp2',
    learnerLabel: 'Synthetic patient 2',
    stages: [
      stage('2', 'A', [care('p2-a-c1', 'Placeholder team', '[Placeholder] Team care before Stage A (patient 2).', 25)], 'hp2-A'),
      stage('2', 'B', [care('p2-b-c1', 'Placeholder team', '[Placeholder] Team care before Stage B (patient 2).', 40)], 'hp2-B'),
      stage('2', 'C', [care('p2-c-c1', 'Placeholder team', '[Placeholder] Earlier team care before Stage C (patient 2).', 60), care('p2-c-c2', 'Placeholder team', '[Placeholder] Later team care before Stage C (patient 2).', 10)], 'hp2-C'),
    ],
  },
];

export const HANDOFF_MONITORING_STAGES = Object.keys(HANDOFF_MONITORING_CONFIGS).map((id) => ({
  id,
  label: `Handoff ${id.replace('hp', 'patient ').replace('-', ' · stage ')}${HANDOFF_MONITORING_CONFIGS[id].fetalChannelsEnabled ? '' : ' (fetal channels off)'}`,
}));

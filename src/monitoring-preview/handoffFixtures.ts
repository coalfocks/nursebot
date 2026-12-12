import { defaultConfig } from '../features/emr/monitoring/config';
import type { AuthorConfig } from '../features/emr/monitoring/types';
import type { HandoffPatientConfig, StageId, TeamCareEntry } from '../features/emr/handoff/types';

// Placeholders only. No case content, no prompts, nothing from production. Replace through the Super Admin editor.

const care = (id: string, role: string, text: string, minutesBeforeStart: number): TeamCareEntry => ({ id, role, text, minutesBeforeStart });

const stage = (patient: string, id: StageId, care_: TeamCareEntry[], monitoringStageId: string) => ({
  id,
  monitoringStageId,
  authoring: {
    openingNote: `[Placeholder] Opening nursing note for Stage ${id}, synthetic patient ${patient}. Replace with case content.`,
    teamCare: care_,
  },
});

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

/** Monitoring configs for the six handoff stages. Edited through the same Monitoring authoring page as the others. */
export const HANDOFF_MONITORING_CONFIGS: Record<string, AuthorConfig> = {
  'hp1-A': mat(4101, 88),
  'hp1-B': mat(4102, 94, {
    oximetry: { startSpo2: 98, startSupport: { kind: 'room_air' }, points: [{ id: 'h1b-p1', atSec: 500, spo2: 94 }, { id: 'h1b-p2', atSec: 800, spo2: 97 }],
      supportChanges: [{ id: 'h1b-a1', atSec: 560, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }], orders: [{ id: 'h1b-o1', atSec: 520, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }] },
  }),
  'hp1-C': mat(4103, 82),
  'hp2-A': fetal(4201, 140),
  'hp2-B': fetal(4202, 146),
  'hp2-C': mat(4203, 90), // after delivery: fetal channels off
};

export const HANDOFF_MONITORING_STAGES = Object.keys(HANDOFF_MONITORING_CONFIGS).map((id) => ({
  id,
  label: `Handoff ${id.replace('hp', 'patient ').replace('-', ' · stage ')}${HANDOFF_MONITORING_CONFIGS[id].fetalChannelsEnabled ? '' : ' (fetal channels off)'}`,
}));

import type { HandoffPatientConfig, HandoffSource, LearnerStageContent } from './types';
import { STAGE_IDS, type OpeningVitals } from './types';
import { supportProblems } from '../monitoring/oximetry';

/**
 * Stand-in for the server. Production would answer the same two calls from the database after checking the
 * learner's saved progress. Here the check is the same: a stage after progressIndex is refused, not filtered.
 */
export function createLocalHandoffSource(getPatient: () => HandoffPatientConfig, getMonitoring?: (monitoringStageId: string) => unknown): HandoffSource {
  return {
    async getMeta() {
      const p = getPatient();
      return { learnerLabel: p.learnerLabel, stageIds: [...STAGE_IDS] };
    },
    async getStage(index, progressIndex): Promise<LearnerStageContent> {
      if (!Number.isInteger(index) || index < 0 || index >= STAGE_IDS.length) throw new Error('Unknown stage.');
      if (index > progressIndex) throw new Error('This stage has not opened yet.');
      const stage = getPatient().stages[index];
      return {
        stageId: stage.id,
        openingNote: stage.authoring.openingNote,
        teamCare: [...stage.authoring.teamCare].sort((a, b) => b.minutesBeforeStart - a.minutesBeforeStart).map((c) => ({ ...c })),
        openingVitals: stage.authoring.openingVitals ? structuredClone(stage.authoring.openingVitals) : undefined,
        // A copy taken now: this is what the learner's stage keeps, whatever is edited afterwards.
        monitoring: getMonitoring ? structuredClone(getMonitoring(stage.monitoringStageId)) : undefined,
      };
    },
  };
}

const inRange = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
export const MAX_NOTE_CHARS = 2000;
export const MAX_TEAM_CARE_CHARS = 500;
export const MAX_TEAM_CARE_ENTRIES = 10;

const VITAL_LIMITS: [keyof Pick<OpeningVitals, 'sbp' | 'dbp' | 'hr' | 'rr' | 'tempC' | 'spo2'>, string, number, number][] = [
  ['sbp', 'systolic BP', 40, 300], ['dbp', 'diastolic BP', 20, 200], ['hr', 'heart rate', 20, 250], ['rr', 'respiratory rate', 4, 60], ['tempC', 'temperature (°C)', 30, 43], ['spo2', 'SpO₂', 50, 100],
];

/** Problems with one opening observation; blank values are allowed (not recorded). */
export function validateVitals(v: OpeningVitals | undefined, label: string): string[] {
  if (!v) return [];
  const errors: string[] = [];
  if (!inRange(v.minutesBeforeStart, 0, 720)) errors.push(`${label}: minutes before the stage must be a whole number from 0 to 720.`);
  for (const [key, name, lo, hi] of VITAL_LIMITS) {
    const x = v[key];
    if (x != null && !(typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi)) errors.push(`${label}: ${name} must be ${lo} to ${hi}, or left blank if not recorded.`);
  }
  if (v.sbp != null && v.dbp != null && v.dbp >= v.sbp) errors.push(`${label}: diastolic BP must be lower than systolic.`);
  errors.push(...supportProblems(v.support, `${label} support`, true));
  return errors;
}

/** Problems with an authored patient; empty means it can be saved. */
export function validateHandoffPatient(p: HandoffPatientConfig): string[] {
  const errors: string[] = [];
  if (!p.learnerLabel.trim()) errors.push('Patient name shown to learners is required.');
  p.stages.forEach((s) => {
    const label = `Stage ${s.id}`;
    const note = s.authoring.openingNote.trim();
    if (!note) errors.push(`${label}: opening nursing note is required.`);
    if (note.length > MAX_NOTE_CHARS) errors.push(`${label}: opening nursing note must be ${MAX_NOTE_CHARS} characters or fewer.`);
    if (s.authoring.teamCare.length > MAX_TEAM_CARE_ENTRIES) errors.push(`${label}: at most ${MAX_TEAM_CARE_ENTRIES} team care entries.`);
    errors.push(...validateVitals(s.authoring.openingVitals, `${label} opening observation`));
    const ids = new Set<string>();
    s.authoring.teamCare.forEach((c, i) => {
      const l = `${label} team care ${i + 1}`;
      if (ids.has(c.id)) errors.push(`${l}: duplicate id.`);
      ids.add(c.id);
      if (!c.role.trim()) errors.push(`${l}: who gave the care is required.`);
      if (!c.text.trim()) errors.push(`${l}: text is required.`);
      if (c.text.length > MAX_TEAM_CARE_CHARS) errors.push(`${l}: must be ${MAX_TEAM_CARE_CHARS} characters or fewer.`);
      if (!inRange(c.minutesBeforeStart, 0, 720)) errors.push(`${l}: minutes before the stage must be a whole number from 0 to 720.`);
    });
  });
  return errors;
}

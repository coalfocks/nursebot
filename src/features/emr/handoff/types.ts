// A → B → C handoff path. Interface only: every string here is a placeholder supplied by Super Admin inputs.

export const STAGE_IDS = ['A', 'B', 'C'] as const;
export type StageId = (typeof STAGE_IDS)[number];

/** Care given by the team between the previous sign-out and the moment this stage opened. Never a learner action. */
export interface TeamCareEntry {
  id: string;
  /** Who did it, e.g. "Obstetric team". Free text from the author. */
  role: string;
  text: string;
  /** How long before this stage opened it happened. Used only to order and label the entry. */
  minutesBeforeStart: number;
}

/** What a Super Admin writes for one stage. */
export interface StageAuthoring {
  openingNote: string;
  teamCare: TeamCareEntry[];
}

export interface HandoffStageConfig {
  id: StageId;
  /** Id of the monitoring config for this stage (fetal channels on/off lives there). */
  monitoringStageId: string;
  authoring: StageAuthoring;
}

export interface HandoffPatientConfig {
  id: string;
  /** What the learner sees. Neutral on purpose: it must not hint at later stages. */
  learnerLabel: string;
  stages: [HandoffStageConfig, HandoffStageConfig, HandoffStageConfig];
}

/** What the learner is given for a stage that has opened. */
export interface LearnerStageContent {
  stageId: StageId;
  openingNote: string;
  /** Oldest first. */
  teamCare: TeamCareEntry[];
  /**
   * The stage's monitoring settings exactly as they were when the stage opened. Opaque here: only the monitoring tab
   * reads it. Saved with the stage, so editing the monitoring config later never changes a stage that is already open
   * (across reload, history and review). In production this lives server-side with the attempt.
   */
  monitoring?: unknown;
}

/**
 * The learner's only door to stage content. Asking for a stage after `progressIndex` throws, so the learner
 * component cannot read, render or even hold content for stages it has not reached.
 */
export interface HandoffSource {
  getMeta(): Promise<{ learnerLabel: string; stageIds: StageId[] }>;
  getStage(index: number, progressIndex: number): Promise<LearnerStageContent>;
}

/* ---------- learner progress (the only thing that is saved for the learner) ---------- */
export interface LearnerAction { id: string; atSec: number; text: string }
export interface SignOut { text: string; atSec: number; signedAtMs: number }

export interface StageProgress {
  startedAtMs: number;
  /** Content frozen when the stage opened, so later edits never change a stage the learner already has. */
  snapshot: LearnerStageContent | null;
  actions: LearnerAction[];
  signOut: SignOut | null;
}

export interface HandoffState {
  version: 2;
  patientId: string;
  /** Index of the stage the learner is on. Stages after it do not exist in this object. */
  currentIndex: number;
  stages: StageProgress[];
}

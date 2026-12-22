import type { ChartEntry } from './chartHistory';
// Core EMR Types
import type { CodeStatus } from './codeStatus';

export interface Patient {
  id: string;
  schoolId?: string | null;
  roomId?: number | null;
  /** Learner directory: exact released stage attempt, never inferred by shared patient. */
  assignmentId?: string;
  assignmentStatus?: string | null;
  caseVersion?: string | null;
  mrn: string; // Medical Record Number
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  gender: 'Male' | 'Female' | 'Other';
  weightKg?: number;
  courseProfile?: import('../../../lib/coursePatient').CourseProfile;
  encounterDay?: string;
  room?: string;
  /**
   * School directory only: several authorized active rooms link to this chart (e.g. L&D 04 A-C share one chart).
   * `roomId` stays null until the user picks one explicitly; `room` is the combined label meanwhile.
   */
  roomChoices?: Array<{ id: number; label: string }>;
  /**
   * School directory only: the server names several stages for this shared chart but they could not all be verified here
   * (a stage missing, or duplicate labels). No stage is chosen or offered; the value says why.
   */
  roomStagesUnverified?: string;
  service?: string;
  admissionDate?: string;
  attendingPhysician?: string;
  allergies: string[];
  /** Canonical spelling via normalizeCodeStatus; undefined = not documented (never defaulted on read). */
  codeStatus?: CodeStatus;
  deletedAt?: string | null;
  customOverviewSections?: CustomOverviewSection[];
  intakeOutput?: IntakeOutput;
}

export type CustomOverviewSection = {
  id: string;
  title: string;
  type: 'text' | 'image';
  content: string;
};

export type IntakeOutput = {
  intake?: {
    iv?: string;
    oral?: string;
    other?: string;
  };
  output?: {
    urine?: string;
    stool?: string;
    other?: string;
  };
  notes?: string;
};

export type LabOrderSetting = {
  name: string;
  type: 'instant' | 'pending';
  statByDefault?: boolean;
  valueOverride?: string;
  instruction?: string;
};

export interface RoomOrdersConfig {
  labs: LabOrderSetting[];
  notes?: string | null;
}

export interface ClinicalNote {
  id: string;
  patientId: string;
  roomId?: number | null;
  overrideScope?: 'baseline' | 'room' | 'assignment';
  type: 'H&P' | 'Progress' | 'Discharge' | 'Consult' | 'Nurse';
  title: string;
  content: string;
  author: string;
  timestamp?: string;
  signed: boolean;
  openingNurseNote?: boolean;
  duplicatePair?: { nurseId: string; nurseVersion: number; hpId: string; hpVersion: number };
  nurseSource?: { id: string; version: number };
  openingHistory?: ChartEntry[];
  historicalEntry?: ChartEntry;
  openingHistoryAndPhysical?: { revision: string; sourceNoteId?: string };
  recordVersion?: number;
  assignmentId?: string | null;
}

export type OpeningHistoryAndPhysicalDraft =
  | { title: string; content: string }
  | { sourceNoteId: string; sourceRecordVersion: number };

export interface LabResult {
  id: string;
  recordVersion?: number;
  patientId: string;
  assignmentId?: string | null;
  roomId?: number | null;
  overrideScope?: 'baseline' | 'room' | 'assignment';
  testName: string;
  value: string | number;
  valueType?: 'numeric' | 'coded' | 'narrative';
  narrative?: string | null;
  interpretation?: string | null;
  abnormalFlag?: boolean | null;
  specimen?: string | null;
  lifecycleStatus?: 'not_ordered' | 'ordered' | 'collected' | 'pending' | 'resulted' | 'corrected' | 'canceled' | 'rejected';
  unit: string;
  referenceRange: string;
  status: 'Normal' | 'Abnormal' | 'Critical' | 'Pending' | 'Unknown';
  collectionTime?: string;
  resultTime?: string;
  orderedBy: string;
  createdAt?: string;
  deletedAt?: string | null;
  sourceOrderId?: string | null;
  baselineSetId?: string | null;
  openingLab?: boolean;
  /** Original numeric spelling for the grid and chart labels, e.g. 1.00. */
  reportedValue?: string;
  baselineTimeLabel?: string;
  baselineSequence?: number;
  /** Shared authored learner-facing offset for this baseline set; null means legacy offset unknown. */
  baselineRelativeOffsetHours?: number | null;
  /** Legacy per-row authored offset (relative_offset_hours); fallback only when the set offset is missing. */
  relativeOffsetHours?: number | null;
}

export type LabWriteResult =
  | { ok: true }
  | { ok: false; error: string };

export interface VitalSigns {
  id: string;
  patientId: string;
  assignmentId?: string | null;
  roomId?: number | null;
  overrideScope?: 'baseline' | 'room' | 'assignment';
  timestamp: string;
  temperature?: number;
  bloodPressureSystolic?: number;
  bloodPressureDiastolic?: number;
  heartRate?: number;
  respiratoryRate?: number;
  oxygenSaturation?: number;
  pain?: number;
  weight?: number;
  height?: number;
  /** Oxygen delivery device at collection time, stored exactly (e.g. 'Nasal cannula'). */
  oxygenDevice?: string;
  /** Oxygen flow in L/min. 0 is a valid reading, distinct from undefined (not documented). */
  oxygenFlowLpm?: number;
  /** Exact stored temperature (unit as authored; °C when < 50). `temperature` is the °F-normalized read value. */
  temperatureRaw?: number;
  /** Flowsheet: the row this correction replaces (prior value retained on that row). */
  correctsVitalId?: string | null;
  /** Flowsheet edit time (server). Attempts started before it keep the previous value. Undefined = legacy, always effective. */
  effectiveFrom?: string | null;
  editedBy?: string | null;
  version?: number;
  /** Flowsheet row: matches only its own room, never room lineage. */
  flowsheetExactRoom?: boolean;
  /** Client idempotency key of the flowsheet write that created this row (null for legacy rows). */
  clientRequestId?: string | null;
  /** Row creation time (stable across corrections); used only as a tie-break after collection time. */
  createdAt?: string;
  updatedAt?: string;
  deletedAt?: string | null;
}

export interface MedicalOrder {
  stageStop?: boolean;
  id: string;
  patientId: string;
  assignmentId?: string | null;
  roomId?: number | null;
  overrideScope?: 'baseline' | 'room' | 'assignment';
  category: 'Lab' | 'Medication' | 'Imaging' | 'Procedure' | 'Diet' | 'Activity' | 'Consult' | 'Nursing' | 'General';
  orderName: string;
  frequency?: string;
  route?: string;
  dose?: string;
  priority: 'Routine' | 'STAT' | 'Timed';
  status: 'Active' | 'Completed' | 'Discontinued' | 'Pending';
  orderedBy: string;
  orderTime: string;
  scheduledTime?: string;
  instructions?: string;
  deletedAt?: string | null;
  recordVersion?: number;
  labGenerationStatus?: 'not_started' | 'generating' | 'completed' | 'failed';
  labGenerationError?: string | null;
  labGenerationAttemptedAt?: string | null;
}

export type MarCategory = 'scheduled' | 'prn' | 'one_time' | 'infusion';
export type MarStatus = 'Given' | 'Held' | 'Refused' | 'Not given' | 'Started' | 'Rate changed' | 'Stopped' | 'Not documented';

export interface MarAdministrationEvent {
  id: string;
  patientId: string;
  roomId: number;
  assignmentId?: string | null;
  orderId?: string | null;
  caseVersion?: string | null;
  occurrenceKey: string;
  relativeOffsetHours?: number | null;
  administeredAt?: string | null;
  medicationName: string;
  orderedDose?: string | null;
  administeredDose?: string | null;
  unit?: string | null;
  route?: string | null;
  frequency?: string | null;
  category: MarCategory;
  status: MarStatus;
  simulatedClinician?: string | null;
  reason?: string | null;
  prnIndication?: string | null;
  response?: string | null;
  infusionDetails?: Record<string, unknown> | null;
  source: 'authored_scenario' | 'simulation' | 'learner';
  actorLabel?: string | null;
  recordVersion: number;
}

export type MutationConflict<T> = {
  conflict: true;
  current: T;
  expectedVersion: number;
};

export type VersionedMutationResult<T> = T | MutationConflict<T> | null;

export type ImagingImage = {
  id: string;
  url: string;
  annotation?: string;
};

export interface ImagingStudy {
  id: string;
  patientId: string;
  assignmentId?: string | null;
  roomId?: number | null;
  overrideScope?: 'baseline' | 'room' | 'assignment';
  orderName?: string | null;
  studyType: string;
  contrast?: 'with' | 'without' | null;
  priority?: 'Routine' | 'STAT' | 'Timed' | null;
  status?: string | null;
  orderedBy?: string | null;
  orderTime?: string;
  report?: string | null;
  reportGeneratedAt?: string | null;
  images?: ImagingImage[];
  deletedAt?: string | null;
}

export interface ImagingResult {
  id: string;
  patientId: string;
  studyType: string;
  studyDate: string;
  status: 'Scheduled' | 'In Progress' | 'Completed' | 'Cancelled';
  findings?: string;
  impression?: string;
  radiologist?: string;
}

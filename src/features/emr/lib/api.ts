import { openingHistory, inductionOrder, applyStop } from './openingHistory';
import { admissionSeries } from './admissionSeries';
import { dayOneView } from './dayOne';
import { atCaseStart, currentCoursePatient, readProfile } from '../../../lib/coursePatient';
import { projectOpeningLabHistory, readOpeningLabHistory, type OpeningLabSet } from './openingLabHistory';
import { isBaselineLab, MAX_BASELINE_OFFSET_HOURS } from './labSets';
import { parseHistory, parsePair, type ChartEntry } from './chartHistory';
import { releasedStageAttempts, type LearnerStageOptions } from './learnerStages';
import { supabase } from '../../../lib/supabase';
import { resolveAssignmentRoom } from '../../../lib/assignmentBaseline';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../../lib/database.types';
import { isMarPublishRefusal, MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE } from '../../../lib/roles';
import type {
  Patient,
  ClinicalNote,
  LabResult,
  VitalSigns,
  MedicalOrder,
  MarAdministrationEvent,
  ImagingStudy,
  ImagingImage,
  RoomOrdersConfig,
  CustomOverviewSection,
  IntakeOutput,
  LabWriteResult,
  OpeningHistoryAndPhysicalDraft,
  VersionedMutationResult,
} from './types';

import { resolveOverrideScope, scopeMatchesContext, type RoomLineage } from './scope';
import { fetchAdminPatients } from '../../../lib/adminPatients';
import { isRoomLinkInDirectory, type EmrRoomScope } from './emrChartScope';
import { normalizeTemperatureF } from './temperature';
import { LabResultLookupError } from './labGenerationRecovery';
import { OrdersLoadError } from './ordersLoad';
import { normalizeCodeStatus } from './codeStatus';
import { sortVitalsLatestFirst } from './vitalSelection';
import { resolveFlowsheetVitals, type FlowsheetObservation, type FlowsheetValues } from './vitalFlowsheet';
import { mapManualMarPacket, type ManualMarPacket, type ManualMarPacketResult, type ManualMarReadiness } from './manualMar';
import { readAssignmentChainPriorStageContextForAssignment, type AssignmentChainRpcClient } from '../../../../supabase/functions/_shared/assignment-chain';
type ClinicalNoteRow = Database['public']['Tables']['clinical_notes']['Row'];
type ImagingStudyRow = Database['public']['Tables']['imaging_studies']['Row'];
type LabResultRow = Database['public']['Tables']['lab_results']['Row'];
type MedicalOrderRow = Database['public']['Tables']['medical_orders']['Row'];

const deriveScope = resolveOverrideScope;
const DIRECTORY_ID_CHUNK = 100;

type VitalRow = Database['public']['Tables']['vital_signs']['Row'] & {
  oxygen_device?: string | null;
  oxygen_flow_lpm?: number | null;
  corrects_vital_id?: string | null;
  effective_from?: string | null;
  edited_by?: string | null;
  version?: number | null;
  flowsheet_exact_room?: boolean | null;
  client_request_id?: string | null;
};

const optionalNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export const mapVitalRow = (row: VitalRow, fallbackPatientId = ''): VitalSigns => ({
  id: row.id,
  patientId: row.patient_id ?? fallbackPatientId,
  assignmentId: row.assignment_id ?? undefined,
  roomId: row.room_id ?? undefined,
  overrideScope: deriveScope(row.override_scope, row.assignment_id, row.room_id),
  timestamp: row.timestamp,
  temperature: normalizeTemperatureF(optionalNumber(row.temperature)),
  temperatureRaw: optionalNumber(row.temperature),
  bloodPressureSystolic: optionalNumber(row.blood_pressure_systolic),
  bloodPressureDiastolic: optionalNumber(row.blood_pressure_diastolic),
  heartRate: optionalNumber(row.heart_rate),
  respiratoryRate: optionalNumber(row.respiratory_rate),
  oxygenSaturation: optionalNumber(row.oxygen_saturation),
  oxygenDevice: row.oxygen_device ?? undefined,
  oxygenFlowLpm: optionalNumber(row.oxygen_flow_lpm),
  pain: optionalNumber(row.pain),
  weight: optionalNumber(row.weight),
  height: optionalNumber(row.height),
  correctsVitalId: row.corrects_vital_id ?? null,
  effectiveFrom: row.effective_from ?? null,
  editedBy: row.edited_by ?? null,
  version: row.version ?? 1,
  flowsheetExactRoom: Boolean(row.flowsheet_exact_room),
  clientRequestId: row.client_request_id ?? null,
  createdAt: row.created_at ?? undefined,
  updatedAt: row.updated_at ?? undefined,
  deletedAt: row.deleted_at,
});

/** The attempt's Case Start could not be loaded; callers must not show post-start flowsheet edits (fail closed). */
export class AttemptStartUnavailableError extends Error {
  constructor(message = 'Could not load the attempt start time') {
    super(message);
    this.name = 'AttemptStartUnavailableError';
  }
}

/** Reading one chart's vitals failed (not the same as "no vitals"). */
export class FlowsheetReadError extends Error {
  constructor(message = 'Unable to load vitals') {
    super(message);
    this.name = 'FlowsheetReadError';
  }
}

type RequestOptions = { signal?: AbortSignal };
type Abortable<T> = T & { abortSignal?: (signal: AbortSignal) => T };
const withSignal = <T,>(query: T, signal?: AbortSignal): T => {
  const q = query as Abortable<T>;
  return signal && typeof q.abortSignal === 'function' ? q.abortSignal(signal) : query;
};

/** case_started_at of the attempt (null = not started). Throws AttemptStartUnavailableError when it cannot be read. */
const fetchAttemptStartedAt = async (assignmentId: string, signal?: AbortSignal): Promise<string | null> => {
  const { data, error } = await withSignal(
    supabase.from('student_room_assignments').select('case_started_at').eq('id', assignmentId).maybeSingle(),
    signal,
  );
  if (error || !data) {
    console.error('Error fetching attempt start', error ?? 'attempt not found');
    throw new AttemptStartUnavailableError();
  }
  const startedAt = (data as { case_started_at?: string | null }).case_started_at;
  if (startedAt === null) return null;
  if (typeof startedAt !== 'string' || !Number.isFinite(Date.parse(startedAt))) {
    throw new AttemptStartUnavailableError();
  }
  return startedAt;
};

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
// database.types.ts predates these functions; keep the call typed at the boundary instead of widening the client.
const flowsheetRpc = (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<RpcResult> =>
  withSignal(
    (supabase.rpc as unknown as (fn: string, params: Record<string, unknown>) => PromiseLike<RpcResult>)(name, args),
    signal,
  ) as Promise<RpcResult>;

/**
 * ok: the server answered with a row; rowId/rowVersion are exactly what the response carried (null = missing, which the
 * caller must treat as unconfirmed). kind 'error' = outcome UNKNOWN (no response, network/gateway failure, no row): the
 * write may or may not have been recorded. Every other kind is a definite server refusal (nothing was recorded).
 */
export type FlowsheetWriteResult =
  | { ok: true; vital: VitalSigns; rowId: string | null; rowVersion: number | null }
  | { ok: false; kind: 'conflict' | 'forbidden' | 'invalid' | 'rejected' | 'error'; message: string };

// A Postgres SQLSTATE in the error means the statement failed and its transaction rolled back: nothing was recorded.
const isDatabaseErrorCode = (code?: string) => typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);

export const toFlowsheetWriteResult = (
  data: unknown,
  error: { code?: string; message?: string } | null,
): FlowsheetWriteResult => {
  if (error) {
    const message = error.message ?? 'Save failed';
    if (error.code === 'PT409' || /version_conflict/.test(message)) {
      return { ok: false, kind: 'conflict', message: 'Someone else changed this reading. Reload to see the saved value; your draft is kept.' };
    }
    if (/patient_room_mismatch|row_not_in_chart|other_room_row|attempt_room_mismatch/.test(message)) {
      return { ok: false, kind: 'invalid', message: 'This reading does not belong to this patient, room or stage. Reload the chart and try again.' };
    }
    if (error.code === '42501' || /forbidden/.test(message)) return { ok: false, kind: 'forbidden', message: 'Only Super Admin can edit the flowsheet.' };
    if (error.code === '22023' || error.code === '23514') return { ok: false, kind: 'invalid', message };
    if (isDatabaseErrorCode(error.code)) return { ok: false, kind: 'rejected', message };
    return { ok: false, kind: 'error', message };
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || typeof row !== 'object') return { ok: false, kind: 'error', message: 'Save returned no row' };
  const raw = row as VitalRow;
  return {
    ok: true,
    vital: mapVitalRow(raw),
    rowId: typeof raw.id === 'string' && raw.id ? raw.id : null,
    rowVersion: typeof raw.version === 'number' && Number.isInteger(raw.version) ? raw.version : null,
  };
};

const assignmentChainClient: AssignmentChainRpcClient = {
  rpc: async (name, args) => {
    // Keep the adapter optional for lightweight clients/tests that only expose
    // the table API. Production Supabase exposes rpc; older callers should
    // retain the existing baseline-note behavior when it is unavailable.
    if (typeof supabase.rpc !== 'function') {
      return { data: null, error: { code: 'PGRST202', message: `function ${name} is unavailable` } };
    }
    const { data, error } = await supabase.rpc(name, args);
    return { data, error: error ? { code: error.code, message: error.message } : null };
  },
};

const mapOpeningNurseNote = (value: unknown, patientId: string, roomId: number, assignmentId?: string): ClinicalNote | null => {
  if (!value || typeof value !== 'object') return null;
  const note = value as { duplicatePair?: unknown; sourceNurseId?: unknown; sourceNurseVersion?: unknown; history?: unknown; id?: unknown; patientId?: unknown; title?: unknown; content?: unknown };
  if (typeof note.id !== 'string' || note.patientId !== patientId ||
      typeof note.title !== 'string' || typeof note.content !== 'string') return null;
  if (note.duplicatePair !== undefined && (note.sourceNurseId !== undefined || !note.title.trim() || !note.content.trim())) return null;
  if (note.sourceNurseId !== undefined || note.sourceNurseVersion !== undefined) {
    if (typeof note.sourceNurseId !== 'string' || !note.sourceNurseId || typeof note.sourceNurseVersion !== 'number'
      || !Number.isSafeInteger(note.sourceNurseVersion) || note.sourceNurseVersion < 1 || note.content || note.title) return null;
  }
  return {
    id: note.id, patientId, roomId, assignmentId,
    overrideScope: assignmentId ? 'assignment' : 'room',
    title: note.title, content: note.content, type: 'Nurse', author: 'Nurse',
    signed: true, openingNurseNote: true,
    ...(note.duplicatePair !== undefined && { duplicatePair: parsePair(note.duplicatePair) }),
    ...(typeof note.sourceNurseId === 'string' && typeof note.sourceNurseVersion === 'number' && {
      nurseSource: { id: note.sourceNurseId, version: note.sourceNurseVersion },
    }),
    ...(note.history !== undefined && { openingHistory: parseHistory(note.history, typeof note.sourceNurseId === 'string') }),
  };
};

const readOpeningNurseNote = async (patientId: string, roomId?: number | null, assignmentId?: string) => {
  if (!roomId || typeof supabase.rpc !== 'function') return null;
  const response = await supabase.rpc('get_room_opening_nurse_note', {
    p_room_id: roomId, p_patient_id: patientId, ...(assignmentId && { p_assignment_id: assignmentId }),
  });
  if (response?.error?.code === 'PGRST202') return null;
  if (response?.error) throw new Error('Could not load the opening nurse note.');
  if (response?.data == null) return null;
  const note = mapOpeningNurseNote(response.data, patientId, roomId, assignmentId);
  if (!note) throw new Error('Could not verify the opening nurse note.');
  return note;
};

function mapOpeningHistoryAndPhysical(value: unknown, patientId: string, roomId: number, assignmentId?: string): ClinicalNote | null {
  if (!value || typeof value !== 'object') return null;
  const note = value as Record<string, unknown>;
  if (note.patientId !== patientId || typeof note.id !== 'string' || typeof note.revision !== 'string'
      || typeof note.title !== 'string' || typeof note.content !== 'string') return null;
  return {
    id: note.id, patientId, roomId, assignmentId,
    overrideScope: assignmentId ? 'assignment' : 'room',
    type: 'H&P', title: note.title, content: note.content,
    author: typeof note.author === 'string' ? note.author : 'Unknown',
    timestamp: typeof note.timestamp === 'string' ? note.timestamp : undefined,
    signed: note.signed === true,
    recordVersion: typeof note.sourceRecordVersion === 'number' ? note.sourceRecordVersion : undefined,
    openingHistoryAndPhysical: {
      revision: note.revision,
      sourceNoteId: typeof note.sourceNoteId === 'string' ? note.sourceNoteId : undefined,
    },
  };
}

async function readOpeningHistoryAndPhysical(patientId: string, roomId?: number | null, assignmentId?: string) {
  if (!roomId || typeof supabase.rpc !== 'function') return null;
  const response = await supabase.rpc('get_room_opening_history_and_physical', {
    p_room_id: roomId, p_patient_id: patientId, ...(assignmentId && { p_assignment_id: assignmentId }),
  });
  if (response?.error?.code === 'PGRST202') return null;
  if (response?.error) throw new Error('Could not load the opening H&P.');
  if (response?.data == null) return null;
  const note = mapOpeningHistoryAndPhysical(response.data, patientId, roomId, assignmentId);
  if (!note) throw new Error('Could not verify the opening H&P.');
  return note;
}

const getOpeningLabHistory = async (patientId: string, roomId?: number | null, assignmentId?: string) => {
  if (!roomId || typeof supabase.rpc !== 'function') return null;
  const response = await supabase.rpc('get_room_opening_lab_history', {
    p_room_id: roomId, p_patient_id: patientId, ...(assignmentId && { p_assignment_id: assignmentId }),
  });
  // Earlier deployments have no opening history RPC and use the shared baseline.
  if (response?.error?.code === 'PGRST202') return null;
  if (response?.error) throw new Error('Could not load opening lab history.');
  if (response?.data == null) return null;
  const history = readOpeningLabHistory(response.data, patientId);
  if (!history) throw new Error('Could not verify opening lab history.');
  return history;
};

const imagingOrderMatchesStudy = (orderName: string, studyName: string) => {
  const order = orderName.trim().toLowerCase();
  const study = studyName.trim().toLowerCase();
  if (!order || !study) return false;
  if (order === study || order.includes(study) || study.includes(order)) return true;

  const modality = ['mri', 'ct', 'ultrasound', 'echocardiogram', 'echo', 'x-ray', 'xray'].find(
    (term) => order.includes(term) && study.includes(term),
  );
  return Boolean(modality);
};

// The stage sequence of a room (this room, then the room it continues from, ...). `issue` says when the walk could not be
// completed - a room row that could not be read or does not exist, or a sequence that loops back on itself - because the
// earlier stages' records would then be silently missing from the lineage.
const resolveRoomLineage = async (roomId?: number | null, strict = false): Promise<{ lineage: RoomLineage | null; issue: string | null }> => {
  if (!roomId) return { lineage: null, issue: null };
  const visited = new Set<number>();
  const lineage: number[] = [];
  let current: number | null | undefined = roomId;
  let issue: string | null = null;

  while (current && !visited.has(current)) {
    visited.add(current);
    lineage.push(current);
    const { data, error } = await supabase
      .from('rooms')
      .select('continues_from')
      .eq('id', current)
      .maybeSingle();
    if (error) {
      console.error('Error fetching room continuity', error);
      // A partial lineage would silently hide the orders of earlier stages: strict callers treat it as unavailable.
      if (strict) throw new OrdersLoadError('Could not read the room continuity needed to list orders.', error);
      issue = 'a stage of this sequence could not be read';
      break;
    }
    if (!data) {
      issue = 'a stage of this sequence was not found';
      break;
    }
    const next: number | null = data.continues_from;
    if (next !== null && (!Number.isSafeInteger(next) || next <= 0)) {
      issue = 'the previous stage link could not be verified';
      break;
    }
    if (next && visited.has(next)) {
      issue = 'the stage sequence loops back on itself';
      break;
    }
    current = next;
  }

  return { lineage, issue };
};
const getRoomLineage = async (roomId?: number | null, strict = false): Promise<RoomLineage | null> =>
  (await resolveRoomLineage(roomId, strict)).lineage;

const mapPatient = (
  row: Database['public']['Tables']['patients']['Row'],
  roomIdOverride?: number | null,
): Patient => currentCoursePatient({
  courseProfile: readProfile((row as { course_profile?: unknown }).course_profile),
  id: row.id,
  schoolId: row.school_id,
  roomId: roomIdOverride ?? row.room_id,
  mrn: row.mrn,
  firstName: row.first_name,
  lastName: row.last_name,
  dateOfBirth: row.date_of_birth,
  gender: (row.gender as Patient['gender']) ?? 'Other',
  room: roomIdOverride ? String(roomIdOverride) : row.room_id ? String(row.room_id) : row.service ?? undefined,
  service: row.service ?? undefined,
  admissionDate: row.admission_date ?? undefined,
  attendingPhysician: row.attending_physician ?? undefined,
  allergies: row.allergies ?? [],
  codeStatus: normalizeCodeStatus(row.code_status),
  deletedAt: row.deleted_at,
  customOverviewSections:
    (row.custom_overview_sections as { sections?: CustomOverviewSection[] } | null | undefined)?.sections ??
    undefined,
  intakeOutput: (row.intake_output as IntakeOutput | null | undefined) ?? undefined,
  weightKg: row.weight_kg ?? undefined,
});

const mapClinicalNote = (row: ClinicalNoteRow, fallbackPatientId: string): ClinicalNote => {
  const scope = deriveScope(row.override_scope, row.assignment_id, row.room_id);
  return {
    id: row.id,
    patientId: row.patient_id ?? fallbackPatientId,
    assignmentId: row.assignment_id ?? undefined,
    roomId: row.room_id ?? undefined,
    overrideScope: scope,
    type: row.note_type as ClinicalNote['type'],
    title: row.title,
    content: row.content,
    author: row.author ?? 'Unknown',
    timestamp: row.timestamp,
    signed: row.signed ?? false,
    recordVersion: row.record_version,
  };
};

const mapMedicalOrder = (row: MedicalOrderRow, fallbackPatientId = ''): MedicalOrder => {
  const scope = deriveScope(row.override_scope, row.assignment_id, row.room_id);
  return {
    id: row.id,
    patientId: row.patient_id ?? fallbackPatientId,
    assignmentId: row.assignment_id ?? undefined,
    roomId: row.room_id ?? undefined,
    overrideScope: scope,
    category: row.category as MedicalOrder['category'],
    orderName: row.order_name,
    frequency: row.frequency ?? undefined,
    route: row.route ?? undefined,
    dose: row.dose ?? undefined,
    priority: (row.priority as MedicalOrder['priority']) ?? 'Routine',
    status: (row.status as MedicalOrder['status']) ?? 'Active',
    orderedBy: row.ordered_by ?? 'Unknown',
    orderTime: row.order_time ?? new Date().toISOString(),
    scheduledTime: row.scheduled_time ?? undefined,
    instructions: row.instructions ?? undefined,
    deletedAt: row.deleted_at,
    recordVersion: row.record_version,
    labGenerationStatus: (row as MedicalOrderRow & { lab_generation_status?: MedicalOrder['labGenerationStatus'] }).lab_generation_status,
    labGenerationError: (row as MedicalOrderRow & { lab_generation_error?: string | null }).lab_generation_error,
    labGenerationAttemptedAt: (row as MedicalOrderRow & { lab_generation_attempted_at?: string | null }).lab_generation_attempted_at,
  };
};

type MarAdministrationEventRow = {
  id: string;
  patient_id: string;
  room_id: number;
  assignment_id: string | null;
  order_id: string | null;
  case_version: string | null;
  occurrence_key: string;
  relative_offset_hours: number | null;
  administered_at: string | null;
  medication_name: string;
  ordered_dose: string | null;
  administered_dose: string | null;
  unit: string | null;
  route: string | null;
  frequency: string | null;
  category: string;
  status: string;
  simulated_clinician: string | null;
  reason: string | null;
  prn_indication: string | null;
  response: string | null;
  infusion_details: unknown;
  source: string;
  actor_label: string | null;
  record_version: number;
};

const mapMarEvent = (row: MarAdministrationEventRow): MarAdministrationEvent => ({
  id: row.id,
  patientId: row.patient_id,
  roomId: row.room_id,
  assignmentId: row.assignment_id,
  orderId: row.order_id,
  caseVersion: row.case_version,
  occurrenceKey: row.occurrence_key,
  relativeOffsetHours: row.relative_offset_hours,
  administeredAt: row.administered_at,
  medicationName: row.medication_name,
  orderedDose: row.ordered_dose,
  administeredDose: row.administered_dose,
  unit: row.unit,
  route: row.route,
  frequency: row.frequency,
  category: row.category as MarAdministrationEvent['category'],
  status: row.status as MarAdministrationEvent['status'],
  simulatedClinician: row.simulated_clinician,
  reason: row.reason,
  prnIndication: row.prn_indication,
  response: row.response,
  infusionDetails: row.infusion_details && typeof row.infusion_details === 'object'
    ? row.infusion_details as Record<string, unknown>
    : null,
  source: row.source as MarAdministrationEvent['source'],
  actorLabel: row.actor_label,
  recordVersion: row.record_version,
});

type ManualMarRpc = {
  rpc: (name: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
};

const manualMarRpc = (): ManualMarRpc => supabase as unknown as ManualMarRpc;
// Some MAR tables are not in the generated Database yet. Keep the query builder typed.
const marSupabase = supabase as unknown as Pick<SupabaseClient, 'from'>;

/** numeric columns can arrive as strings from PostgREST; keep null/undefined as-is. */
const toOptionalNumber = (value: number | string | null | undefined) => {
  if (value === null || value === undefined) return value;
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

type TimingReceipt = {
  id: string;
  patient_id: string;
  baseline_set_id: string | null;
  baseline_relative_offset_hours: number | string | null;
};

type LegacyPanel = string | {
  resultTime: string | null;
  savedHours: number | null;
  legacyHours: number | null;
};

const writeLabSetTime = async (
  patientId: string, setId: string, hours: number | null, expected: readonly string[], legacyTime?: LegacyPanel,
) => {
  if (hours !== null && (!Number.isInteger(hours) || hours < 0 || hours > MAX_BASELINE_OFFSET_HOURS)) return false;
  const ids = new Set(expected);
  if (!ids.size || ids.has('') || ids.size !== expected.length) return false;
  const complete = (rows: Pick<TimingReceipt, 'id' | 'patient_id'>[] | null) =>
    Boolean(Array.isArray(rows) && rows.length === ids.size && rows.every(r => r != null)
    && new Set(rows.map(r => r.id)).size === ids.size
    && rows.every(r => ids.has(r.id) && r.patient_id === patientId));
  const scoped = (change: boolean) => {
    const table = marSupabase.from('lab_results');
    const query = (change
      ? table.update({ baseline_set_id: setId, baseline_relative_offset_hours: hours })
      : table.select('id,patient_id'))
      .eq('patient_id', patientId).eq('override_scope', 'baseline')
      .is('assignment_id', null).is('room_id', null).is('deleted_at', null);
    const baseline = query.is('source_order_id', null);
    if (legacyTime === undefined) return baseline.eq('baseline_set_id', setId);
    const legacy = baseline.is('baseline_set_id', null);
    if (typeof legacyTime === 'string') return legacy.eq('collection_time', legacyTime);
    let panel = legacy.is('collection_time', null);
    for (const [key, value] of [
      ['result_time', legacyTime.resultTime],
      ['baseline_relative_offset_hours', legacyTime.savedHours],
      ['relative_offset_hours', legacyTime.legacyHours],
    ] as const) {
      panel = value === null ? panel.is(key, null) : panel.eq(key, value);
    }
    return panel;
  };
  // Check membership before relabelling a group and limit the update to reviewed IDs.
  const current = await scoped(false);
  if (current.error || !complete(current.data)) return false;
  const {data, error} = await scoped(true).in('id', expected)
    .select('id,patient_id,baseline_set_id,baseline_relative_offset_hours');
  return !error && complete(data) && data.every((row: TimingReceipt) => {
    if (row.baseline_set_id !== setId) return false;
    // Only a database null confirms a cleared label. Empty strings are not a zero-hour receipt.
    const value = row.baseline_relative_offset_hours;
    if (hours === null) return value === null;
    if (typeof value === 'number') return value === hours;
    return typeof value === 'string' && /^\d+(?:\.0+)?$/.test(value.trim()) && Number(value) === hours;
  });
};

const mapLabResult = (row: LabResultRow, fallbackPatientId: string): LabResult => {
  const valueType = (row.value_type as LabResult['valueType']) ?? (row.value !== null ? 'numeric' : 'coded');
  return {
    id: row.id,
    recordVersion: row.record_version,
    patientId: row.patient_id ?? fallbackPatientId,
    assignmentId: row.assignment_id,
    roomId: row.room_id ?? undefined,
    overrideScope: deriveScope(row.override_scope, row.assignment_id, row.room_id),
    testName: row.test_name,
    value: valueType === 'numeric' ? row.value ?? '' : row.text_value ?? row.narrative ?? '',
    valueType,
    narrative: row.narrative,
    interpretation: row.interpretation,
    abnormalFlag: row.abnormal_flag,
    specimen: row.specimen,
    unit: row.unit ?? '',
    referenceRange: row.reference_range ?? '',
    status: (row.status as LabResult['status']) ?? 'Pending',
    lifecycleStatus: row.lifecycle_status as LabResult['lifecycleStatus'],
    collectionTime: row.collection_time ?? undefined,
    resultTime: row.result_time ?? undefined,
    orderedBy: row.ordered_by ?? 'Unknown',
    createdAt: row.created_at ?? undefined,
    deletedAt: row.deleted_at,
    sourceOrderId: (row as LabResultRow & { source_order_id?: string | null }).source_order_id,
    baselineSetId: (row as LabResultRow & { baseline_set_id?: string | null }).baseline_set_id,
    baselineRelativeOffsetHours: toOptionalNumber((row as LabResultRow & { baseline_relative_offset_hours?: number | string | null }).baseline_relative_offset_hours),
    relativeOffsetHours: toOptionalNumber((row as LabResultRow & { relative_offset_hours?: number | string | null }).relative_offset_hours),
  };
};

const serializeLabValue = (lab: LabResult) => {
  const explicitType = lab.valueType;
  const numericValue = typeof lab.value === 'number' ? lab.value : Number(lab.value);
  const isNumeric = explicitType === 'numeric' || (!explicitType && lab.value !== '' && Number.isFinite(numericValue));
  return {
    value: isNumeric && Number.isFinite(numericValue) ? numericValue : null,
    value_type: explicitType ?? (isNumeric ? 'numeric' : 'coded'),
    text_value: isNumeric ? null : String(lab.value ?? ''),
    narrative: lab.narrative ?? null,
    interpretation: lab.interpretation ?? null,
    abnormal_flag: lab.abnormalFlag ?? null,
    specimen: lab.specimen ?? null,
    lifecycle_status: lab.lifecycleStatus ?? (lab.status === 'Pending' ? 'pending' : 'resulted'),
  };
};

const mapImagingStudy = (row: ImagingStudyRow, fallbackPatientId: string): ImagingStudy => {
  const scope = deriveScope(row.override_scope, row.assignment_id, row.room_id);
  const images = Array.isArray(row.images) ? (row.images as ImagingImage[]) : [];
  return {
    id: row.id,
    patientId: row.patient_id ?? fallbackPatientId,
    assignmentId: row.assignment_id ?? undefined,
    roomId: row.room_id ?? undefined,
    overrideScope: scope,
    orderName: row.order_name ?? undefined,
    studyType: row.study_type,
    contrast: (row.contrast as ImagingStudy['contrast']) ?? undefined,
    priority: (row.priority as ImagingStudy['priority']) ?? undefined,
    status: row.status ?? undefined,
    orderedBy: row.ordered_by ?? undefined,
    orderTime: row.order_time,
    report: row.report ?? undefined,
    reportGeneratedAt: row.report_generated_at ?? undefined,
    images,
    deletedAt: row.deleted_at,
  };
};

export const emrApi = {
  async getRoomContext(roomId: number, assignmentId?: string | null) {
    const { data: room, error } = await supabase
      .from('rooms')
      .select('id, room_number, context, nurse_context, emr_context, expected_diagnosis, expected_treatment, case_goals, difficulty_level, objective, progress_note, completion_hint')
      .eq('id', roomId)
      .maybeSingle();

    if (error || !room) {
      if (error) console.error('Failed to load room context', error);
      return { data: null, error };
    }

    if (!assignmentId) return { data: room, error: null };

    const { data: assignment, error: assignmentError } = await supabase
      .from('student_room_assignments')
      .select('scenario_baseline')
      .eq('id', assignmentId)
      .maybeSingle();

    if (assignmentError) {
      console.error('Failed to load assignment scenario baseline', assignmentError);
      return { data: room, error: null };
    }

    return {
      data: resolveAssignmentRoom(room, assignment?.scenario_baseline),
      error: null,
    };
  },
  async getPatient(patientId: string): Promise<Patient | null> {
    const { data, error } = await supabase
      .from('patients')
      .select('*, room:room_id(id, room_number)')
      .eq('id', patientId)
      .is('deleted_at', null)
      .maybeSingle();

    if (error || !data) {
      if (error) {
        console.error('Error fetching patient', error);
      }
      return null;
    }

    const patient = mapPatient(data as Database['public']['Tables']['patients']['Row']);
    const roomData = (data as { room?: { room_number?: string | null } | null }).room;
    if (roomData?.room_number) {
      patient.room = roomData.room_number;
    }
    return patient;
  },

  async getPatientByRoomId(roomId: number): Promise<Patient | null> {
    const { data, error } = await supabase
      .from('rooms')
      .select('id, room_number, patient_id, patient:patient_id(*)')
      .eq('id', roomId)
      .maybeSingle();

    // A failed join must not substitute an unrelated chart that still points at
    // this room. Only an explicitly unlinked room can use the legacy lookup.
    if (error || !data || data.id !== roomId) return null;
    if (data.patient_id !== null) {
      const row = data.patient as Database['public']['Tables']['patients']['Row'] | null;
      if (!data.patient_id || !row || row.id !== data.patient_id || row.deleted_at != null) return null;
      const patient = mapPatient(row, roomId);
      if (data.room_number) patient.room = data.room_number;
      return patient;
    }
    if (data.patient != null) return null;

    const { data: legacyData, error: legacyError } = await supabase
      .from('patients')
      .select('*')
      .eq('room_id', roomId)
      .is('deleted_at', null)
      .maybeSingle();
    if (legacyError || !legacyData || !legacyData.id || legacyData.room_id !== roomId || legacyData.deleted_at != null) {
      return null;
    }
    return mapPatient(legacyData, roomId);
  },

  async getMarAssignmentContext(
    assignmentId: string,
    actorId: string,
    actorRole: string | null | undefined,
    actorSchoolId: string | null | undefined,
    roomId: number,
    // `onUnconfirmed`: the lookup itself FAILED (assignment or room read error, room not readable) - null then means "could not
    // confirm", not "this is not your assignment". Callers that gate actions on the answer must treat it as unconfirmed.
    options?: { onUnconfirmed?: (reason: string) => void },
  ): Promise<{
    assignmentId: string;
    roomId: number;
    patientId: string;
    schoolId: string;
    status: string | null;
    caseVersion: string | null;
    caseStart?: string | null;
    /** Unlike the demographic fallback, never substitute the assignment creation date. */
    attemptStartedAt?: string;
  } | null> {
    let assignmentQuery = marSupabase
      .from('student_room_assignments')
      .select('id, room_id, student_id, school_id, status, case_key_version, case_started_at, created_at')
      .eq('id', assignmentId)
      .eq('room_id', roomId);
    if (actorRole === 'student' || actorRole === 'test_user') {
      assignmentQuery = assignmentQuery.eq('student_id', actorId);
    } else if (actorRole === 'school_admin') {
      if (!actorSchoolId) return null;
      assignmentQuery = assignmentQuery.eq('school_id', actorSchoolId);
    } else if (actorRole !== 'super_admin') {
      return null;
    }
    const { data: assignment, error: assignmentError } = await assignmentQuery.maybeSingle();
    if (assignmentError) {
      options?.onUnconfirmed?.('the assignment lookup failed');
      return null;
    }
    if (!assignment) return null; // read fine, nothing matches: not this actor's assignment

    const { data: room, error: roomError } = await marSupabase
      .from('rooms')
      .select('id, patient_id, school_id')
      .eq('id', roomId)
      .maybeSingle();
    // Shared stages may have a different primary room school. The assignment's
    // school is the authorized scope; RLS controls whether this actor may read
    // the shared room itself.
    if (roomError || !room?.patient_id) {
      options?.onUnconfirmed?.(roomError ? 'the room lookup failed' : 'the room could not be read');
      return null;
    }

    return {
      assignmentId: assignment.id,
      ...(assignment.case_started_at ? { attemptStartedAt: assignment.case_started_at } : {}),
      ...(assignment.case_started_at || assignment.created_at ? { caseStart: assignment.case_started_at || assignment.created_at } : {}),
      roomId: assignment.room_id,
      patientId: room.patient_id,
      schoolId: assignment.school_id,
      status: assignment.status ?? null,
      caseVersion: typeof assignment.case_key_version === 'string' && assignment.case_key_version.trim()
        ? assignment.case_key_version
        : null,
    };
  },

  async listPatients(): Promise<Patient[]> {
    const { data, error } = await supabase
      .from('patients')
      .select('*, room:room_id(id, room_number)')
      .is('deleted_at', null)
      .order('last_name');

    if (error) {
      console.error('Error fetching patients', error);
      return [];
    }

    return (data ?? []).map((row) => {
      const patient = mapPatient(row);
      const roomData = row.room as { id: number; room_number: string } | null;
      if (roomData?.room_number) {
        patient.room = roomData.room_number;
      }
      return patient;
    });
  },

  /**
   * EMR directory for one school: exactly the server-authorized Admin > Patients list
   * (admin_list_school_patients derives/forces the caller's school on the server), then the chart rows for
   * those ids only. Throws when the directory cannot be loaded: callers must fail closed, never fall back
   * to the unscoped list.
   */
  async listPatientDirectory(schoolId: string): Promise<Patient[]> {
    const rows = await fetchAdminPatients(schoolId);
    const ids = Array.from(new Set(rows.map((r) => r.id).filter(Boolean)));
    const byId = new Map<string, Patient>();
    for (let i = 0; i < ids.length; i += DIRECTORY_ID_CHUNK) {
      const { data, error, count } = await supabase
        .from('patients')
        .select('*', { count: 'exact' })
        .in('id', ids.slice(i, i + DIRECTORY_ID_CHUNK))
        .is('deleted_at', null);
      if (error) throw new Error(error.message || 'Failed to load patients.');
      if (!Array.isArray(data) || (count != null && count !== data.length)) {
        throw new Error('Incomplete patient list. Reload the directory.');
      }
      // The reverse link can be stale, even when no active room is authorized.
      for (const row of data) {
        const patient = mapPatient({ ...row, room_id: null });
        byId.set(patient.id, patient);
      }
    }
    // The room links of a chart come from rooms.patient_id, NOT from patients.room_id (which may be blank, or point at just
    // one stage of a shared chart). The server list names the eligible linking rooms (room_labels); a room counts only if it is
    // also eligible for this school here (active, not reserved/QA, visible, chart in directory). The FULL authorized set is
    // resolved for every chart that has labels:
    //   one label  -> the exact room (when found exactly once);
    //   several    -> explicit stage choices, never a default - but only when every named stage was found exactly once;
    //   otherwise (a stage missing, e.g. only C came back, or two rooms with the same label) the stages are UNVERIFIED:
    //   no stage is chosen or guessed and the chart says so.
    const labelsById = new Map(rows.map((row) => [row.id, new Set(row.room_labels.map((label) => label.trim()).filter(Boolean))]));
    // Only charts the server says have eligible linking rooms need a room lookup.
    const toResolve = ids.filter((id) => byId.has(id) && (labelsById.get(id)?.size ?? 0) > 0);
    if (toResolve.length) {
      const directoryIds = new Set(ids);
      const byLabel = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
      for (let i = 0; i < toResolve.length; i += DIRECTORY_ID_CHUNK) {
        const chunk = toResolve.slice(i, i + DIRECTORY_ID_CHUNK);
        const { data, error, count } = await supabase
          .from('rooms')
          .select('id, room_number, patient_id, school_id, available_school_ids, is_active, school:school_id(name)', { count: 'exact' })
          .in('patient_id', chunk);
        // Fail closed like the rest of the directory: a failed link lookup must not pass as "no room".
        if (error || !Array.isArray(data) || (count != null && count !== data.length)) {
          throw new Error(error?.message || 'Incomplete room links. Reload the directory.');
        }
        const linked = new Map<string, Array<{ id: number; label: string }>>();
        for (const raw of data as unknown as Array<Omit<EmrRoomScope, 'school_name'> & { school?: { name?: string | null } | null }>) {
          const room: EmrRoomScope = {
            id: raw.id,
            room_number: raw.room_number ?? null,
            patient_id: raw.patient_id ?? null,
            school_id: raw.school_id ?? null,
            available_school_ids: raw.available_school_ids ?? null,
            is_active: raw.is_active ?? null,
            school_name: raw.school?.name ?? null,
          };
          const label = (room.room_number ?? '').trim();
          if (!room.patient_id || !label) continue;
          if (!labelsById.get(room.patient_id)?.has(label)) continue; // not named by the server-authorized list
          if (!isRoomLinkInDirectory(room, schoolId, directoryIds)) continue;
          const list = linked.get(room.patient_id) ?? [];
          if (!list.some((choice) => choice.id === room.id)) list.push({ id: room.id, label });
          linked.set(room.patient_id, list);
        }
        for (const patientId of chunk) {
          const patient = byId.get(patientId);
          const expected = labelsById.get(patientId);
          if (!patient || !expected) continue;
          const found = (linked.get(patientId) ?? []).sort((a, b) => byLabel(a.label, b.label));
          const expectedSorted = Array.from(expected).sort(byLabel);
          const duplicated = expectedSorted.filter((label) => found.filter((choice) => choice.label === label).length > 1);
          const missing = expectedSorted.filter((label) => !found.some((choice) => choice.label === label));
          if (expected.size === 1) {
            if (found.length === 1) {
              patient.roomId = found[0].id;
              patient.room = found[0].label;
            } else {
              patient.roomStagesUnverified = duplicated.length
                ? `more than one room is labelled ${duplicated[0]}`
                : `room ${expectedSorted[0]} could not be found`;
              if (duplicated.length || !patient.room) patient.room = expectedSorted[0];
            }
            continue;
          }
          // Shared chart: patients.room_id (maybe just one stage) is never a default.
          patient.roomId = null;
          patient.room = expectedSorted.join(' / ');
          if (!missing.length && !duplicated.length && found.length === expected.size) {
            patient.roomChoices = found;
          } else {
            patient.roomStagesUnverified = duplicated.length
              ? `more than one room is labelled ${duplicated.join(', ')}`
              : `stage${missing.length === 1 ? '' : 's'} ${missing.join(', ')} could not be found`;
          }
        }
      }
    }
    // Directory order (last, first name) and membership come from the server list.
    return ids.map((id) => byId.get(id)).filter((p): p is Patient => Boolean(p));
  },

  /** Room fields needed to authorize a room link, without reading the chart body. Legacy patients.room_id link included. */
  async getRoomScope(roomId: number): Promise<EmrRoomScope | null> {
    if (!Number.isFinite(roomId)) return null;
    const { data, error } = await supabase
      .from('rooms')
      .select('id, room_number, patient_id, school_id, available_school_ids, is_active, school:school_id(name)')
      .eq('id', roomId)
      .maybeSingle();
    if (error || !data) return null;
    const row = data as unknown as Omit<EmrRoomScope, 'school_name'> & { school?: { name?: string | null } | null };
    if (row.id !== roomId || (row.patient_id !== null && !row.patient_id)) return null;
    let patientId = row.patient_id;
    if (patientId === null) {
      const { data: legacy, error: legacyError } = await supabase.from('patients')
        .select('id, room_id').eq('room_id', roomId).is('deleted_at', null).maybeSingle();
      if (legacyError || (legacy && legacy.room_id !== roomId)) return null;
      patientId = legacy?.id ?? null;
    }
    return {
      id: row.id,
      room_number: row.room_number ?? null,
      patient_id: patientId,
      school_id: row.school_id ?? null,
      available_school_ids: row.available_school_ids ?? null,
      is_active: row.is_active ?? null,
      school_name: row.school?.name ?? null,
    };
  },

  async listPatientsForStudent(studentId: string, options: LearnerStageOptions = {}): Promise<Patient[]> {
    const { data, error } = await supabase
      .from('student_room_assignments')
      .select('id, room_id, student_id, school_id, status, created_at, case_started_at, effective_date, window_start, is_sandbox, case_key_version')
      .eq('student_id', studentId)
      .in('status', ['assigned', 'in_progress', 'bedside', 'completed'])
      .order('created_at', { ascending: false });
    if (error || !Array.isArray(data)) throw new Error('Released stage assignments could not be loaded.');
    const released = releasedStageAttempts(data.filter(row => row.student_id === studentId), options);
    if (!released.length) return [];
    // Fetch charts ONLY after selecting released stages. Future assignment metadata
    // must not cause an unreleased patient's chart to be fetched into this browser.
    const { data: rooms, error: roomsError } = await supabase.from('rooms')
      .select('id, room_number, patient:patient_id (*)').in('id', released.map(row => row.room_id));
    if (roomsError || !Array.isArray(rooms)) throw new Error('Released stage charts could not be loaded.');
    // RLS and the owner query authorize rows; only the exact forward room->patient
    // link supplies a stage. Never fall back to patients.room_id or create a retry.
    return released.flatMap(row => {
      const room = rooms.find(room => room.id === row.room_id);
      if (!room?.patient) return [];
      const patient = mapPatient(room.patient as Database['public']['Tables']['patients']['Row'], row.room_id);
      return [{ ...atCaseStart(patient, row.case_started_at, row.created_at), room: room.room_number, assignmentId: row.id,
        assignmentStatus: row.status, caseVersion: row.case_key_version }];
    }).sort((a, b) => (a.room ?? '').localeCompare(b.room ?? '', undefined, { numeric: true }));
  },

  async listClinicalNotes(patientId: string, assignmentId?: string, roomId?: number | null, includeAssignmentChain = true): Promise<ClinicalNote[]> {
    const targetRooms = await getRoomLineage(roomId);
    const { data, error } = await supabase
      .from('clinical_notes')
      .select('*')
      .eq('patient_id', patientId)
      .is('deleted_at', null)
      .order('timestamp', { ascending: false });

    if (error) {
      console.error('Error fetching clinical notes', error);
      return [];
    }

    const notes = (data ?? [])
      .map((row) => mapClinicalNote(row, patientId))
      .filter(
        (note) =>
          !(
            note.assignmentId &&
            note.type === 'Progress' &&
            /^progress note$/i.test(note.title.trim()) &&
            /student/i.test(note.author)
          ),
      )
      .filter((note) =>
        scopeMatchesContext(
          note.overrideScope ?? 'baseline',
          note.roomId ?? null,
          targetRooms,
          note.assignmentId ?? null,
          assignmentId,
        ),
      );

    // The server resolves the chain from the target assignment and returns
    // only completed, gated predecessor snapshots. Missing/unapplied chain
    // schema remains the existing baseline-note behavior.
    const assignmentQuery = assignmentId
      ? supabase
          .from('student_room_assignments')
          .select('id, room_id, student_progress_note, completed_at, updated_at')
          .eq('id', assignmentId)
      : null;
    const assignmentResult = assignmentQuery && typeof assignmentQuery.maybeSingle === 'function'
      ? await assignmentQuery.maybeSingle()
      : { data: null, error: null };
    const progressNote = assignmentResult.data?.student_progress_note?.trim();
    if (assignmentId && progressNote) {
      const projectedId = `progress-note-${assignmentId}`;
      const projected: ClinicalNote = {
        id: projectedId,
        patientId,
        assignmentId,
        roomId: assignmentResult.data.room_id ?? roomId ?? null,
        overrideScope: 'assignment',
        type: 'Progress',
        title: 'Progress Note',
        content: progressNote,
        author: 'Student',
        timestamp: assignmentResult.data.completed_at ?? assignmentResult.data.updated_at ?? undefined,
        signed: true,
      };
      return [projected, ...notes.filter((note) => note.id !== projectedId)];
    }
    if (!assignmentId || !includeAssignmentChain) return notes;
    const priorContext = await readAssignmentChainPriorStageContextForAssignment(assignmentChainClient, { targetAssignmentId: assignmentId });
    if (priorContext.status !== 'ready') return notes;
    const priorNotes: ClinicalNote[] = priorContext.snapshots
      .map((snapshot) => {
        const value = snapshot as {
          sourceAssignmentId?: unknown;
          sourceRoomId?: unknown;
          sourceStage?: unknown;
          authoredCapturedAt?: unknown;
          sourceCompletedAt?: unknown;
          content?: unknown;
        };
        const content = typeof value.content === 'string' ? value.content.trim() : '';
        const sourceStage = typeof value.sourceStage === 'string' ? value.sourceStage : 'prior';
        if (!content || typeof value.sourceAssignmentId !== 'string') return null;
        return {
          id: `assignment-chain:${assignmentId}:${value.sourceAssignmentId}`,
          patientId,
          assignmentId,
          roomId: typeof value.sourceRoomId === 'number' ? value.sourceRoomId : undefined,
          overrideScope: 'assignment',
          type: 'Progress',
          title: `Prior stage ${sourceStage} clinical context`,
          content,
          author: `Prior stage ${sourceStage} (authored case)`,
          timestamp: typeof value.sourceCompletedAt === 'string'
            ? value.sourceCompletedAt
            : typeof value.authoredCapturedAt === 'string' ? value.authoredCapturedAt : new Date(0).toISOString(),
          signed: true,
          recordVersion: 1,
        } satisfies ClinicalNote;
      })
      .filter((note): note is ClinicalNote => Boolean(note));
    return [...notes, ...priorNotes].sort((left, right) =>
      new Date(right.timestamp).getTime() - new Date(left.timestamp).getTime());
  },

  // Chart reader only. Keep case generation on the existing listClinicalNotes inputs.
  async listChartNotes(patientId: string, assignmentId?: string, roomId?: number | null, includeAssignmentChain = true,
    onIncomplete?: () => void,
  ): Promise<ClinicalNote[]> {
    const missing = () => {
      onIncomplete?.();
      return null;
    };
    // A failed chart source must not hide the other independently scoped reads.
    // Keep only the current room if the lineage request fails.
    const result = await resolveRoomLineage(roomId).catch(() => null);
    if (!result || result.issue) onIncomplete?.();
    const targetRooms = !result || result.issue ? (roomId ? [roomId] : null) : result.lineage;
    const [persisted, openingNote, openingHp] = await Promise.all([
      Promise.resolve(supabase.from('clinical_notes').select('*').eq('patient_id', patientId)
        .is('deleted_at', null).order('timestamp', { ascending: false })).catch(missing),
      readOpeningNurseNote(patientId, roomId, assignmentId).catch(missing),
      readOpeningHistoryAndPhysical(patientId, roomId, assignmentId).catch(missing),
    ]);
    const openingNotes = [openingHp, openingNote].filter((note): note is ClinicalNote => note !== null);
    if (persisted?.error) onIncomplete?.();

    const notes = (persisted?.error ? [] : persisted?.data ?? [])
      .filter((row) => row.id !== openingHp?.openingHistoryAndPhysical?.sourceNoteId)
      .map((row) => mapClinicalNote(row, patientId))
      .filter(
        (note) =>
          !(
            note.assignmentId &&
            note.type === 'Progress' &&
            /^progress note$/i.test(note.title.trim()) &&
            /student/i.test(note.author)
          ),
      )
      .filter((note) =>
        scopeMatchesContext(
          note.overrideScope ?? 'baseline',
          note.roomId ?? null,
          targetRooms,
          note.assignmentId ?? null,
          assignmentId,
        ),
      );

    // The server resolves the chain from the target assignment and returns
    // only completed, gated predecessor snapshots. Missing/unapplied chain
    // schema remains the existing baseline-note behavior.
    const assignmentQuery = assignmentId
      ? supabase
          .from('student_room_assignments')
          .select('id, room_id, student_progress_note, completed_at, updated_at')
          .eq('id', assignmentId)
      : null;
    const assignmentResult = assignmentQuery && typeof assignmentQuery.maybeSingle === 'function'
      ? await Promise.resolve(assignmentQuery.maybeSingle()).catch(() => ({ data: null, error: true }))
      : { data: null, error: null };
    const invalidProgress = assignmentResult.error || (assignmentResult.data &&
      (assignmentResult.data.id !== assignmentId || (roomId != null && assignmentResult.data.room_id !== roomId)));
    if (invalidProgress) onIncomplete?.();
    const progressNote = invalidProgress ? undefined : assignmentResult.data?.student_progress_note?.trim();
    const currentNotes: ClinicalNote[] = [];
    if (assignmentId && assignmentResult.data && progressNote) {
      const projectedId = `progress-note-${assignmentId}`;
      const projected: ClinicalNote = {
        id: projectedId,
        patientId,
        assignmentId,
        roomId: assignmentResult.data.room_id ?? roomId ?? null,
        overrideScope: 'assignment',
        type: 'Progress',
        title: 'Progress Note',
        content: progressNote,
        author: 'Student',
        timestamp: assignmentResult.data.completed_at ?? assignmentResult.data.updated_at ?? undefined,
        signed: true,
      };
      currentNotes.push(projected);
    }
    const pinned = [...currentNotes, ...openingNotes];
    const visible = currentNotes.length ? notes.filter(note => note.id !== currentNotes[0].id) : notes;
    if (!assignmentId || !includeAssignmentChain) return [...pinned, ...visible];

    // A learner note must not displace the server-approved predecessor snapshots.
    // Never substitute an unrestricted room lookup if the chain is unavailable.
    const priorContext = await readAssignmentChainPriorStageContextForAssignment(
      assignmentChainClient, { targetAssignmentId: assignmentId },
    ).catch(missing);
    if (priorContext?.status !== 'ready') return [...pinned, ...visible];
    const priorNotes: ClinicalNote[] = priorContext.snapshots
      .map((snapshot): ClinicalNote | null => {
        const value = snapshot as {
          sourceAssignmentId?: unknown;
          sourceRoomId?: unknown;
          sourceStage?: unknown;
          authoredCapturedAt?: unknown;
          sourceCompletedAt?: unknown;
          content?: unknown;
        };
        const content = typeof value.content === 'string' ? value.content.trim() : '';
        const sourceStage = typeof value.sourceStage === 'string' ? value.sourceStage : 'prior';
        if (!content || typeof value.sourceAssignmentId !== 'string') return null;
        return {
          id: `assignment-chain:${assignmentId}:${value.sourceAssignmentId}`,
          patientId,
          assignmentId,
          roomId: typeof value.sourceRoomId === 'number' ? value.sourceRoomId : undefined,
          overrideScope: 'assignment',
          type: 'Progress',
          title: `Prior stage ${sourceStage} clinical context`,
          content,
          author: `Prior stage ${sourceStage} (authored case)`,
          timestamp: typeof value.sourceCompletedAt === 'string'
            ? value.sourceCompletedAt
            : typeof value.authoredCapturedAt === 'string' ? value.authoredCapturedAt : new Date(0).toISOString(),
          signed: true,
          recordVersion: 1,
        } satisfies ClinicalNote;
      })
      .filter((note): note is ClinicalNote => Boolean(note));
    const history = [...visible, ...priorNotes].sort((left, right) =>
      new Date(right.timestamp ?? 0).getTime() - new Date(left.timestamp ?? 0).getTime());
    return [...pinned, ...history];
  },

  async saveRoomOpeningNurseNote(
    roomId: number,
    patientId: string,
    draft: { title: string; content: string; expectedId?: string; history?: ChartEntry[]; nurseSource?: ClinicalNote['nurseSource']; duplicatePair?: ClinicalNote['duplicatePair'] },
  ): Promise<{ status: 'saved'; note: ClinicalNote } | { status: 'conflict' | 'failed' }> {
    const args = { p_room_id: roomId, p_patient_id: patientId, p_title: draft.title, p_content: draft.content };
    const { data, error } = draft.history || draft.nurseSource || draft.duplicatePair
      ? await supabase.rpc('save_room_opening_chart_notes', {
          ...args, p_history: parseHistory(draft.history, Boolean(draft.nurseSource)), p_expected_note_id: draft.expectedId ?? null,
          ...(draft.duplicatePair && {p_duplicate_pair: parsePair(draft.duplicatePair)}),
          ...(draft.nurseSource && {p_nurse_note_id: draft.nurseSource.id, p_nurse_version: draft.nurseSource.version}),
        })
      : await supabase.rpc('save_room_opening_nurse_note', {
          ...args, ...(draft.expectedId && { p_expected_note_id: draft.expectedId }),
        });
    if (error) return { status: error.code === '40001' ? 'conflict' : 'failed' };
    const note = mapOpeningNurseNote(data, patientId, roomId);
    return note ? { status: 'saved', note } : { status: 'failed' };
  },

  async publishOpeningHistoryAndPhysical(
    roomId: number,
    patientId: string,
    draft: OpeningHistoryAndPhysicalDraft,
    expectedRevision?: string,
  ): Promise<{ status: 'saved'; note: ClinicalNote } | { status: 'conflict' | 'failed' }> {
    const fields = 'sourceNoteId' in draft
      ? { p_source_note_id: draft.sourceNoteId, p_source_record_version: draft.sourceRecordVersion }
      : { p_title: draft.title, p_content: draft.content };
    const { data, error } = await supabase.rpc('publish_room_opening_history_and_physical', {
      p_room_id: roomId, p_patient_id: patientId, p_expected_revision: expectedRevision, ...fields,
    });
    if (error) return { status: error.code === '40001' ? 'conflict' : 'failed' };
    const note = mapOpeningHistoryAndPhysical(data, patientId, roomId);
    return note ? { status: 'saved', note } : { status: 'failed' };
  },

  async addClinicalNote(note: ClinicalNote): Promise<ClinicalNote | null> {
    const overrideScope = deriveScope(note.overrideScope, note.assignmentId, note.roomId);
    const payload = {
      patient_id: note.patientId,
      assignment_id: note.assignmentId ?? null,
      room_id: note.roomId ?? null,
      override_scope: overrideScope,
      note_type: note.type,
      title: note.title,
      content: note.content,
      author: note.author,
      timestamp: note.timestamp,
      signed: note.signed,
    };
    const cleanPayload = Object.fromEntries(
      Object.entries(payload).filter(([, value]) => value !== undefined),
    );
    const { data, error } = await supabase.from('clinical_notes').insert(cleanPayload).select('*').maybeSingle();

    if (error) {
      console.error('Error inserting clinical note', error);
      return null;
    }
    return data ? mapClinicalNote(data, note.patientId) : null;
  },

  async updateClinicalNote(
    noteId: string,
    updates: Partial<Pick<ClinicalNote, 'title' | 'content' | 'type' | 'signed'>>,
    expectedVersion?: number,
  ): Promise<VersionedMutationResult<ClinicalNote>> {
    const payload = {
      title: updates.title,
      content: updates.content,
      note_type: updates.type,
      signed: updates.signed,
    };
    const cleanPayload = Object.fromEntries(
      Object.entries(payload).filter(([, value]) => value !== undefined),
    );
    let query = supabase
      .from('clinical_notes')
      .update(cleanPayload)
      .eq('id', noteId);
    if (expectedVersion !== undefined) query = query.eq('record_version', expectedVersion);
    const { data, error } = await query.select('*').maybeSingle();

    if (error) {
      console.error('Error updating clinical note', error);
      return null;
    }
    if (!data) {
      if (expectedVersion === undefined) return null;
      const { data: current, error: currentError } = await supabase
        .from('clinical_notes')
        .select('*')
        .eq('id', noteId)
        .maybeSingle();
      if (currentError || !current) return null;
      return { conflict: true, current: mapClinicalNote(current, current.patient_id ?? ''), expectedVersion };
    }

    return mapClinicalNote(data, data.patient_id ?? '');
  },

  async deleteClinicalNote(noteId: string, patientId?: string): Promise<void> {
    if (!noteId) {
      console.error('Missing clinical note id for delete.');
      return;
    }
    let query = supabase
      .from('clinical_notes')
      .update({ deleted_at: new Date().toISOString() })
      .eq('id', noteId);
    if (patientId) {
      query = query.eq('patient_id', patientId);
    }
    const { error } = await query;

    if (error) {
      console.error('Error deleting clinical note', error);
    }
  },

  async listLabResults(patientId: string, assignmentId?: string, roomId?: number | null, onReadError?: () => void): Promise<LabResult[]> {
    const { lineage: targetRooms, issue } = await resolveRoomLineage(roomId).catch(error => {
      if (!onReadError) throw error;
      return { lineage: roomId ? [roomId] : null, issue: 'Room history unavailable' };
    });
    const queries = [
      supabase
        .from('lab_results')
        .select('*')
        .eq('patient_id', patientId)
        .is('assignment_id', null)
        .is('room_id', null)
        .is('deleted_at', null),
    ];

    if (targetRooms?.length) {
      queries.push(
        supabase
          .from('lab_results')
          .select('*')
          .eq('patient_id', patientId)
          .in('room_id', targetRooms)
          .is('assignment_id', null)
          .is('deleted_at', null),
      );
    }

    if (assignmentId) {
      queries.push(
        supabase
          .from('lab_results')
          .select('*')
          .eq('patient_id', patientId)
          .eq('assignment_id', assignmentId)
          .is('deleted_at', null),
      );
    }

    const [queriesByScope, opening] = await Promise.all([
      Promise.allSettled(queries),
      getOpeningLabHistory(patientId, roomId, assignmentId).then(
        (history) => ({ history, failed: false }),
        () => ({ history: null, failed: true }),
      ),
    ]);
    // Retain independent results, but never offer a partial chart as a complete editing source.
    const results = queriesByScope.flatMap(response => {
      if (response.status === 'rejected') {
        if (!onReadError) throw response.reason;
        return [];
      }
      return !response.value.error && Array.isArray(response.value.data) ? [response.value] : [];
    });
    if (issue || results.length !== queries.length || opening.failed) onReadError?.();

    const labs = results
      .flatMap(({ data }) => data ?? [])
      .map((row) => mapLabResult(row, patientId))
      .filter((lab) =>
        scopeMatchesContext(
          lab.overrideScope ?? 'baseline',
          lab.roomId ?? null,
          targetRooms,
          lab.assignmentId ?? null,
          assignmentId,
        ),
      )
      .sort((a, b) => {
        const aTime = new Date(a.collectionTime ?? a.resultTime ?? 0).getTime();
        const bTime = new Date(b.collectionTime ?? b.resultTime ?? 0).getTime();
        return bTime - aTime;
      });
    if (opening.failed) return labs.filter((lab) => !isBaselineLab(lab));
    if (!opening.history) return labs;
    return [...projectOpeningLabHistory(opening.history), ...labs.filter((lab) => !isBaselineLab(lab))];
  },

  getOpeningLabHistory,

  async saveOpeningLabHistory(patientId: string, roomId: number, sets: OpeningLabSet[], expectedRevision?: string) {
    const { data, error } = await supabase.rpc('save_room_opening_lab_history', {
      p_room_id: roomId, p_patient_id: patientId, p_sets: sets,
      ...(expectedRevision && { p_expected_revision: expectedRevision }),
    });
    if (error) return { history: null, error: error.code === '40001'
      ? 'This lab history changed. Reopen the chart and review the saved sets.'
      : error.message };
    const history = readOpeningLabHistory(data, patientId);
    return { history, error: history ? null : 'The server did not return the saved lab history.' };
  },

  async addLabResults(labs: LabResult[], roomId?: number | null): Promise<LabWriteResult> {
    if (!labs.length) return { ok: true };
    
    // Check if all labs are baseline scope (no assignment, no room)
    const allBaseline = labs.every((lab) => {
      const scope = deriveScope(lab.overrideScope, lab.assignmentId, lab.roomId ?? roomId ?? null);
      return scope === 'baseline';
    });

    if (allBaseline) {
      const patientId = labs[0].patientId;
      const { data: existingLabs, error: existingError } = await supabase
        .from('lab_results')
        .select('id, test_name, collection_time, result_time, baseline_set_id, baseline_relative_offset_hours')
        .eq('patient_id', patientId)
        .eq('override_scope', 'baseline')
        .is('assignment_id', null)
        .is('room_id', null)
        .is('deleted_at', null);

      if (existingError) {
        console.error('Error fetching baseline labs', existingError);
        return { ok: false, error: existingError.message };
      }

      const baselineSetId = labs[0].baselineSetId ?? null;
      const existingForSet = (existingLabs ?? []).filter((lab) =>
        (lab.baseline_set_id ?? null) === baselineSetId,
      );
      const baselineTimestamp = labs[0].collectionTime ?? labs[0].resultTime ?? '2000-01-01T00:00:00.000Z';
      const existingByTest = new Map(existingForSet.map((lab) => [lab.test_name, lab]));

      const updates = labs
        .map((lab) => {
          const existing = existingByTest.get(lab.testName);
          if (!existing) return null;
          return {
            id: existing.id,
            payload: {
              patient_id: lab.patientId,
              assignment_id: null,
              room_id: null,
              override_scope: 'baseline' as const,
              test_name: lab.testName,
              ...serializeLabValue(lab),
              unit: lab.unit,
              reference_range: lab.referenceRange,
              status: lab.status,
              collection_time: lab.collectionTime ?? baselineTimestamp,
              result_time: lab.resultTime ?? lab.collectionTime ?? baselineTimestamp,
              ordered_by: lab.orderedBy,
              baseline_set_id: baselineSetId,
              baseline_relative_offset_hours: lab.baselineRelativeOffsetHours ?? null,
            },
          };
        })
        .filter((entry) => entry !== null);

      const inserts = labs
        .filter((lab) => !existingByTest.has(lab.testName))
        .map((lab) => ({
          patient_id: lab.patientId,
          assignment_id: null,
          room_id: null,
          override_scope: 'baseline' as const,
          test_name: lab.testName,
          ...serializeLabValue(lab),
          unit: lab.unit,
          reference_range: lab.referenceRange,
          status: lab.status,
          collection_time: lab.collectionTime ?? baselineTimestamp,
          result_time: lab.resultTime ?? lab.collectionTime ?? baselineTimestamp,
          ordered_by: lab.orderedBy,
          source_order_id: null,
          baseline_set_id: baselineSetId,
          baseline_relative_offset_hours: lab.baselineRelativeOffsetHours ?? null,
        }));

      if (updates.length) {
        const updateResults = await Promise.all(
          updates.map((update) =>
            supabase
              .from('lab_results')
              .update(update.payload)
              .eq('id', update.id),
          ),
        );
        const updateError = updateResults.find(({ error }) => error)?.error;
        if (updateError) {
          console.error('Error updating baseline lab', updateError);
          return { ok: false, error: updateError.message };
        }
      }

      if (inserts.length) {
        const { error: insertError } = await supabase.from('lab_results').insert(inserts);
        if (insertError) {
          console.error('Error inserting baseline labs', insertError);
          return { ok: false, error: insertError.message };
        }
      }
      return { ok: true };
    }

    // Insert new entries for each non-baseline run to preserve multiple runs.
    const payload = labs.map((lab) => ({
      patient_id: lab.patientId,
      assignment_id: lab.assignmentId ?? null,
      room_id: lab.roomId ?? roomId ?? null,
      override_scope: deriveScope(lab.overrideScope, lab.assignmentId, lab.roomId ?? roomId ?? null),
      test_name: lab.testName,
      ...serializeLabValue(lab),
      unit: lab.unit,
      reference_range: lab.referenceRange,
      status: lab.status,
      collection_time: lab.collectionTime,
      result_time: lab.resultTime,
      ordered_by: lab.orderedBy,
      source_order_id: lab.sourceOrderId ?? null,
    }));
    const { error } = await supabase.from('lab_results').insert(payload);
    if (error) {
      console.error('Error inserting labs', error);
      return { ok: false, error: error.message };
    }
    return { ok: true };
  },

  async updateBaselineSetRelativeOffset(
    patientId: string, baselineSetId: string, offsetHours: number | null, expectedIds: string[],
  ): Promise<boolean> {
    return writeLabSetTime(patientId, baselineSetId, offsetHours, expectedIds);
  },

  async assignLegacyBaselineSet(
    patientId: string, collectionTime: LegacyPanel, offsetHours: number | null, expectedIds: string[],
  ): Promise<string | null> {
    const setId = crypto.randomUUID();
    return await writeLabSetTime(patientId, setId, offsetHours, expectedIds, collectionTime) ? setId : null;
  },

  async updateLabResult(
    labId: string,
    updates: Partial<Pick<LabResult, 'testName' | 'value' | 'valueType' | 'unit' | 'referenceRange' | 'status' | 'collectionTime' | 'resultTime' | 'interpretation' | 'abnormalFlag' | 'specimen' | 'lifecycleStatus'>>,
    expectedVersion?: number,
  ): Promise<VersionedMutationResult<LabResult>> {
    const valuePatch = updates.value === undefined
      ? {}
      : serializeLabValue({
          id: labId,
          patientId: '',
          testName: updates.testName ?? '',
          value: updates.value,
          valueType: updates.valueType,
          unit: updates.unit ?? '',
          referenceRange: updates.referenceRange ?? '',
          status: updates.status ?? 'Pending',
          collectionTime: updates.collectionTime ?? new Date().toISOString(),
          orderedBy: '',
        });
    let query = supabase
      .from('lab_results')
      .update({
        test_name: updates.testName,
        ...valuePatch,
        unit: updates.unit,
        reference_range: updates.referenceRange,
        status: updates.status,
        collection_time: updates.collectionTime,
        result_time: updates.resultTime,
        interpretation: updates.interpretation,
        abnormal_flag: updates.abnormalFlag,
        specimen: updates.specimen,
        lifecycle_status: updates.lifecycleStatus,
      })
      .eq('id', labId);
    if (expectedVersion !== undefined) query = query.eq('record_version', expectedVersion);
    const { data, error } = await query.select('*').maybeSingle();
    if (error) {
      console.error('Error updating lab result', error);
      return null;
    }
    if (!data) {
      if (expectedVersion === undefined) return null;
      const { data: current, error: currentError } = await supabase
        .from('lab_results')
        .select('*')
        .eq('id', labId)
        .maybeSingle();
      if (currentError || !current) return null;
      return { conflict: true, current: mapLabResult(current, current.patient_id ?? ''), expectedVersion };
    }
    return mapLabResult(data, data.patient_id ?? '');
  },

  async listVitals(patientId: string, assignmentId?: string, roomId?: number | null): Promise<VitalSigns[]> {
    try {
      const observations = await emrApi.listFlowsheetVitals(patientId, assignmentId, roomId);
      return sortVitalsLatestFirst(observations);
    } catch (error) {
      // Fail closed (no readings) rather than showing rows whose attempt cutoff could not be applied.
      console.error('Error fetching vitals', error);
      return [];
    }
  },

  /**
   * Vitals for one view, ascending by collection time: scope (baseline/room lineage/attempt), exact-room flowsheet rows,
   * prospective filter against the attempt's Case Start, and correction heads (with retained previous values).
   */
  async listFlowsheetVitals(
    patientId: string,
    assignmentId?: string,
    roomId?: number | null,
    options: RequestOptions = {},
  ): Promise<FlowsheetObservation[]> {
    const { signal } = options;
    // A partial sequence may omit the only charted weight. Let the view retry
    // instead of treating an incomplete read as permission to use the record.
    const { lineage: targetRooms, issue } = await resolveRoomLineage(roomId);
    if (issue) throw new FlowsheetReadError('Could not verify the case stages for these vitals.');
    // Attempt views read through the server-side attempt cutoff (own attempt only; rows effective after Case Start are
    // never returned, unknown start fails closed). The client filter below is applied again as defence in depth.
    const [{ data, error }, attemptStartedAt] = await Promise.all([
      assignmentId
        ? flowsheetRpc(
            'emr_vitals_flowsheet_attempt_rows',
            { p_assignment_id: assignmentId, p_patient_id: patientId, p_room_id: roomId ?? null },
            signal,
          )
        : withSignal(
            supabase
              .from('vital_signs')
              .select('*')
              .eq('patient_id', patientId)
              .is('deleted_at', null)
              // Latest = collection time, never edit time (a correction must not reorder history).
              .order('timestamp', { ascending: false })
              .order('created_at', { ascending: false }),
            signal,
          ),
      assignmentId ? fetchAttemptStartedAt(assignmentId, signal) : Promise.resolve(null),
    ]);

    if (error) {
      console.error('Error fetching vitals', error);
      throw new FlowsheetReadError(error.message ?? 'Unable to load vitals');
    }

    if (!Array.isArray(data) || data.some(row =>
      !row || typeof row.id !== 'string' || !row.id || row.patient_id !== patientId ||
      typeof row.timestamp !== 'string' || !Number.isFinite(Date.parse(row.timestamp))
    )) {
      throw new FlowsheetReadError('Could not verify the vitals for this patient.');
    }
    const rows = data.map(row => mapVitalRow(row as VitalRow, patientId));
    const scoped = rows.filter((vital) =>
      scopeMatchesContext(
        vital.overrideScope ?? 'baseline',
        vital.roomId ?? null,
        targetRooms,
        vital.assignmentId ?? null,
        assignmentId,
      ),
    );
    // Predecessors stay resolvable for readback even when they are out of scope for this view.
    const scopedIds = new Set(scoped.map((row) => row.id));
    const predecessors = rows.filter((row) => !scopedIds.has(row.id));
    const resolved = resolveFlowsheetVitals([...scoped, ...predecessors], { roomId: roomId ?? null, assignmentId, attemptStartedAt });
    const heads = resolved.filter((row) => scopedIds.has(row.id));
    if (roomId === 34 && assignmentId && attemptStartedAt) {
      const series = admissionSeries(heads, roomId);
      if (series === heads) return heads;
      const { data, error: lookupError } = await flowsheetRpc('emr_admission_display_enabled', {
        p_patient: patientId, p_assignment: assignmentId, p_sources: heads.map(row => row.id),
      }, signal);
      return !lookupError && data === true ? series : heads;
    }
    if (roomId !== 57 || !assignmentId) return heads;
    const compact = dayOneView(heads, roomId);
    if (compact === heads) return heads;
    const { data: enabled, error: unavailable } = await flowsheetRpc('emr_day_one_display_enabled',
      { p_patient: patientId, p_assignment: assignmentId }, signal);
    return !unavailable && enabled === true ? compact : heads;
  },

  async admissionDisplay(patientId: string, sourceIds: string[], enable = false) {
    const { data, error } = await flowsheetRpc('emr_admission_display_enabled', {
      p_patient: patientId, p_sources: sourceIds, p_enable: enable,
    });
    if (error || typeof data !== 'boolean') throw new Error('Admission series could not be verified.');
    return data;
  },

  async dayOneDisplay(patientId: string, enable = false) {
    const { data, error } = await flowsheetRpc('emr_day_one_display_enabled', { p_patient:patientId, p_enable:enable });
    if (error || typeof data !== 'boolean') throw new Error('Day-one view could not be verified.');
    return data;
  },

  async spaceRoutineHistory(patientId: string, roomId: number, rows: FlowsheetObservation[], signal: AbortSignal) {
    const { data, error } = await flowsheetRpc('emr_vitals_routine_history', {
      p_patient_id: patientId, p_room_id: roomId,
      p_snapshot: rows.map(({ id, version, timestamp }) => ({ id, version: version ?? 1, timestamp })),
    }, signal);
    if (error?.code === 'PGRST202') throw new Error('Timing changes are not available on this server yet.');
    if (error?.code === 'PT409') throw new Error('The chart changed. Review the latest history before trying again.');
    if (error || typeof data !== 'number') throw new Error('Timing change unconfirmed. Reload the chart to verify.');
    return data;
  },

  /** Super Admin: correct one reading in one exact room (audited new version; the original row is kept). */
  async correctFlowsheetVital(
    input: { vitalId: string; patientId: string; roomId: number; baseVersion: number; values: FlowsheetValues; clientRequestId?: string },
    options: RequestOptions = {},
  ): Promise<FlowsheetWriteResult> {
    const { data, error } = await flowsheetRpc(
      'emr_vitals_flowsheet_correct',
      {
        p_vital_id: input.vitalId,
        p_patient_id: input.patientId,
        p_room_id: input.roomId,
        p_base_version: input.baseVersion,
        p_values: input.values,
        p_client_request_id: input.clientRequestId ?? null,
      },
      options.signal,
    );
    return toFlowsheetWriteResult(data, error);
  },

  /** Super Admin: add a new observation (new collection time) to one exact room. Distinct from a correction. */
  async addFlowsheetObservation(
    input: { roomId: number; patientId: string; collectedAt: string; values: FlowsheetValues; clientRequestId?: string },
    options: RequestOptions = {},
  ): Promise<FlowsheetWriteResult> {
    const { data, error } = await flowsheetRpc(
      'emr_vitals_flowsheet_add',
      {
        p_room_id: input.roomId,
        p_patient_id: input.patientId,
        p_collected_at: input.collectedAt,
        p_values: input.values,
        p_client_request_id: input.clientRequestId ?? null,
      },
      options.signal,
    );
    return toFlowsheetWriteResult(data, error);
  },

  async addVitals(vitals: VitalSigns[], roomId?: number | null): Promise<void> {
    if (!vitals.length) return;
    
    // Check if all vitals are baseline scope (no assignment, no room)
    const allBaseline = vitals.every((vital) => {
      const scope = deriveScope(vital.overrideScope, vital.assignmentId, vital.roomId ?? roomId ?? null);
      return scope === 'baseline';
    });

    // If all vitals are baseline, update latest for single saves or insert for generated runs
    if (allBaseline && vitals.length > 0) {
      const patientId = vitals[0].patientId;
      const baselinePayload = vitals.map((vital) => ({
        patient_id: vital.patientId,
        assignment_id: null,
        room_id: null,
        override_scope: 'baseline' as const,
        timestamp: vital.timestamp ?? new Date().toISOString(),
        temperature: vital.temperature,
        blood_pressure_systolic: vital.bloodPressureSystolic,
        blood_pressure_diastolic: vital.bloodPressureDiastolic,
        heart_rate: vital.heartRate,
        respiratory_rate: vital.respiratoryRate,
        oxygen_saturation: vital.oxygenSaturation,
        pain: vital.pain,
        weight: vital.weight,
        height: vital.height,
      }));

      if (vitals.length > 1) {
        const { error } = await supabase.from('vital_signs').insert(baselinePayload);
        if (error) {
          console.error('Error inserting baseline vitals', error);
        }
        return;
      }

      // Fetch latest baseline vital for this patient
      const { data: existingVitals } = await supabase
        .from('vital_signs')
        .select('id, timestamp')
        .eq('patient_id', patientId)
        .eq('override_scope', 'baseline')
        .is('assignment_id', null)
        .is('room_id', null)
        .is('deleted_at', null)
        .order('timestamp', { ascending: false })
        .limit(1);

      const baselineTimestamp =
        vitals[0].timestamp ?? existingVitals?.[0]?.timestamp ?? new Date().toISOString();

      const vitalData = {
        ...baselinePayload[0],
        timestamp: baselineTimestamp,
      };

      if (existingVitals && existingVitals.length > 0) {
        const { error } = await supabase
          .from('vital_signs')
          .update(vitalData)
          .eq('id', existingVitals[0].id);
        if (error) {
          console.error('Error updating baseline vital', error);
        }
      } else {
        const { error } = await supabase.from('vital_signs').insert(vitalData);
        if (error) {
          console.error('Error inserting baseline vital', error);
        }
      }
    } else {
      // For non-baseline vitals (room/assignment scoped), insert as new entries
      const payload = vitals.map((v) => ({
        patient_id: v.patientId,
        assignment_id: v.assignmentId ?? null,
        room_id: v.roomId ?? roomId ?? null,
        override_scope: deriveScope(v.overrideScope, v.assignmentId, v.roomId ?? roomId ?? null),
        timestamp: v.timestamp,
        temperature: v.temperature,
        blood_pressure_systolic: v.bloodPressureSystolic,
        blood_pressure_diastolic: v.bloodPressureDiastolic,
        heart_rate: v.heartRate,
        respiratory_rate: v.respiratoryRate,
        oxygen_saturation: v.oxygenSaturation,
        pain: v.pain,
        weight: v.weight,
        height: v.height,
      }));
      const { error } = await supabase.from('vital_signs').insert(payload);
      if (error) {
        console.error('Error inserting vitals', error);
      }
    }
  },

  async updateVitalRow(
    vitalId: string,
    updates: Partial<Pick<VitalSigns, 'temperature' | 'bloodPressureSystolic' | 'bloodPressureDiastolic' | 'heartRate' | 'respiratoryRate' | 'oxygenSaturation' | 'pain' | 'weight' | 'height'>>,
  ): Promise<VitalSigns | null> {
    const payload: Record<string, number | undefined> = {
      temperature: updates.temperature,
      blood_pressure_systolic: updates.bloodPressureSystolic,
      blood_pressure_diastolic: updates.bloodPressureDiastolic,
      heart_rate: updates.heartRate,
      respiratory_rate: updates.respiratoryRate,
      oxygen_saturation: updates.oxygenSaturation,
      pain: updates.pain,
      weight: updates.weight,
      height: updates.height,
    };
    Object.keys(payload).forEach((key) => payload[key] === undefined && delete payload[key]);
    if (!Object.keys(payload).length) return null;
    const { data, error } = await supabase
      .from('vital_signs')
      .update(payload)
      .eq('id', vitalId)
      .select('*')
      .maybeSingle();
    if (error || !data) {
      console.error('Error updating vital sign', error);
      return null;
    }
    return {
      id: data.id,
      patientId: data.patient_id ?? '',
      assignmentId: data.assignment_id ?? undefined,
      roomId: data.room_id ?? undefined,
      overrideScope: deriveScope(data.override_scope, data.assignment_id, data.room_id),
      timestamp: data.timestamp,
      temperature: normalizeTemperatureF(data.temperature),
      bloodPressureSystolic: data.blood_pressure_systolic ?? undefined,
      bloodPressureDiastolic: data.blood_pressure_diastolic ?? undefined,
      heartRate: data.heart_rate ?? undefined,
      respiratoryRate: data.respiratory_rate ?? undefined,
      oxygenSaturation: data.oxygen_saturation ?? undefined,
      pain: data.pain ?? undefined,
      weight: data.weight ?? undefined,
      height: data.height ?? undefined,
    };
  },

  // With `onError` the caller is told when the list is UNAVAILABLE (query error, null/non-array data, or a room-continuity
  // read that failed so earlier stages might be missing): it must then not treat the returned [] as "no orders".
  // Without `onError` the historical lenient behavior is unchanged for the other callers.
  // `onIncomplete` (optional) is told when the list is returned but earlier stages of a multi-stage sequence could not be fully
  // read (a missing stage row, a loop): the orders of those stages may be absent, so the caller must flag the history.
  async listOrders(
    patientId: string,
    assignmentId?: string,
    roomId?: number | null,
    onError?: (message: string) => void,
    onIncomplete?: (reason: string) => void,
  ): Promise<MedicalOrder[]> {
    const unavailable = 'Unable to load saved medical orders. Refresh the chart and try again.';
    let targetRooms: RoomLineage | null;
    try {
      const resolved = await resolveRoomLineage(roomId, Boolean(onError));
      targetRooms = resolved.lineage;
      if (resolved.issue) onIncomplete?.(resolved.issue);
    } catch (lineageError) {
      console.error('Error fetching order room continuity', lineageError);
      onError?.(unavailable);
      return [];
    }
    const { data, error } = await supabase
      .from('medical_orders')
      .select('*')
      .eq('patient_id', patientId)
      .is('deleted_at', null)
      .order('order_time', { ascending: false });

    if (error || (onError && !Array.isArray(data))) {
      console.error('Error fetching orders', error);
      onError?.(unavailable);
      return [];
    }

    const orders = (data ?? [])
      .map((row) => {
        return mapMedicalOrder(row, patientId);
      })
      .filter((order) =>
        scopeMatchesContext(
          order.overrideScope ?? 'baseline',
          order.roomId ?? null,
          targetRooms,
          order.assignmentId ?? null,
          assignmentId,
        ),
      );
    if (roomId === 41 && orders.some(o => inductionOrder(o, patientId))) {
      try {
        return applyStop(orders, patientId, roomId, await openingHistory(roomId,patientId,assignmentId));
      } catch {
        onError?.('The stage order status could not be verified.');
        return orders.filter(o => !inductionOrder(o, patientId));
      }
    }
    return orders;
  },

  async listMarEvents(
    patientId: string,
    assignmentId?: string,
    roomId?: number | null,
    caseVersion?: string | null,
    onError?: (message: string) => void,
  ): Promise<MarAdministrationEvent[]> {
    const targetRooms = await getRoomLineage(roomId);
    let query = marSupabase
      .from('mar_administration_events')
      .select('*', { count: 'exact' })
      .eq('patient_id', patientId)
      .is('deleted_at', null);
    if (assignmentId) query = query.eq('assignment_id', assignmentId);
    else query = query.is('assignment_id', null);
    if (caseVersion) query = query.eq('case_version', caseVersion);
    if (targetRooms?.length) query = query.in('room_id', targetRooms);
    const { data, error, count } = await query
      .order('relative_offset_hours', { ascending: true })
      .order('administered_at', { ascending: true });
    if (error || !Array.isArray(data) || count !== data.length) {
      if (error) console.error('Error fetching MAR history', error);
      onError?.('Unable to load MAR history. Refresh the chart and try again.');
      return [];
    }
    return data.map((row: MarAdministrationEventRow) => mapMarEvent(row)).filter((event: MarAdministrationEvent) => {
      if (!roomId) return event.assignmentId === (assignmentId ?? null);
      return (targetRooms ?? [roomId]).includes(event.roomId) && event.assignmentId === (assignmentId ?? null);
    });
  },

  async getMarBaselineVersion(assignmentId: string): Promise<{ caseVersion: string; contentHash: string } | null> {
    const { data, error } = await marSupabase
      .from('mar_assignment_baseline_versions')
      .select('case_version, content_hash')
      .eq('assignment_id', assignmentId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error || !data) return null;
    return { caseVersion: data.case_version, contentHash: data.content_hash };
  },

  async getMarReadiness(): Promise<boolean> {
    const { data, error } = await manualMarRpc().rpc('get_mar_readiness');
    if (error) return false;
    return Boolean((data as { ready?: boolean } | null)?.ready);
  },

  async getManualMarReadiness(): Promise<ManualMarReadiness> {
    const { data, error } = await manualMarRpc().rpc('get_manual_mar_readiness');
    if (error) return { available: false, ready: false, error: error.message };
    const value = data as { available?: boolean; ready?: boolean; schemaVersion?: number } | null;
    return {
      available: value?.available === true,
      ready: value?.ready === true,
      schemaVersion: value?.schemaVersion,
    };
  },

  async getMarAssignmentReader(assignmentId: string): Promise<{ reader: 'manual' | 'automatic' | 'unavailable'; caseVersion: string | null; error?: string }> {
    const { data, error } = await manualMarRpc().rpc('get_mar_assignment_reader', { p_assignment_id: assignmentId });
    if (error) return { reader: 'unavailable', caseVersion: null, error: error.message };
    const value = data as { reader?: unknown; caseVersion?: unknown } | null;
    const reader = value?.reader === 'manual' || value?.reader === 'automatic' ? value.reader : 'unavailable';
    return { reader, caseVersion: typeof value?.caseVersion === 'string' ? value.caseVersion : null };
  },

  async readManualMarPacket(
    patientId: string,
    roomId: number,
    assignmentId: string | null,
    caseVersion: string,
  ): Promise<ManualMarPacketResult> {
    const { data, error } = await manualMarRpc().rpc('get_manual_mar_packet', {
      p_patient_id: patientId,
      p_room_id: roomId,
      p_assignment_id: assignmentId,
      p_case_version: caseVersion,
    });
    if (error) return { status: 'unavailable', packet: null, error: error.message };
    if (data === null || data === undefined) return { status: 'empty', packet: null };
    try {
      const packet = mapManualMarPacket(data);
      return packet ? { status: 'ready', packet } : { status: 'error', packet: null, error: 'MANUAL_MAR_PACKET_INVALID' };
    } catch (packetError) {
      return { status: 'error', packet: null, error: packetError instanceof Error ? packetError.message : 'MANUAL_MAR_PACKET_INVALID' };
    }
  },

  async saveManualMarPacket(
    packet: Pick<ManualMarPacket, 'patientId' | 'roomId' | 'caseVersion' | 'revision' | 'events'>,
    requestId = crypto.randomUUID(),
  ): Promise<{ ok: true; revision: number } | { ok: false; error: string }> {
    const { data, error } = await manualMarRpc().rpc('save_manual_mar_packet', {
      p_request_id: requestId,
      p_patient_id: packet.patientId,
      p_room_id: packet.roomId,
      p_case_version: packet.caseVersion,
      p_expected_revision: packet.revision,
      p_events: packet.events.map((event) => ({
        id: event.id,
        occurrenceKey: event.occurrenceKey,
        relativeOffsetHours: event.relativeOffsetHours,
        administeredAt: event.administeredAt,
        medicationName: event.medicationName,
        orderedDose: event.orderedDose,
        administeredDose: event.administeredDose,
        unit: event.unit,
        route: event.route,
        frequency: event.frequency,
        category: event.category,
        status: event.status,
        simulatedClinician: event.simulatedClinician,
        reason: event.reason,
        prnIndication: event.prnIndication,
        response: event.response,
        infusionDetails: event.infusionDetails,
        source: event.source,
        actorLabel: event.actorLabel,
        orderId: null,
      })),
    });
    if (error) return { ok: false, error: isMarPublishRefusal(error.message, error.code) ? MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE : error.message };
    const revision = Number((data as { revision?: number } | null)?.revision);
    return { ok: true, revision: Number.isFinite(revision) ? revision : packet.revision + 1 };
  },

  async saveMarHistory(
    patientId: string,
    roomId: number,
    assignmentId: string | null,
    caseVersion: string | null,
    expectedRevision: number,
    events: MarAdministrationEvent[],
    requestId = crypto.randomUUID(),
  ): Promise<{ ok: true; revision: number } | { ok: false; error: string }> {
    const { data, error } = await manualMarRpc().rpc('save_mar_history_atomic', {
      p_request_id: requestId,
      p_patient_id: patientId,
      p_room_id: roomId,
      p_assignment_id: assignmentId,
      p_case_version: caseVersion,
      p_expected_revision: expectedRevision,
      p_events: events.map((event) => ({
        id: event.id,
        orderId: event.orderId,
        caseVersion: event.caseVersion ?? caseVersion,
        occurrenceKey: event.occurrenceKey,
        relativeOffsetHours: event.relativeOffsetHours,
        administeredAt: event.administeredAt,
        medicationName: event.medicationName,
        orderedDose: event.orderedDose,
        administeredDose: event.administeredDose,
        unit: event.unit,
        route: event.route,
        frequency: event.frequency,
        category: event.category,
        status: event.status,
        simulatedClinician: event.simulatedClinician,
        reason: event.reason,
        prnIndication: event.prnIndication,
        response: event.response,
        infusionDetails: event.infusionDetails,
        source: event.source,
        actorLabel: event.actorLabel,
      })),
    });
    if (error) {
      console.error('Error saving MAR history', error);
      return { ok: false, error: error.message.includes('MAR_REVISION_CONFLICT')
        ? 'MAR changed in another window. Reload the preview before saving.'
        : error.message };
    }
    const revision = Number((data as { revision?: number } | null)?.revision);
    return { ok: true, revision: Number.isFinite(revision) ? revision : expectedRevision + 1 };
  },

  /**
   * Creates revision 1 of the room's manual MAR packet from the baseline MAR
   * history already saved at `expectedHistoryRevision`, then publishes it.
   * The server reads the saved history (never client state) and is idempotent
   * for the same request ID and for an identical existing first packet.
   */
  async publishManualMarPacketFromHistory(
    roomId: number,
    expectedHistoryRevision: number,
    caseVersion: string,
    requestId: string = crypto.randomUUID(),
  ): Promise<{ ok: true; revision: number; caseVersion: string; reused: boolean } | { ok: false; error: string }> {
    const { data, error } = await manualMarRpc().rpc('publish_manual_mar_packet_from_history', {
      p_request_id: requestId,
      p_room_id: roomId,
      p_expected_history_revision: expectedHistoryRevision,
      p_case_version: caseVersion,
    });
    if (error) return { ok: false, error: isMarPublishRefusal(error.message, error.code) ? MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE : error.message };
    const value = data as { revision?: unknown; caseVersion?: unknown; reused?: unknown } | null;
    const revision = Number(value?.revision);
    return {
      ok: true,
      revision: Number.isFinite(revision) ? revision : 1,
      caseVersion: typeof value?.caseVersion === 'string' ? value.caseVersion : caseVersion,
      reused: value?.reused === true,
    };
  },

  async getMarHistoryRevision(patientId: string, roomId: number, assignmentId: string | null): Promise<number> {
    const { data, error } = await manualMarRpc().rpc('get_mar_history_revision', {
      p_patient_id: patientId,
      p_room_id: roomId,
      p_assignment_id: assignmentId,
    });
    const revision = Number(data ?? 0);
    if (error || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('The saved MAR revision could not be verified.');
    }
    return revision;
  },

  async addOrder(order: MedicalOrder, roomId?: number | null): Promise<MedicalOrder | null> {
    const overrideScope = deriveScope(order.overrideScope, order.assignmentId, order.roomId ?? roomId ?? null);
    // Legacy ordered_by is a display/actor-role label, not an immutable audit
    // identity. Capture a learner label only from the authenticated owner of
    // this assignment; a chart's attending name is not the placing learner.
    let orderedBy: string | null = order.orderedBy || null;
    if (overrideScope === 'assignment' && order.assignmentId) {
      orderedBy = null;
      try {
        const { data: auth, error: authError } = await supabase.auth.getUser();
        if (!authError && auth.user) {
          const { data: profile, error: profileError } = await supabase.from('profiles')
            .select('role').eq('id', auth.user.id).maybeSingle();
          if (!profileError && (profile?.role === 'student' || profile?.role === 'test_user')) {
            const { data: assignment, error: assignmentError } = await supabase.from('student_room_assignments')
              .select('student_id').eq('id', order.assignmentId).maybeSingle();
            if (!assignmentError && assignment?.student_id === auth.user.id) orderedBy = 'Student';
          } else if (!profileError && (profile?.role === 'school_admin' || profile?.role === 'super_admin')) {
            // Preserve existing administrator/authored-order display semantics.
            orderedBy = order.orderedBy || null;
          }
        }
      } catch (error) {
        console.error('Could not capture order actor label', error);
      }
    }
    const { data, error } = await supabase.from('medical_orders').insert({
      patient_id: order.patientId,
      assignment_id: order.assignmentId ?? null,
      room_id: order.roomId ?? roomId ?? null,
      override_scope: overrideScope,
      category: order.category,
      order_name: order.orderName,
      frequency: order.frequency,
      route: order.route,
      dose: order.dose,
      priority: order.priority,
      status: order.status,
      ordered_by: orderedBy,
      order_time: order.orderTime,
      scheduled_time: order.scheduledTime,
      instructions: order.instructions,
    }).select('*').maybeSingle();
    if (error) {
      console.error('Error inserting order', error);
      return null;
    }
    return data ? mapMedicalOrder(data, order.patientId) : null;
  },

  // Returns false when the write fails so callers can tell a stuck order from a saved one.
  async updateLabGenerationState(orderId: string, state: Pick<MedicalOrder, 'labGenerationStatus' | 'labGenerationError' | 'labGenerationAttemptedAt'>): Promise<boolean> {
    const client = marSupabase;
    // An update that matches ZERO rows (wrong id, row hidden by RLS) reports no error, so success is only claimed when
    // exactly this order's row comes back carrying the status that was requested.
    const { data, error } = await client.from('medical_orders').update({
      lab_generation_status: state.labGenerationStatus,
      lab_generation_error: state.labGenerationError ?? null,
      lab_generation_attempted_at: state.labGenerationAttemptedAt ?? new Date().toISOString(),
    }).eq('id', orderId).select('id, lab_generation_status');
    if (error) {
      console.error('Error updating lab generation state', error);
      return false;
    }
    const saved = (Array.isArray(data) ? data : []) as Array<{ id?: string; lab_generation_status?: string | null }>;
    if (saved.length !== 1 || saved[0].id !== orderId || (state.labGenerationStatus !== undefined && saved[0].lab_generation_status !== state.labGenerationStatus)) {
      console.error('Lab generation state update was not confirmed', { orderId, requested: state.labGenerationStatus, returnedRows: saved.length });
      return false;
    }
    return true;
  },

  // Results of exactly one order. Rejects with LabResultLookupError when the read fails (never resolves [] for an
  // unknown outcome): callers must not generate a panel unless a successful read confirmed there is none.
  async listLabResultsForOrder(orderId: string): Promise<LabResult[]> {
    const client = marSupabase;
    let response: { data: LabResultRow[] | null; error: { message?: string; code?: string } | null; status?: number };
    try {
      response = await client.from('lab_results').select('*').eq('source_order_id', orderId).is('deleted_at', null);
    } catch (error) {
      throw new LabResultLookupError(`Could not read lab results for order ${orderId}.`, error);
    }
    const { data, error, status } = response;
    if (error || !Array.isArray(data)) {
      throw new LabResultLookupError(
        `Could not read lab results for order ${orderId}${error?.code ? ` (${error.code})` : status ? ` (HTTP ${status})` : ''}.`,
        error,
      );
    }
    return data.map((row: LabResultRow) => mapLabResult(row, row.patient_id ?? ''));
  },

  async updateOrder(
    orderId: string,
    updates: Partial<MedicalOrder>,
    expectedVersion?: number,
  ): Promise<VersionedMutationResult<MedicalOrder>> {
    let query = supabase
      .from('medical_orders')
      .update({
        order_name: updates.orderName,
        frequency: updates.frequency,
        route: updates.route,
        dose: updates.dose,
        priority: updates.priority,
        status: updates.status,
        instructions: updates.instructions,
        ordered_by: updates.orderedBy,
      })
      .eq('id', orderId);
    if (expectedVersion !== undefined) query = query.eq('record_version', expectedVersion);
    const { error, data } = await query.select('*').maybeSingle();

    if (error) {
      console.error('Error updating order', error);
      return null;
    }
    if (!data) {
      if (expectedVersion === undefined) return null;
      const { data: current, error: currentError } = await supabase
        .from('medical_orders')
        .select('*')
        .eq('id', orderId)
        .maybeSingle();
      if (currentError || !current) return null;
      return { conflict: true, current: mapMedicalOrder(current), expectedVersion };
    }

    return mapMedicalOrder(data);
  },

  async deleteOrder(orderId: string): Promise<void> {
    const { error } = await supabase
      .from('medical_orders')
      .update({ deleted_at: new Date().toISOString(), status: 'Discontinued' })
      .eq('id', orderId);
    if (error) {
      console.error('Error deleting order', error);
    }
  },

  async listImagingStudies(
    patientId: string,
    assignmentId?: string,
    roomId?: number | null,
  ): Promise<ImagingStudy[]> {
    const targetRooms = await getRoomLineage(roomId);
    const [{ data, error }, placedOrdersResult] = await Promise.all([
      supabase
        .from('imaging_studies')
        .select('*')
        .eq('patient_id', patientId)
        .is('deleted_at', null)
        .order('order_time', { ascending: false }),
      assignmentId
        ? supabase
            .from('medical_orders')
            .select('order_name, assignment_id, room_id, override_scope, status')
            .eq('patient_id', patientId)
            .eq('category', 'Imaging')
            .is('deleted_at', null)
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (error) {
      console.error('Error fetching imaging studies', error);
      return [];
    }
    if (placedOrdersResult.error) {
      console.error('Error fetching imaging orders for result gating', placedOrdersResult.error);
      return [];
    }

    const placedOrderNames = (placedOrdersResult.data ?? [])
      .filter((order) =>
        scopeMatchesContext(
          deriveScope(order.override_scope, order.assignment_id, order.room_id),
          order.room_id,
          targetRooms,
          order.assignment_id,
          assignmentId,
        ),
      )
      .map((order) => order.order_name);

    return (data ?? [])
      .map((row) => mapImagingStudy(row, patientId))
      .filter((study) =>
        scopeMatchesContext(
          study.overrideScope ?? 'baseline',
          study.roomId ?? null,
          targetRooms,
          study.assignmentId ?? null,
          assignmentId,
        ),
      )
      .filter((study) =>
        !assignmentId ||
        (study.overrideScope === 'assignment' && study.assignmentId === assignmentId) ||
        placedOrderNames.some((orderName) =>
          imagingOrderMatchesStudy(orderName, study.orderName ?? study.studyType),
        ),
      );
  },

  async addImagingStudy(study: ImagingStudy): Promise<ImagingStudy | null> {
    const overrideScope = deriveScope(study.overrideScope, study.assignmentId, study.roomId ?? null);
    const { data, error } = await supabase
      .from('imaging_studies')
      .insert({
        id: study.id,
        patient_id: study.patientId,
        assignment_id: study.assignmentId ?? null,
        room_id: study.roomId ?? null,
        override_scope: overrideScope,
        order_name: study.orderName ?? null,
        study_type: study.studyType,
        contrast: study.contrast ?? null,
        priority: study.priority ?? null,
        status: study.status ?? null,
        ordered_by: study.orderedBy ?? null,
        order_time: study.orderTime ?? new Date().toISOString(),
        report: study.report ?? null,
        report_generated_at: study.reportGeneratedAt ?? null,
        images: study.images ?? [],
      })
      .select('*')
      .maybeSingle();

    if (error || !data) {
      console.error('Error inserting imaging study', error);
      return null;
    }

    return mapImagingStudy(data, study.patientId);
  },

  async updateImagingStudy(
    studyId: string,
    updates: Partial<Pick<ImagingStudy, 'report' | 'reportGeneratedAt' | 'status' | 'images'>>,
  ): Promise<ImagingStudy | null> {
    const payload = {
      report: updates.report,
      report_generated_at: updates.reportGeneratedAt,
      status: updates.status,
      images: updates.images,
    };
    const cleanPayload = Object.fromEntries(
      Object.entries(payload).filter(([, value]) => value !== undefined),
    );

    const { data, error } = await supabase
      .from('imaging_studies')
      .update(cleanPayload)
      .eq('id', studyId)
      .select('*')
      .maybeSingle();

    if (error || !data) {
      console.error('Error updating imaging study', error);
      return null;
    }

    return mapImagingStudy(data, data.patient_id ?? '');
  },

  async deleteImagingStudy(studyId: string): Promise<boolean> {
    const { error } = await supabase
      .from('imaging_studies')
      .update({ deleted_at: new Date().toISOString(), status: 'Deleted' })
      .eq('id', studyId);
    if (error) {
      console.error('Error deleting imaging study', error);
      return false;
    }
    return true;
  },

  async getRoomOrdersConfig(roomId: number): Promise<RoomOrdersConfig | null> {
    const { data, error } = await supabase
      .from('rooms')
      .select('orders_config')
      .eq('id', roomId)
      .maybeSingle();

    if (error) {
      console.error('Error fetching room orders config', error);
      return null;
    }

    const ordersConfig = (data?.orders_config ?? null) as RoomOrdersConfig | null;
    if (ordersConfig && Array.isArray(ordersConfig.labs)) {
      return ordersConfig;
    }

    return null;
  },

  async updatePatientCustomSections(
    patientId: string,
    sections: CustomOverviewSection[],
  ): Promise<CustomOverviewSection[] | null> {
    const payload = { sections };
    const { data, error } = await supabase
      .from('patients')
      .update({ custom_overview_sections: payload })
      .eq('id', patientId)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('Error updating custom overview sections', error);
      return null;
    }

    return (data?.custom_overview_sections as { sections?: CustomOverviewSection[] } | null | undefined)?.sections ?? [];
  },

  async updatePatientIntakeOutput(patientId: string, intakeOutput: IntakeOutput): Promise<IntakeOutput | null> {
    const { data, error } = await supabase
      .from('patients')
      .update({ intake_output: intakeOutput })
      .eq('id', patientId)
      .select('*')
      .maybeSingle();

    if (error) {
      console.error('Error updating intake/output', error);
      return null;
    }

    return (data?.intake_output as IntakeOutput | null | undefined) ?? null;
  },

  async updatePatient(
    patientId: string,
    payload: Partial<Pick<Patient, 'firstName' | 'lastName' | 'mrn' | 'dateOfBirth' | 'gender' | 'allergies' | 'roomId' | 'service'>>,
  ): Promise<Patient | null> {
    const { data, error } = await supabase
      .from('patients')
      .update({
        first_name: payload.firstName,
        last_name: payload.lastName,
        mrn: payload.mrn,
        date_of_birth: payload.dateOfBirth,
        gender: payload.gender,
        allergies: payload.allergies,
        room_id: payload.roomId ?? null,
        service: payload.service,
      })
      .eq('id', patientId)
      .select('*')
      .maybeSingle();

    if (error || !data) {
      if (error) console.error('Error updating patient', error);
      return null;
    }
    return mapPatient(data);
  },

  async updateRoom(roomId: number, payload: Partial<{ room_number: string }>): Promise<void> {
    const { error } = await supabase
      .from('rooms')
      .update({
        room_number: payload.room_number,
      })
      .eq('id', roomId);
    if (error) {
      console.error('Error updating room', error);
    }
  },
};

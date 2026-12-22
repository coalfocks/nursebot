import { imagingOrderMatchesStudy, isChestFilm } from '../lib/imagingOrderMatch';
import { PostpartumStop } from './OpeningChartHistory';
import { inductionOrder } from '../lib/openingHistory';
import { imagingDisplayTime } from '../lib/imagingDisplayTime';
import { stageMonitoring } from '../lib/vitalSchedule';
import { inferContrast } from '../lib/imagingContrast';
import { useEffect, useRef, useState } from 'react';
import './orderRows.css';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/Table';
import { Tabs, TabsList, TabsTrigger } from './ui/Tabs';
import { OrderEntry } from './OrderEntry';
import { Plus, Clock, CheckCircle, XCircle, AlertCircle, User, Pencil, Trash } from 'lucide-react';
import type { Patient, MedicalOrder, ImagingStudy } from '../lib/types';
import { emrApi } from '../lib/api';
import { generateLabResults, resolveLabTemplates } from '../lib/aiLabGenerator';
import { supabase } from '../../../lib/supabase';
import { useAuthStore } from '../../../stores/authStore';
import { isSuperAdmin } from '../../../lib/roles';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';
import { readSupabaseErrorDiagnostic } from '../../../lib/supabaseErrorDiagnostic';
import { assessPersistedLabPanel, shouldGenerateLabForOrder, validateCompleteLabPanel } from '../lib/labGeneration';
import { ORDERS_LOAD_TIMEOUT_MS, type OrdersLoadState } from '../lib/ordersLoad';
import { LAB_GENERATION_TIMEOUT_MS, LAB_RESULT_LOOKUP_TIMEOUT_MS, canRetryLabGeneration, isStaleLabGeneration, withTimeout } from '../lib/labGenerationRecovery';
import { firstRuntimeTime, chartEventTime } from '../lib/studentDisplayTime';
import { ORDER_READ_ONLY_MESSAGES, ORDER_WRITE_REFUSED, checkOrderWriteTarget, useOrderWriteGate } from '../lib/orderAccess';
import type { OrderWriteAccess, OrderWriteToken } from '../lib/orderAccess';
import { CaseReadOnlyNotice } from '../../../components/admin/CaseReadOnlyNotice';

function orderTimeLabel(value?: string | null, clock?: string | null) {
  const label = chartEventTime(value, clock, 'Case start');
  return ['Time unavailable', 'Not recorded', 'Chart history'].includes(label) ? null : label;
}

function orderTiming(order: MedicalOrder, assignmentId?: string | null, clock?: string | null) {
  const current = Boolean(assignmentId && order.assignmentId === assignmentId);
  if (order.category === 'Imaging') {
    if (!current && order.status !== 'Pending' && order.status !== 'Completed') return null;
    return <div>{imagingDisplayTime(current, order.status === 'Completed')}</div>;
  }
  const placed = current ? 'Current' : orderTimeLabel(order.orderTime, clock);
  const scheduled = orderTimeLabel(order.scheduledTime, clock);
  return <>
    {placed && <div>Ordered: {placed}</div>}
    {scheduled && <div>Scheduled: {scheduled}</div>}
  </>;
}

interface OrdersManagementProps {
  attemptStartedAt?: string;
  patient: Patient;
  assignmentId?: string;
  forceBaseline?: boolean;
  onOrderAdded?: (order: MedicalOrder) => void;
  onLabsGenerated?: () => void;
  onImagingStudyUpdated?: () => void;
  studentView?: boolean;
  /** The single order write decision (EmrDashboard: decideOrderWriteAccess). Every write below goes through it. */
  orderAccess: OrderWriteAccess;
  /**
   * Order actions (manual and automatic, incl. lab retries) are PAUSED while the learner's assignment status is being
   * re-checked, the browser is offline, or the check failed. The decision above is unchanged, so an open order form and its
   * draft are kept for the same active attempt; only a confirmed completion (decision becomes read-only) removes the form.
   */
  suspended?: 'checking' | 'offline' | 'check_failed' | null;
  onRetryAssignmentCheck?: () => void;
}

/** Thrown inside a write chain when the gate refuses the next write (identity changed / no longer allowed). */
class OrderWriteDropped extends Error {
  constructor() {
    super('ORDER_WRITE_DROPPED');
  }
}

type RoomMeta = {
  id?: number | null;
  room_number?: string | null;
  context?: string | null;
  nurse_context?: string | null;
  emr_context?: Record<string, unknown> | string | null;
  expected_diagnosis?: string | null;
  expected_treatment?: string[] | null;
  case_goals?: string | null;
  difficulty_level?: string | null;
  objective?: string | null;
  progress_note?: string | null;
  completion_hint?: string | null;
};

const generatedImagingNotes = (emrContext: RoomMeta['emr_context']): string[] => {
  if (!emrContext || typeof emrContext !== 'object') return [];
  const packageOrders = (emrContext.package as { orders?: { imaging?: unknown } } | undefined)?.orders;
  return Array.isArray(packageOrders?.imaging)
    ? packageOrders.imaging.filter((item): item is string => typeof item === 'string')
    : [];
};

export function OrdersManagement({
  attemptStartedAt,
  patient,
  assignmentId,
  forceBaseline,
  onOrderAdded,
  onLabsGenerated,
  onImagingStudyUpdated,
  studentView = false,
  orderAccess: decidedOrderAccess,
  suspended = null,
  onRetryAssignmentCheck,
}: OrdersManagementProps) {
  const { profile } = useAuthStore();
  // While suspended nothing may be written, by hand or automatically (the gate drops writes already in flight).
  const orderAccess: OrderWriteAccess = suspended && decidedOrderAccess.allowed
    ? { allowed: false, reason: 'attempt_unresolved', assignmentId: decidedOrderAccess.assignmentId, patientId: decidedOrderAccess.patientId, roomId: decidedOrderAccess.roomId }
    : decidedOrderAccess;
  // Orders identity: account, role, school, patient, stage, attempt (+ the decision itself, inside the gate key).
  const writeGate = useOrderWriteGate(orderAccess, [
    profile?.id ?? null, profile?.role ?? null, profile?.school_id ?? null, patient.id, patient.roomId ?? null, assignmentId ?? null,
  ]);
  const canWriteOrders = orderAccess.allowed;
  const canWriteOrder = (order: MedicalOrder) => !order.stageStop && !projected.has(order) && checkOrderWriteTarget(orderAccess, order) === null;
  const canEditOrders = isSuperAdmin(profile) && canWriteOrders;
  /** One gated network write: refused (nothing sent) once the chart/attempt/decision moved on. */
  const gated = async <T,>(token: OrderWriteToken, fn: () => Promise<T>): Promise<T> => {
    const result = await writeGate.write(token, fn);
    if (result === ORDER_WRITE_REFUSED) throw new OrderWriteDropped();
    return result;
  };
  const [orders, setOrders] = useState<MedicalOrder[]>([]);
  const [showOrderEntry, setShowOrderEntry] = useState(false);
  const [orderSaveError, setOrderSaveError] = useState<string | null>(null);
  const [roomMeta, setRoomMeta] = useState<RoomMeta | null>(null);
  const [editingOrder, setEditingOrder] = useState<MedicalOrder | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<'all' | 'Lab' | 'Medication' | 'Imaging' | 'Other'>('all');
  const [editForm, setEditForm] = useState({
    orderName: '',
    dose: '',
    route: '',
    frequency: '',
    priority: 'Routine' as MedicalOrder['priority'],
    status: 'Active' as MedicalOrder['status'],
    instructions: '',
  });
  // Account, role, school, patient, stage and attempt: a list is only ever kept/applied for exactly this identity.
  const requestIdentity = useRequestIdentity(`${profile?.id ?? 'anon'}:${profile?.role ?? 'none'}:${profile?.school_id ?? 'none'}:${patient.id}:${patient.roomId ?? 'none'}:${assignmentId ?? 'none'}`);
  const studentCaseClock = firstRuntimeTime(orders.filter((order) => (order.overrideScope ?? 'baseline') !== 'baseline').map((order) => order.orderTime)) ?? patient.admissionDate ?? null;

  // Loading the saved orders: loading / ready (confirmed, possibly empty) / unavailable (failed, null data or timeout).
  // The last list is kept only while the identity is unchanged (a refresh that fails keeps it, flagged as not refreshed);
  // a new identity starts empty and loading. Only the newest response for the current identity is applied, and a
  // response that raced a local change (placed/edited/deleted order, lab status) is discarded and re-read.
  const [ordersLoad, setOrdersLoad] = useState<OrdersLoadState>('loading');
  // Earlier stages of a multi-stage sequence could not be fully read: the list is shown but flagged incomplete.
  const [ordersHistoryIssue, setOrdersHistoryIssue] = useState<string | null>(null);
  const ordersLoadSeq = useRef(0);
  const ordersMutations = useRef(0);
  const noteOrdersMutation = () => { ordersMutations.current += 1; };
  const loadOrdersList = async (mode: 'initial' | 'refresh'): Promise<boolean> => {
    const request = requestIdentity.capture();
    const seq = ++ordersLoadSeq.current;
    const mutationsAtStart = ordersMutations.current;
    if (mode === 'initial') setOrdersLoad('loading');
    try {
      let reportedUnavailable = false;
      let historyIssue: string | null = null;
      const data = await withTimeout(
        emrApi.listOrders(
          patient.id,
          assignmentId,
          patient.roomId ?? null,
          () => { reportedUnavailable = true; },
          // Staff review the whole stage history; learners' earlier stages follow the assignment chain, not this read.
          studentView ? undefined : (reason) => { historyIssue = reason; },
        ),
        ORDERS_LOAD_TIMEOUT_MS,
        'Orders load',
      );
      if (!requestIdentity.isCurrent(request) || seq !== ordersLoadSeq.current) return false; // superseded or other identity
      // [] after a reported failure, or anything that is not a list, is UNKNOWN - never "no orders".
      if (reportedUnavailable || !Array.isArray(data)) throw new Error('Orders load was unavailable.');
      if (mutationsAtStart !== ordersMutations.current) return loadOrdersList(mode); // raced a local change: read again
      setOrders(data);
      setOrdersHistoryIssue(historyIssue);
      setOrdersLoad('ready');
      return true;
    } catch (error) {
      if (!requestIdentity.isCurrent(request) || seq !== ordersLoadSeq.current) return false;
      console.error('Could not load saved orders', error);
      setOrdersLoad('unavailable'); // the last same-identity list (if any) stays; never an empty list from a failure
      return false;
    }
  };
  const reloadOrders = () => { void loadOrdersList(orders.length ? 'refresh' : 'initial'); };

  useEffect(() => {
    setOrders([]);
    setOrdersHistoryIssue(null);
    void loadOrdersList('initial');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.id, patient.roomId, assignmentId, requestIdentity]);

  useEffect(() => {
    const request = requestIdentity.capture();
    setRoomMeta(null);
    if (!patient.roomId) {
      return;
    }
    void (async () => {
      const { data, error } = await emrApi.getRoomContext(patient.roomId, assignmentId);
      if (!requestIdentity.isCurrent(request)) return;
      if (error) {
        console.error('Failed to load room context', error);
        return;
      }
      if (data) {
        let emrContext: RoomMeta['emr_context'] = data.emr_context ?? null;
        if (typeof emrContext === 'string') {
          try {
            emrContext = JSON.parse(emrContext);
          } catch {
            // keep original string
          }
        }
        setRoomMeta({
          ...data,
          emr_context: emrContext,
        });
      }
    })();
  }, [patient.id, patient.roomId, assignmentId, requestIdentity]);

  const deriveImagingDetails = (orderName: string) => {
    const normalized = orderName.toLowerCase();
    let studyType = orderName;
    if (normalized.includes('ct')) {
      studyType = 'CT';
    } else if (normalized.includes('mri')) {
      studyType = 'MRI';
    } else if (normalized.includes('ultrasound')) {
      studyType = 'Ultrasound';
    } else if (normalized.includes('echo')) {
      studyType = 'Echocardiogram';
    } else if (normalized.includes('x-ray') || normalized.includes('xray')) {
      studyType = 'X-ray';
    }

    return { studyType, contrast: inferContrast(orderName) };
  };

  const createImagingStudyForOrder = async (
    order: MedicalOrder,
    contextualRoomId: number | null,
    effectiveRoomId: number | null,
    effectiveAssignmentId: string | null,
    token: OrderWriteToken,
  ) => {
    // Use the authored film revealed by this saved order; never create a
    // second pending/generated study for the same Room 404 chest request.
    if (contextualRoomId === 59 && effectiveAssignmentId) {
      let studies: ImagingStudy[];
      try {
        studies = await emrApi.listImagingStudies(patient.id, effectiveAssignmentId, contextualRoomId, true);
      } catch {
        if (writeGate.isCurrent(token)) setOrderSaveError('Order saved. Imaging could not be verified; reopen Imaging to check the saved film.');
        return;
      }
      if (!writeGate.isCurrent(token)) return;
      if (studies.some(study => !study.assignmentId && study.status === 'Completed' && study.report
        && isChestFilm(study.orderName ?? study.studyType)
        && imagingOrderMatchesStudy(order.orderName, study.orderName ?? study.studyType, order.instructions ?? ''))) {
        onImagingStudyUpdated?.();
        return;
      }
    }
    const { studyType, contrast } = deriveImagingDetails(order.orderName);
    const now = order.orderTime || new Date().toISOString();
    const overrideScope = forceBaseline
      ? 'baseline'
      : order.overrideScope ?? (effectiveAssignmentId ? 'assignment' : effectiveRoomId ? 'room' : 'baseline');
    const imagingStudy: ImagingStudy = {
      id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}`,
      patientId: patient.id,
      assignmentId: effectiveAssignmentId ?? null,
      roomId: effectiveRoomId ?? null,
      overrideScope,
      orderName: order.orderName,
      studyType,
      contrast,
      priority: order.priority,
      status: 'Pending',
      orderedBy: order.orderedBy ?? 'Unknown',
      orderTime: now,
      images: [],
    };

    const insertedOrRefused = await writeGate.write(token, () => emrApi.addImagingStudy(imagingStudy));
    if (insertedOrRefused === ORDER_WRITE_REFUSED) return;
    const inserted = insertedOrRefused;
    if (!inserted) return;
    onImagingStudyUpdated?.();

    try {
      const [previousLabs, clinicalNotes, vitals] = await Promise.all([
        emrApi.listLabResults(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
        emrApi.listClinicalNotes(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
        emrApi.listVitals(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
      ]);

      const response = await gated(token, () => supabase.functions.invoke('imaging-results', {
        body: {
          orderName: order.orderName,
          priority: order.priority,
          modality: studyType,
          contrast,
          imageNotes: generatedImagingNotes(roomMeta?.emr_context),
          context: {
            patient: {
              firstName: patient.firstName,
              lastName: patient.lastName,
              dateOfBirth: patient.dateOfBirth,
              gender: patient.gender,
              mrn: patient.mrn,
              allergies: patient.allergies,
              codeStatus: patient.codeStatus,
              attendingPhysician: patient.attendingPhysician,
              service: patient.service,
            },
            room: {
              id: contextualRoomId,
              number: patient.room,
            },
            assignmentId: effectiveAssignmentId,
            emrContext: roomMeta?.emr_context ?? null,
            nurseContext: roomMeta?.nurse_context ?? roomMeta?.context ?? null,
            expectedDiagnosis: roomMeta?.expected_diagnosis ?? null,
            expectedTreatment: roomMeta?.expected_treatment ?? null,
            caseGoals: roomMeta?.case_goals ?? null,
            difficultyLevel: roomMeta?.difficulty_level ?? null,
            objective: roomMeta?.objective ?? null,
            progressNote: roomMeta?.progress_note ?? null,
            completionHint: roomMeta?.completion_hint ?? null,
            userRequest: order.instructions ?? null,
            clinicalNotes: clinicalNotes.slice(0, 6).map((note) => ({
              type: note.type,
              title: note.title,
              content: note.content,
            })),
            vitals: vitals.slice(0, 6),
            previousLabs: previousLabs.slice(0, 10).map((lab) => ({
              testName: lab.testName,
              value: lab.value,
              unit: lab.unit,
              referenceRange: lab.referenceRange,
              status: lab.status,
              collectionTime: lab.collectionTime,
            })),
            orders: stageMonitoring(orders, patient, assignmentId, attemptStartedAt).slice(0, 6).map((existingOrder) => ({
              orderName: existingOrder.orderName,
              category: existingOrder.category,
              priority: existingOrder.priority,
              status: existingOrder.status,
              instructions: existingOrder.instructions,
            })),
          },
        },
      }));

      if (response.error) {
        throw response.error;
      }

      const report = (response.data as { report?: string })?.report;
      if (!report) {
        throw new Error('Imaging report missing from response');
      }

      await gated(token, () => emrApi.updateImagingStudy(inserted.id, {
        report,
        reportGeneratedAt: new Date().toISOString(),
        status: 'Completed',
      }));
    } catch (error) {
      if (error instanceof OrderWriteDropped) return; // chart/attempt changed: nothing more is written
      console.error('Failed to generate imaging report', error);
      await writeGate.write(token, () => emrApi.updateImagingStudy(inserted.id, { status: 'Failed' }));
    } finally {
      onImagingStudyUpdated?.();
    }
  };

  const recoveringLabOrderIds = useRef<Set<string>>(new Set());
  // Orders whose existing results could not be read on the last reopen: nothing was generated or written, so the row
  // offers Retry labs even when the stored status is not 'failed' / stale.
  const [labLookupFailedOrderIds, setLabLookupFailedOrderIds] = useState<ReadonlySet<string>>(() => new Set());
  const setLabLookupFailed = (orderId: string, failed: boolean) => setLabLookupFailedOrderIds((prev) => {
    if (prev.has(orderId) === failed) return prev;
    const next = new Set(prev);
    if (failed) next.add(orderId); else next.delete(orderId);
    return next;
  });
  // Orders whose lab status write was not confirmed (rejected, errored or threw). Generation is paused for that order
  // until the learner rechecks the SAME order; the warning clears only after a confirmed status write.
  const [labStatusUnconfirmedOrderIds, setLabStatusUnconfirmedOrderIds] = useState<ReadonlySet<string>>(() => new Set());
  const setLabStatusUnconfirmed = (orderId: string, unconfirmed: boolean) => setLabStatusUnconfirmedOrderIds((prev) => {
    if (prev.has(orderId) === unconfirmed) return prev;
    const next = new Set(prev);
    if (unconfirmed) next.add(orderId); else next.delete(orderId);
    return next;
  });
  // One gated lab-status write whose outcome is never assumed: 'saved' only when the API confirmed it.
  const saveLabStatus = async (
    orderId: string,
    state: Parameters<typeof emrApi.updateLabGenerationState>[1],
    token: OrderWriteToken,
  ): Promise<'saved' | 'refused' | 'unconfirmed'> => {
    try {
      const result = await writeGate.write(token, () => emrApi.updateLabGenerationState(orderId, state));
      if (result === ORDER_WRITE_REFUSED) return 'refused';
      if (result !== true) { setLabStatusUnconfirmed(orderId, true); return 'unconfirmed'; }
      setLabStatusUnconfirmed(orderId, false);
      // Show the confirmed status on THIS row now (a newly placed order is only in local state, so without this its
      // Retry labs / completed state would not appear until Orders is reopened). Same order id only.
      if (writeGate.isCurrent(token)) {
        noteOrdersMutation();
        setOrders((prev) => prev.map((order) => (order.id === orderId ? {
          ...order,
          labGenerationStatus: state.labGenerationStatus ?? order.labGenerationStatus,
          labGenerationError: state.labGenerationError ?? null,
          labGenerationAttemptedAt: state.labGenerationAttemptedAt ?? order.labGenerationAttemptedAt,
        } : order)));
      }
      if (state.labGenerationStatus === 'completed') clearLabAlertFor(orderId);
      return 'saved';
    } catch (error) {
      console.error('Lab status write was not confirmed', error);
      if (!writeGate.isCurrent(token)) return 'refused';
      setLabStatusUnconfirmed(orderId, true);
      return 'unconfirmed';
    }
  };
  // The order that produced the current page alert (failed lookup or failed generation). A later success for THAT order
  // clears it; an alert owned by another order, or replaced by an unrelated message, is left alone.
  const lookupAlertOrderId = useRef<string | null>(null);
  const clearLabAlertFor = (orderId: string) => {
    if (lookupAlertOrderId.current !== orderId) return;
    lookupAlertOrderId.current = null;
    setOrderSaveError((current) => (current && (current.includes('could not check existing results') || current.includes('results could not be generated')) ? null : current));
  };
  const autoRecoveredLabOrderIds = useRef<Set<string>>(new Set());

  const retryLabGeneration = async (order: MedicalOrder) => {
    // Same order id AND the active attempt/stage/patient (or a case-level row for the author); else nothing is sent.
    const started = writeGate.begin(order);
    if (!('token' in started)) return;
    if (recoveringLabOrderIds.current.has(order.id)) return;
    recoveringLabOrderIds.current.add(order.id);
    try {
      await runLabGenerationForOrder(order, {
        contextualRoomId: order.roomId ?? patient.roomId ?? null,
        effectiveRoomId: order.roomId ?? null,
        effectiveAssignmentId: order.assignmentId ?? null,
        forceBaseline: order.overrideScope === 'baseline',
        knownWithoutResults: false,
      }, started.token);
    } finally {
      recoveringLabOrderIds.current.delete(order.id);
    }
    if (!writeGate.isCurrent(started.token)) return;
    await loadOrdersList(orders.length ? 'refresh' : 'initial');
  };

  // Recover lab orders abandoned mid-generation (closed tab, lost status write). Runs once per
  // order per mount so a persistently failing order cannot loop; failed orders stay manual.
  // Never on view for anyone who may not write orders (school admins, read-only/completed/unresolved attempts), and
  // only for rows of the active attempt (or case-level rows for the Super Admin author).
  useEffect(() => {
    if (!canWriteOrders) return;
    // Wait for room context so a recovered run gets the same prompt inputs as a fresh order.
    if (patient.roomId && !roomMeta) return;
    const now = Date.now();
    orders
      .filter((order) => canWriteOrder(order) && isStaleLabGeneration(order, now) && !autoRecoveredLabOrderIds.current.has(order.id))
      .forEach((order) => {
        autoRecoveredLabOrderIds.current.add(order.id);
        retryLabGeneration(order).catch((error) => console.error('Automatic lab recovery failed', error));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orders, roomMeta, canWriteOrders]);

  // Generates, validates, and saves the labs for one saved Lab order, then settles its
  // lab_generation_status. Used both when an order is placed and to recover orders that
  // were left 'generating' or 'failed'. Every path that starts generating ends in 'completed' or 'failed'.
  // Idempotency: an EXISTING order (reopened via Retry labs / stale recovery) is first checked for results of exactly
  // its id. If that read fails or times out the outcome is unknown: nothing is claimed, generated or written, and the
  // row offers Retry labs. Only a successful read that finds no result lets generation start. (A just-placed order,
  // knownWithoutResults, has a brand-new id and cannot have results yet.) Repeat panels are separate orders, so they
  // are never deduplicated against each other.
  const runLabGenerationForOrder = async (
    saved: MedicalOrder,
    scope: { contextualRoomId: number | null; effectiveRoomId: number | null; effectiveAssignmentId: string | null; forceBaseline: boolean; knownWithoutResults: boolean },
    token: OrderWriteToken,
  ): Promise<void> => {
    const { contextualRoomId, effectiveRoomId, effectiveAssignmentId, forceBaseline: scopeBaseline } = scope;
    let existingResults: import('../lib/types').LabResult[] = [];
    if (!scope.knownWithoutResults && resolveLabTemplates(saved.orderName).length) {
      try {
        existingResults = await withTimeout(emrApi.listLabResultsForOrder(saved.id), LAB_RESULT_LOOKUP_TIMEOUT_MS, 'Lab result lookup');
      } catch (error) {
        if (!writeGate.isCurrent(token)) return;
        console.error('Lab result lookup failed; nothing generated', await readSupabaseErrorDiagnostic(error));
        setLabLookupFailed(saved.id, true);
        lookupAlertOrderId.current = saved.id;
        setOrderSaveError(`${saved.orderName}: could not check existing results, so nothing was generated. Use Retry labs to try again.`);
        return;
      }
      if (!writeGate.isCurrent(token)) return;
      setLabLookupFailed(saved.id, false);
      clearLabAlertFor(saved.id);
    }
    // The claim is the start of generation: if it is not confirmed, nothing is generated for this order (another tab or
    // a lost write may already own it). The learner rechecks the same order; a confirmed claim clears the warning.
    const claim = await saveLabStatus(saved.id, {
      labGenerationStatus: 'generating',
      labGenerationAttemptedAt: new Date().toISOString(),
    }, token);
    if (claim !== 'saved') return;
    let expectedLabCount = 0;
    try {
      const requestedTests = resolveLabTemplates(saved.orderName).map((template) => ({
        testName: template.testName,
        unit: template.unit,
        referenceRange: template.referenceRange,
      }));
      if (!requestedTests.length) {
        throw new Error('LAB_TEMPLATE_MISSING: no complete panel template is configured for this Instant Lab.');
      }
      expectedLabCount = requestedTests.length;
      if (existingResults.length) {
        // Exactly this order, this attempt, every requested test once with a value (a valid zero counts).
        const assessment = assessPersistedLabPanel(requestedTests, existingResults, { orderId: saved.id, assignmentId: effectiveAssignmentId, patientId: patient.id, roomId: effectiveRoomId });
        if (!assessment.complete) throw new Error(`Existing lab results are not a complete panel: ${assessment.reason}.`);
        validateCompleteLabPanel(requestedTests, existingResults);
        const completedSave = await saveLabStatus(saved.id, { labGenerationStatus: 'completed' }, token);
        if (completedSave === 'refused') return;
        onLabsGenerated?.();
        return;
      }
      const [previousLabs, clinicalNotes, vitals] = await Promise.all([
        emrApi.listLabResults(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
        emrApi.listClinicalNotes(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
        emrApi.listVitals(patient.id, effectiveAssignmentId ?? undefined, contextualRoomId),
      ]);
      let generatedLabs: Array<{
        testName: string;
        value: string | number;
        unit?: string;
        referenceRange?: string;
        status?: string;
        collectionTime?: string;
        resultTime?: string;
      }> | null = null;
      try {
        // The edge call itself is gated too: a dropped retry/generation never reaches the lab generator.
        const aiResponse = await gated(token, () => withTimeout(supabase.functions.invoke('lab-results', {
          body: {
          orderName: saved.orderName,
          priority: saved.priority,
          tests: requestedTests,
          context: {
            patient: {
              firstName: patient.firstName,
              lastName: patient.lastName,
              dateOfBirth: patient.dateOfBirth,
              gender: patient.gender,
              mrn: patient.mrn,
              allergies: patient.allergies,
              codeStatus: patient.codeStatus,
              attendingPhysician: patient.attendingPhysician,
              service: patient.service,
            },
            room: {
              id: contextualRoomId,
              number: patient.room,
            },
            assignmentId: effectiveAssignmentId,
            emrContext: roomMeta?.emr_context ?? null,
            nurseContext: roomMeta?.nurse_context ?? roomMeta?.context ?? null,
            expectedDiagnosis: roomMeta?.expected_diagnosis ?? null,
            expectedTreatment: roomMeta?.expected_treatment ?? null,
            caseGoals: roomMeta?.case_goals ?? null,
            difficultyLevel: roomMeta?.difficulty_level ?? null,
            objective: roomMeta?.objective ?? null,
            progressNote: roomMeta?.progress_note ?? null,
            completionHint: roomMeta?.completion_hint ?? null,
            clinicalNotes: clinicalNotes.slice(0, 6).map((note) => ({
              type: note.type,
              title: note.title,
              content: note.content,
            })),
            vitals: vitals.slice(0, 6),
            previousLabs: previousLabs.slice(0, 10).map((lab) => ({
              testName: lab.testName,
              value: lab.value,
              unit: lab.unit,
              referenceRange: lab.referenceRange,
              status: lab.status,
              collectionTime: lab.collectionTime,
            })),
            orders: stageMonitoring(orders, patient, assignmentId, attemptStartedAt).slice(0, 6).map((order) => ({
              orderName: order.orderName,
              category: order.category,
              priority: order.priority,
              status: order.status,
              instructions: order.instructions,
            })),
          },
          },
        }), LAB_GENERATION_TIMEOUT_MS, 'Lab result generation'));
        if (!aiResponse.error) {
          generatedLabs = Array.isArray((aiResponse.data as { labs?: unknown })?.labs)
            ? ((aiResponse.data as { labs: unknown }).labs as typeof generatedLabs)
            : null;
        }
        if (aiResponse.error) console.warn('AI lab generation unavailable; using deterministic fallback', await readSupabaseErrorDiagnostic(aiResponse.error));
      } catch (error) {
        if (error instanceof OrderWriteDropped) throw error;
        console.warn('AI lab generation unavailable; using deterministic fallback', await readSupabaseErrorDiagnostic(error));
      }

      let validatedLabs: import('../lib/types').LabResult[];
      try {
        validatedLabs = generatedLabs
          ? validateCompleteLabPanel(requestedTests, generatedLabs)
          : await generateLabResults(patient.id, saved.orderName, {
              patient,
              assignmentId: effectiveAssignmentId,
              roomId: effectiveRoomId,
              orderName: saved.orderName,
              previousLabs,
              clinicalNotes,
              vitals,
            });
      } catch (error) {
        console.warn('AI lab response failed validation; using deterministic fallback', await readSupabaseErrorDiagnostic(error));
        validatedLabs = await generateLabResults(patient.id, saved.orderName, {
          patient,
          assignmentId: effectiveAssignmentId,
          roomId: effectiveRoomId,
          orderName: saved.orderName,
          previousLabs,
          clinicalNotes,
          vitals,
        });
      }

      const runTimestamp = new Date().toISOString();
      const labsWithScope: import('../lib/types').LabResult[] = validatedLabs.map((lab, index) => ({
        id: (lab as { id?: string }).id ?? `lab-${Date.now()}-${index}`,
        patientId: patient.id,
        assignmentId: effectiveAssignmentId,
        roomId: effectiveRoomId,
        overrideScope: scopeBaseline ? 'baseline' : undefined,
        testName: (lab as { testName?: string }).testName ?? requestedTests[index]?.testName ?? 'Lab',
        value: (lab as { value?: string | number }).value ?? '',
        unit: (lab as { unit?: string }).unit ?? requestedTests[index]?.unit ?? '',
        referenceRange:
          (lab as { referenceRange?: string }).referenceRange ?? requestedTests[index]?.referenceRange ?? '',
        status: ((lab as { status?: import('../lib/types').LabResult['status'] }).status ?? 'Normal'),
        collectionTime: (lab as { collectionTime?: string }).collectionTime ?? runTimestamp,
        resultTime: (lab as { resultTime?: string }).resultTime ?? runTimestamp,
        orderedBy: saved.orderedBy,
        sourceOrderId: saved.id,
      }));

      const writeResult = await gated(token, () => emrApi.addLabResults(labsWithScope, effectiveRoomId));
      if (!writeResult.ok) {
        throw new Error(`Could not save generated labs: ${writeResult.error}`);
      }
      const completedSave = await saveLabStatus(saved.id, { labGenerationStatus: 'completed' }, token);
      if (completedSave === 'refused') return;
      onLabsGenerated?.();
    } catch (err) {
      if (err instanceof OrderWriteDropped || !writeGate.isCurrent(token)) return; // chart/attempt moved on: write nothing
      console.error('Failed to generate ordered labs', await readSupabaseErrorDiagnostic(err));
      // A failed re-read is unknown: never treated as complete; the order is marked failed (Retry labs re-checks first).
      // A row COUNT proves nothing after an uncertain save (a duplicate can hide a missing test, a blank is not a
      // result). Re-read the SAME order id and judge exactly: this order, this attempt, each requested test once, with
      // a value (a valid zero counts). A failed re-read is unknown, never complete.
      let persistedAssessment: ReturnType<typeof assessPersistedLabPanel> = { complete: false, reason: 'results could not be re-read' };
      try {
        const persisted = await withTimeout(emrApi.listLabResultsForOrder(saved.id), LAB_RESULT_LOOKUP_TIMEOUT_MS, 'Lab result re-read');
        const requestedForCheck = resolveLabTemplates(saved.orderName).map((template) => ({ testName: template.testName, unit: template.unit, referenceRange: template.referenceRange }));
        persistedAssessment = expectedLabCount > 0
          ? assessPersistedLabPanel(requestedForCheck, persisted, { orderId: saved.id, assignmentId: effectiveAssignmentId, patientId: patient.id, roomId: effectiveRoomId })
          : { complete: false, reason: 'no panel template' };
      } catch {
        // keep the unknown outcome
      }
      if (persistedAssessment.complete) {
        const completedSave = await saveLabStatus(saved.id, { labGenerationStatus: 'completed' }, token);
        if (completedSave === 'refused') return;
        onLabsGenerated?.();
        return;
      }
      const baseMessage = err instanceof Error ? err.message : 'Lab generation failed. Retry this order.';
      const message = persistedAssessment.reason === 'results could not be re-read' ? baseMessage : `${baseMessage} (saved results: ${persistedAssessment.reason})`;
      const failedSave = await saveLabStatus(saved.id, { labGenerationStatus: 'failed', labGenerationError: message }, token);
      if (failedSave === 'refused') return;
      lookupAlertOrderId.current = saved.id;
      setOrderSaveError(`${saved.orderName} was ordered, but results could not be generated: ${message}`);
    }
  };

  const handleOrderPlaced = async (newOrder: MedicalOrder) => {
    const adjustedOrder: MedicalOrder = {
      ...newOrder,
      assignmentId: forceBaseline ? null : newOrder.assignmentId,
      roomId: forceBaseline ? null : newOrder.roomId,
      overrideScope: forceBaseline ? 'baseline' : newOrder.overrideScope,
    };
    const contextualRoomId = adjustedOrder.roomId ?? patient.roomId ?? null;
    const effectiveRoomId = forceBaseline ? null : contextualRoomId;
    const effectiveAssignmentId = forceBaseline
      ? adjustedOrder.assignmentId ?? assignmentId ?? null
      : adjustedOrder.assignmentId ?? assignmentId ?? null;
    const orderForState = { ...adjustedOrder, roomId: effectiveRoomId, assignmentId: effectiveAssignmentId };
    // The new row must belong to the active attempt (or be case-level for the author); otherwise nothing is sent.
    const started = writeGate.begin(orderForState);
    if (!('token' in started)) {
      setOrderSaveError(ORDER_READ_ONLY_MESSAGES[orderAccess.allowed ? 'read_only_view' : orderAccess.reason]);
      return;
    }
    const { token } = started;

    setOrderSaveError(null);
    const saved = await writeGate.write(token, () => emrApi.addOrder(
      {
        ...orderForState,
      },
      effectiveRoomId,
    ));
    if (saved === ORDER_WRITE_REFUSED) return;
    if (!saved) {
      setOrderSaveError('Could not save this order. Please try again.');
      return;
    }
    noteOrdersMutation();
    setOrders((prev) => [saved, ...prev]);
    setShowOrderEntry(false);

    if (adjustedOrder.category === 'Imaging') {
      void createImagingStudyForOrder(
        orderForState,
        contextualRoomId,
        effectiveRoomId,
        effectiveAssignmentId,
        token,
      );
    }

    if (adjustedOrder.category === 'Lab' && shouldGenerateLabForOrder(adjustedOrder.orderName, adjustedOrder.priority)) {
      await runLabGenerationForOrder(saved, { contextualRoomId, effectiveRoomId, effectiveAssignmentId, forceBaseline: Boolean(forceBaseline), knownWithoutResults: true }, token);
    }
    if (!writeGate.isCurrent(token)) return;
    onOrderAdded?.(saved);
  };

  const handleOrderStatusChange = async (orderId: string, newStatus: MedicalOrder['status']) => {
    const existing = orders.find((order) => order.id === orderId);
    if (!existing) return;
    // Exactly this order id, and only if its row belongs to the active attempt/patient/stage (author: case-level).
    const started = writeGate.begin(existing);
    if (!('token' in started)) return;
    const updated = await writeGate.write(started.token, () => emrApi.updateOrder(orderId, { status: newStatus }, existing.recordVersion));
    if (updated === ORDER_WRITE_REFUSED || !writeGate.isCurrent(started.token)) return;
    noteOrdersMutation();
    if (updated && 'conflict' in updated) {
      setOrders((prev) => prev.map((order) => (order.id === orderId ? updated.current : order)));
      setOrderSaveError('This order changed elsewhere. The newer server version is now shown.');
    } else if (updated) {
      setOrders((prev) => prev.map((order) => (order.id === orderId ? updated : order)));
    }
  };

  const handlePlaceIvOrder = async () => {
    if (!canWriteOrders) return;
    const quickIvOrder: MedicalOrder = {
      id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(),
      patientId: patient.id,
      assignmentId: forceBaseline ? null : assignmentId ?? null,
      roomId: forceBaseline ? null : patient.roomId ?? null,
      overrideScope: forceBaseline ? 'baseline' : assignmentId ? 'assignment' : patient.roomId ? 'room' : 'baseline',
      category: 'Nursing',
      orderName: 'Place IV',
      priority: 'Routine',
      status: 'Active',
      orderedBy: patient.attendingPhysician ?? 'Attending',
      orderTime: new Date().toISOString(),
      instructions: 'Establish peripheral IV access.',
      recordVersion: 1,
    };
    await handleOrderPlaced(quickIvOrder);
  };

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'Active':
        return <Clock className="h-4 w-4 text-blue-500" />;
      case 'Completed':
        return <CheckCircle className="h-4 w-4 text-green-500" />;
      case 'Discontinued':
        return <XCircle className="h-4 w-4 text-red-500" />;
      case 'Pending':
        return <AlertCircle className="h-4 w-4 text-yellow-500" />;
      default:
        return <Clock className="h-4 w-4 text-gray-400" />;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Active':
        return 'default';
      case 'Completed':
        return 'secondary';
      case 'Discontinued':
        return 'destructive';
      case 'Pending':
        return 'outline';
      default:
        return 'outline';
    }
  };

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'STAT':
        return 'destructive';
      case 'Timed':
        return 'secondary';
      default:
        return 'outline';
    }
  };

  const startEdit = (order: MedicalOrder) => {
    setEditingOrder(order);
    setEditForm({
      orderName: order.orderName,
      dose: order.dose ?? '',
      route: order.route ?? '',
      frequency: order.frequency ?? '',
      priority: order.priority,
      status: order.status,
      instructions: order.instructions ?? '',
    });
  };

  const handleSaveEdit = async () => {
    if (!editingOrder) return;
    const started = writeGate.begin(editingOrder);
    if (!canEditOrders || !('token' in started)) {
      setEditingOrder(null);
      return;
    }
    const updates: Partial<MedicalOrder> = {
      orderName: editForm.orderName.trim() || editingOrder.orderName,
      dose: editForm.dose || null,
      route: editForm.route || null,
      frequency: editForm.frequency || null,
      priority: editForm.priority,
      status: editForm.status,
      instructions: editForm.instructions || undefined,
    };

    const updated = await writeGate.write(started.token, () => emrApi.updateOrder(editingOrder.id, updates, editingOrder.recordVersion));
    if (updated === ORDER_WRITE_REFUSED || !writeGate.isCurrent(started.token)) return;
    noteOrdersMutation();
    if (updated && 'conflict' in updated) {
      setOrders((prev) => prev.map((o) => (o.id === editingOrder.id ? updated.current : o)));
      setOrderSaveError('This order changed elsewhere. The newer server version is now shown.');
    } else if (updated) {
      setOrders((prev) => prev.map((o) => (o.id === editingOrder.id ? updated : o)));
    }
    setEditingOrder(null);
  };

  const handleDelete = async (orderId: string) => {
    const existing = orders.find((order) => order.id === orderId);
    const started = existing && canEditOrders ? writeGate.begin(existing) : null;
    if (!started || !('token' in started)) return;
    if ((await writeGate.write(started.token, () => emrApi.deleteOrder(orderId))) === ORDER_WRITE_REFUSED) return;
    if (!writeGate.isCurrent(started.token)) return;
    noteOrdersMutation();
    setOrders((prev) => prev.filter((o) => o.id !== orderId));
  };

  const matchesCategory = (order: MedicalOrder) => {
    if (selectedCategory === 'all') return true;
    if (selectedCategory === 'Other') {
      return !['Lab', 'Medication', 'Imaging'].includes(order.category);
    }
    return order.category === selectedCategory;
  };

  const readOnlyMessage = orderAccess.allowed ? null : ORDER_READ_ONLY_MESSAGES[orderAccess.reason];
  const stopCandidates = patient.roomId === 41 && patient.room?.replace(/\s/g,'').toUpperCase()==='L&D05C' &&
    !assignmentId && canEditOrders && orderAccess.allowed && orderAccess.mode === 'author' &&
    orderAccess.roomId===41 && orderAccess.patientId===patient.id && ordersLoad==='ready' && !ordersHistoryIssue
    ? orders.filter(o=>inductionOrder(o,patient.id)) : [];
  const displayed = stageMonitoring(orders, patient, assignmentId, attemptStartedAt);
  const projected = new Set(displayed.filter((order, i) => order !== orders[i]));
  const filteredOrders = displayed.filter((order) => matchesCategory(order));
  // Counts are only claimed for a confirmed list (or a kept same-identity list); never 0 for loading/unavailable.
  const ordersListShown = ordersLoad === 'ready' || orders.length > 0;
  // While earlier stages could not be fully read, "nothing found" proves nothing: no empty message, no zero totals.
  const historyIncomplete = Boolean(ordersHistoryIssue) && ordersLoad !== 'loading';
  const confirmedNone = ordersListShown && !historyIncomplete;
  const activeOrders = filteredOrders.filter((order) => order.status === 'Active');
  const pendingOrders = filteredOrders.filter((order) => order.status === 'Pending');
  const countsLabel = historyIncomplete && orders.length === 0
    ? 'Order counts unavailable (history incomplete)'
    : ordersListShown
    ? `${activeOrders.length} Active • ${pendingOrders.length} Pending • ${filteredOrders.length} Total${ordersLoad === 'unavailable' ? ' (last loaded list)' : ordersHistoryIssue ? ' (history incomplete)' : ''}`
    : ordersLoad === 'loading' ? 'Loading orders…' : 'Order counts unavailable';
  const ordersLoadNotice = ordersLoad === 'loading' && !orders.length
    ? <p className="text-sm text-muted-foreground" role="status">Loading orders…</p>
    : ordersLoad === 'unavailable'
      ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <span>{orders.length ? 'Orders could not be refreshed — showing the last loaded list.' : 'Orders could not be loaded — saved orders may exist. Nothing has been changed.'}</span>
          <Button size="sm" variant="outline" onClick={reloadOrders}>Reload orders</Button>
        </div>
      )
      : ordersHistoryIssue
        ? (
          <div role="alert" data-testid="orders-history-incomplete" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <span>Earlier stage history could not be fully read ({ordersHistoryIssue}). The orders below may be incomplete.</span>
            <Button size="sm" variant="outline" onClick={reloadOrders}>Reload orders</Button>
          </div>
        )
        : null;

  const renderOrdersTable = (orderList: MedicalOrder[]) => (
    <div className="rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Order</TableHead>
            <TableHead>Details</TableHead>
            <TableHead>Priority</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Ordered By</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {orderList.map((order) => (
            <TableRow key={order.id}>
              <TableCell data-label="Order" className="font-medium">{order.orderName}</TableCell>
              <TableCell data-label="Details">
                <div className="text-sm">
                  {order.dose && <div>Dose: {order.dose}</div>}
                  {order.frequency && <div>Frequency: {order.frequency}</div>}
                  {order.route && <div>Route: {order.route}</div>}
                  {order.instructions && <div className="whitespace-pre-wrap">Notes: {order.instructions}</div>}
                  {order.category === 'Imaging' && orderTiming(order,assignmentId,studentCaseClock)}
                </div>
              </TableCell>
              <TableCell data-label="Priority">
                <Badge variant={getPriorityColor(order.priority)}>{order.priority}</Badge>
              </TableCell>
              <TableCell data-label="Status">
                <div className="flex items-center gap-2">
                  {getStatusIcon(order.status)}
                  <Badge variant={getStatusColor(order.status)}>{order.status}</Badge>
                </div>
              </TableCell>
              <TableCell data-label="Ordered By">
                <div className="text-sm">
                  <div className="flex items-center gap-1">
                    <User className="h-3 w-3" />
                    {order.orderedBy}
                  </div>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );

  return (
    <div className="emr-orders space-y-6">
      {stopCandidates.length===1 && <PostpartumStop key={stopCandidates[0].id} patient={patient.id} order={stopCandidates[0].id} reload={reloadOrders} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-2xl font-bold">Medical Orders</h2>
          <p className="text-muted-foreground">
            {countsLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={!canWriteOrders} title={canWriteOrders ? undefined : readOnlyMessage ?? undefined} onClick={() => void handlePlaceIvOrder()}>
            Place IV order
          </Button>
          <Button
            disabled={!canWriteOrders}
            title={canWriteOrders ? undefined : readOnlyMessage ?? undefined}
            onClick={() => canWriteOrders && setShowOrderEntry(!showOrderEntry)}
            className="flex items-center gap-2"
          >
            <Plus className="h-4 w-4" />
            New Order
          </Button>
        </div>
      </div>

      {readOnlyMessage && (
        <div className="space-y-2" data-testid="orders-read-only-notice">
          <p role="note" className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
            {readOnlyMessage}
          </p>
          {!orderAccess.allowed && orderAccess.reason === 'school_admin' && !assignmentId && <CaseReadOnlyNotice />}
        </div>
      )}

      {suspended && (
        <div role="status" data-testid="orders-suspended" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <span>
            {suspended === 'offline'
              ? 'You appear to be offline — order actions are paused until you reconnect and the assignment is re-checked.'
              : suspended === 'checking'
                ? 'Checking your assignment status — order actions are paused.'
                : 'Could not confirm your assignment status — order actions are paused.'}
          </span>
          {suspended === 'check_failed' && onRetryAssignmentCheck && (
            <Button size="sm" variant="outline" onClick={onRetryAssignmentCheck}>Retry check</Button>
          )}
        </div>
      )}
      {orderSaveError && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {orderSaveError}
        </p>
      )}

      <Tabs value={selectedCategory} onValueChange={(value) => setSelectedCategory(value as typeof selectedCategory)}>
        <TabsList className="flex h-auto w-full flex-wrap">
          <TabsTrigger value="all">All</TabsTrigger>
          <TabsTrigger value="Lab">Labs</TabsTrigger>
          <TabsTrigger value="Medication">Meds</TabsTrigger>
          <TabsTrigger value="Imaging">Imaging</TabsTrigger>
          <TabsTrigger value="Other">Other</TabsTrigger>
        </TabsList>
      </Tabs>

      {showOrderEntry && decidedOrderAccess.allowed && (
        <OrderEntry
          suspended={Boolean(suspended)}
          patient={patient}
          assignmentId={assignmentId}
          forceBaseline={forceBaseline}
          onOrderPlaced={handleOrderPlaced}
        />
      )}

      <Card>
        <CardHeader>
          <CardTitle>All Orders</CardTitle>
        </CardHeader>
        <CardContent>
          {ordersLoadNotice}
          {filteredOrders.length ? (
            renderOrdersTable(filteredOrders)
          ) : confirmedNone ? (
            <p className="text-sm text-muted-foreground">No orders yet.</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5" />
            Active Orders
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            {countsLabel}
          </p>
        </CardHeader>
        <CardContent>
          {activeOrders.length ? (
            <div className="rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Order</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Details</TableHead>
                    <TableHead>Priority</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Ordered By</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {activeOrders.map((order) => (
                    <TableRow key={order.id}>
                      <TableCell data-label="Order" className="font-medium">{order.orderName}</TableCell>
                      <TableCell data-label="Category">
                        <Badge variant="outline">{order.category}</Badge>
                      </TableCell>
                      <TableCell data-label="Details">
                        <div className="text-sm">
                          {order.dose && <div>Dose: {order.dose}</div>}
                          {order.frequency && <div>Frequency: {order.frequency}</div>}
                          {order.route && <div>Route: {order.route}</div>}
                          {order.instructions && <div className="whitespace-pre-wrap">Notes: {order.instructions}</div>}
                          {orderTiming(order, assignmentId, studentCaseClock)}
                          {(canRetryLabGeneration(order, Date.now()) || labLookupFailedOrderIds.has(order.id) || labStatusUnconfirmedOrderIds.has(order.id)) && canWriteOrder(order) && (
                            <div className="flex flex-wrap items-center gap-2 text-red-600" title={order.labGenerationError ?? undefined}>
                              <span>{labStatusUnconfirmedOrderIds.has(order.id)
                                ? 'Lab status could not be confirmed — generation is paused for this order'
                                : labLookupFailedOrderIds.has(order.id)
                                  ? 'Could not check existing results — nothing was generated'
                                  : order.labGenerationStatus === 'failed' ? 'Lab result generation failed — retry needed' : 'Lab results did not finish generating'}</span>
                              <Button size="sm" variant="outline" disabled={recoveringLabOrderIds.current.has(order.id)} onClick={() => void retryLabGeneration(order).catch((error) => console.error('Lab retry failed', error))}>
                                {labStatusUnconfirmedOrderIds.has(order.id) ? 'Recheck order' : 'Retry labs'}
                              </Button>
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell data-label="Priority">
                        <Badge variant={getPriorityColor(order.priority)}>{order.priority}</Badge>
                      </TableCell>
                      <TableCell data-label="Status">
                        <div className="flex items-center gap-2">
                          {getStatusIcon(order.status)}
                          <Badge variant={getStatusColor(order.status)}>{order.status}</Badge>
                        </div>
                      </TableCell>
                      <TableCell data-label="Ordered By">
                        <div className="text-sm">
                          <div className="flex items-center gap-1">
                            <User className="h-3 w-3" />
                            {order.orderedBy}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell data-label="Actions">
                        {canWriteOrder(order) && <div className="flex flex-wrap gap-1">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleOrderStatusChange(order.id, 'Completed')}
                          >
                            Complete
                          </Button>
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() => void handleOrderStatusChange(order.id, 'Discontinued')}
                          >
                            D/C
                          </Button>
                          {canEditOrders && order.category === 'Medication' && (
                            <>
                              <Button size="sm" variant="outline" aria-label="Edit order" onClick={() => startEdit(order)}>
                                <Pencil className="h-4 w-4" />
                              </Button>
                              <Button size="sm" variant="ghost" aria-label="Delete order" onClick={() => handleDelete(order.id)}>
                                <Trash className="h-4 w-4 text-red-600" />
                              </Button>
                            </>
                          )}
                        </div>}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : (
            confirmedNone ? <p className="text-sm text-muted-foreground">No active orders at the moment.</p> : null
          )}
        </CardContent>
      </Card>
      <EditOrderModal
        order={canEditOrders ? editingOrder : null}
        form={editForm}
        onChange={(field, value) =>
          setEditForm((prev) => ({
            ...prev,
            [field]: value as (typeof editForm)[keyof typeof editForm],
          }))
        }
        onSave={handleSaveEdit}
        onCancel={() => setEditingOrder(null)}
      />
    </div>
  );
}

function EditOrderModal({
  order,
  form,
  onChange,
  onSave,
  onCancel,
}: {
  order: MedicalOrder | null;
  form: {
    orderName: string;
    dose: string;
    route: string;
    frequency: string;
    priority: MedicalOrder['priority'];
    status: MedicalOrder['status'];
    instructions: string;
  };
  onChange: (field: keyof typeof form, value: string | MedicalOrder['priority'] | MedicalOrder['status']) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  if (!order) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
      <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-lg space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold">Edit order</h3>
          <Badge variant="outline">{order.category}</Badge>
        </div>
        <div className="space-y-3">
          <div>
            <label className="text-sm text-muted-foreground">Order name</label>
            <input
              className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
              value={form.orderName}
              onChange={(e) => onChange('orderName', e.target.value)}
            />
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-muted-foreground">Dose</label>
              <input
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.dose}
                onChange={(e) => onChange('dose', e.target.value)}
              />
            </div>
            <div>
              <label className="text-sm text-muted-foreground">Route</label>
              <input
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.route}
                onChange={(e) => onChange('route', e.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-muted-foreground">Frequency</label>
              <input
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.frequency}
                onChange={(e) => onChange('frequency', e.target.value)}
              />
            </div>
            <div>
              <label className="text-sm text-muted-foreground">Priority</label>
              <select
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.priority}
                onChange={(e) => onChange('priority', e.target.value as MedicalOrder['priority'])}
              >
                <option value="Routine">Routine</option>
                <option value="STAT">STAT</option>
                <option value="Timed">Timed</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="text-sm text-muted-foreground">Status</label>
              <select
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.status}
                onChange={(e) => onChange('status', e.target.value as MedicalOrder['status'])}
              >
                <option value="Active">Active</option>
                <option value="Pending">Pending</option>
                <option value="Completed">Completed</option>
                <option value="Discontinued">Discontinued</option>
              </select>
            </div>
            <div>
              <label className="text-sm text-muted-foreground">Instructions</label>
              <input
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={form.instructions}
                onChange={(e) => onChange('instructions', e.target.value)}
              />
            </div>
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onSave}>Save changes</Button>
        </div>
      </div>
    </div>
  );
}

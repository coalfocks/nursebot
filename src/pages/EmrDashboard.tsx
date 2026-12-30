import { reachedRows, useStageFeed } from '../features/emr/lib/stageVitals';
import { resolveLabTemplates } from '../features/emr/lib/aiLabGenerator';
import { validateCompleteLabPanel } from '../features/emr/lib/labGeneration';
import { SchoolTeachingMar } from '../features/emr/components/SchoolTeachingMar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, FileText, TestTube, Pill, Calendar, User, Droplets, Plus, Edit, Lock } from 'lucide-react';
import { useSearchParams } from 'react-router-dom';
import type {
  LabResult,
  Patient,
  CustomOverviewSection,
  VitalSigns,
  IntakeOutput,
  MedicalOrder,
} from '../features/emr/lib/types';
import { emrApi } from '../features/emr/lib/api';
import { PatientSidebar } from '../features/emr/components/PatientSidebar';
import {
  EMR_CHART_LINK_INVALID_MESSAGE,
  EMR_CHART_NOT_AVAILABLE_MESSAGE,
  EMR_DIRECTORY_UNAVAILABLE_MESSAGE,
  canOpenChartOutsideDirectory,
  emrDirectoryScope,
  emrDirectoryScopeKey,
  isRoomLinkInDirectory,
  parseEmrChartLink,
} from '../features/emr/lib/emrChartScope';
import { useChartContextEpoch, useEpochState } from '../features/emr/lib/useChartContextEpoch';
import { ClinicalNotes } from '../features/emr/components/ClinicalNotes';
import { isLearnerChartView } from '../features/emr/lib/staffIdentityRedaction';
import { LabResults } from '../features/emr/components/LabResults';
import { VitalSignsComponent } from '../features/emr/components/VitalSigns';
import { formatVitalValue, selectLatestVitals, sortVitalsLatestFirst } from '../features/emr/lib/vitalSelection';
import { formatResolvedWeight, formatWeightKg, weightLabel } from '../features/emr/lib/patientWeight';
import { publishChartVitals } from '../features/emr/lib/chartVitalsRead';
import { useResolvedPatientWeight } from '../hooks/useResolvedPatientWeight';
import { codeStatusDisplay } from '../features/emr/lib/codeStatus';
import {
  createPendingVitalWrite,
  readPendingVitalChart,
  recheckVitalWrite,
  saveVitalWithConfirmation,
  writePendingVital,
  type PendingVitalWrite,
  type VitalSaveOutcome,
} from '../features/emr/lib/vitalSaveConfirmation';
import { VitalSaveUnconfirmedNotice, type UnconfirmedSaveState } from '../features/emr/components/VitalSaveUnconfirmedNotice';
import { dataTableUpdateToCorrectionValues, flowsheetIsolationKey } from '../features/emr/lib/vitalFlowsheet';
import { buildVitalUpdate, validateVitalEditValues, vitalToEditValues, type VitalEditValues } from '../features/emr/lib/vitalEdit';
import { OrdersManagement } from '../features/emr/components/OrdersManagement';
import { MedicationAdministrationRecord } from '../features/emr/components/MedicationAdministrationRecord';
import { ImagingStudies } from '../features/emr/components/ImagingStudies';
import { Card, CardContent, CardHeader, CardTitle } from '../features/emr/components/ui/Card';
import { Button } from '../features/emr/components/ui/Button';
import { ORDERS_LOAD_TIMEOUT_MS } from '../features/emr/lib/ordersLoad';
import { subscribeAssignmentCompleted } from '../lib/assignmentSignal';
import { withTimeout } from '../features/emr/lib/labGenerationRecovery';
import { Badge } from '../features/emr/components/ui/Badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../features/emr/components/ui/Tabs';
import Navbar from '../components/Navbar';
import EmrWorkspaceNavigation from '../components/admin/EmrWorkspaceNavigation';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { canEditCaseContent, hasAdminAccess, isSuperAdmin, isTestUser } from '../lib/roles';
import { decideOrderWriteAccess, resolveOrderAttemptState } from '../features/emr/lib/orderAccess';
import { supabase } from '../lib/supabase';
import { fetchSpecialtiesForRoom, hasObgynSpecialty } from '../lib/roomHelpers';
import { useRequestIdentity } from '../hooks/useRequestIdentity';
import EmrMonitoringTab from '../features/emr/monitoring/EmrMonitoringTab';
import { OpenMonitorAction } from '../features/emr/monitoring/OpenMonitorAction';
import { useEmrMonitoring } from '../features/emr/monitoring/useEmrMonitoring';
import { resolveEmrTab } from '../features/emr/lib/emrTabs';
import { datetimeLocalToUtc } from '../features/emr/lib/labDisplayTime';
import { normalizeTemperatureC } from '../features/emr/lib/temperature';
import { formatCalendarDate } from '../lib/adminPatients';
import { atCaseStart, displayAge } from '../lib/coursePatient';
import { LEARNER_PATIENT_BANNER_CLASS } from '../features/emr/learnerPatientBanner';

type OverviewVitalsEditor = {
  id: number;
  key: string;
  /** The reading being corrected (null = none documented yet: saving adds a new observation). */
  original: VitalSigns | null;
  values: VitalEditValues;
  errors: string[];
  saving: boolean;
  /** Sent but not confirmed by a fresh read: draft locked, Recheck (read only) / Retry (same request key). */
  pending?: PendingVitalWrite;
  unconfirmed?: UnconfirmedSaveState;
};

const NO_PATIENTS: Patient[] = [];
// Per-chart UI state empties (module constants: useEpochState needs referentially stable empties).
const NO_LABS: LabResult[] = [];
const NO_ORDERS: MedicalOrder[] = [];
type MedsState = { status: 'loading' | 'error' | 'ready'; incomplete: string | null };
const MEDS_LOADING: MedsState = { status: 'loading', incomplete: null };
const NO_SECTIONS: CustomOverviewSection[] = [];
const NO_SECTION_ERRORS: Record<string, string> = {};
const NO_UPLOADS: Record<string, { uploading: boolean; error?: string }> = {};
const EMPTY_MED_FORM = { name: '', dose: '', route: '', frequency: '', priority: 'Routine' as 'Routine' | 'STAT' | 'Timed' };
const EMPTY_IO_FORM: IntakeOutput = { intake: { iv: '', oral: '', other: '' }, output: { urine: '', stool: '', other: '' }, notes: '' };
const EMPTY_SANDBOX_LAB_FORM = { testName: '', value: '', unit: '', referenceRange: '', status: 'Normal' };
type BaselineEditForm = { firstName: string; lastName: string; mrn: string; roomNumber: string };
type RoomMeta = { id?: number; room_number?: string; delivery_note?: string; isObgyn?: boolean };
const baselineEditFormFor = (patient: Patient | null): BaselineEditForm => ({
  firstName: patient?.firstName ?? '',
  lastName: patient?.lastName ?? '',
  mrn: patient?.mrn ?? '',
  roomNumber: patient?.room ?? '',
});
const defaultBaselineLabTimestamp = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000).toISOString().slice(0, 16);
const ASSIGNMENT_LINK_DENIED_MESSAGE = 'This assignment is not authorized for the requested room and patient.';
const LEARNER_LINK_DENIED_MESSAGE = 'This patient or room is not authorized for your assignment.';
/**
 * A listed chart that owns this exact room: its resolved single room, or one of its stage choices (L&D A-C).
 * `ids` (school admins) additionally requires the chart to be in the authorized directory. Never matches a patient
 * named by a different patientId param.
 */
const listedRoomMatch = (list: Patient[], roomId: number, patientId: string | null, ids: ReadonlySet<string> | null): Patient | null => {
  const matches = list.filter((p) => (!patientId || p.id === patientId) && (!ids || ids.has(p.id)) && (p.roomId === roomId || p.roomChoices?.some((c) => c.id === roomId)));
  if (matches.length !== 1) return null;
  const chart = matches[0];
  const choice = chart.roomChoices?.find((c) => c.id === roomId);
  return choice ? { ...chart, roomId, room: choice.label } : chart;
};

export default function EmrDashboard() {
  const { profile, user, activeSchoolId } = useAuthStore();
  const [searchParams, setSearchParams] = useSearchParams();
  // Tab choice is navigation state, not chart/draft state. Keep a current address
  // for asynchronous legacy-link pinning; a read started on Vitals must not
  // restore that stale tab after the user has explicitly selected Notes.
  const latestSearchParams = useRef(searchParams);
  latestSearchParams.current = searchParams;
  const setActiveTab = useCallback((tab: string) => {
    const next = new URLSearchParams(latestSearchParams.current);
    next.set('tab', tab);
    latestSearchParams.current = next;
    setSearchParams(next, { replace: true });
  }, [setSearchParams]);
  const showAdminLayout = useMemo(() => hasAdminAccess(profile), [profile]);
  // Admin EMR list/search/open use the same server-authorized directory as Admin > Patients (see emrChartScope.ts).
  const directoryScope = useMemo(() => emrDirectoryScope(profile, activeSchoolId), [profile, activeSchoolId]);
  const directoryKey = emrDirectoryScopeKey(user?.id, directoryScope);
  const chartLink = useMemo(() => parseEmrChartLink(searchParams), [searchParams]);
  // Chart context: account, role, school scope (profile school + Super Admin picker) and chart-link params.
  // Any change starts a new epoch: list, selection, directory and denial reset at once and every read started
  // under an older epoch is ignored (late success, denial or error alike). Tab changes are not part of it.
  const chartContext = useChartContextEpoch(
    JSON.stringify([user?.id ?? null, profile?.id ?? null, profile?.role ?? null, profile?.school_id ?? null, directoryKey, chartLink.key]),
  );
  const { epoch: chartEpoch, epochRef: chartEpochRef, capture: captureChartContext, isCurrent: isCurrentChartContext } = chartContext;
  // Loaded chart list ids (null = Super Admin full access); null state = list not loaded yet for this context.
  const [directory, setDirectory] = useEpochState<{ ids: ReadonlySet<string> | null } | null>(chartEpochRef, chartEpoch, null);
  const assignmentId = chartLink.ok ? chartLink.assignmentId ?? undefined : undefined;
  const [selectedPatient, setSelectedPatient] = useEpochState<Patient | null>(chartEpochRef, chartEpoch, null);
  const [patients, setPatients] = useEpochState<Patient[]>(chartEpochRef, chartEpoch, NO_PATIENTS);
  // The user's explicit sidebar choice in this chart context supersedes any direct-link resolution still pending
  // (or re-run later) for the same context: the last explicit selection wins. A new link/context = new epoch.
  const sidebarPickEpochRef = useRef<string | null>(null);
  const isLinkSuperseded = useCallback(() => sidebarPickEpochRef.current === chartEpochRef.current, [chartEpochRef]);
  // Admins: the address IS the selection. A sidebar pick or stage choice pushes patientId (+ roomId when the chart has an
  // exact room; assignmentId and any previous roomId are dropped, `tab` is kept). The new address starts a new chart
  // context, which resolves it against the server-authorized directory like any direct link - so header, orders,
  // refresh, Back and Forward can never disagree. Learner cards also pin the exact attempt in the address.
  const pickChartFromSidebar = useCallback(
    (patient: Patient) => {
      if (isLearnerChartView(profile) && !patient.assignmentId) return;
      const sameChart = selectedPatient?.id === patient.id && (selectedPatient.roomId ?? null) === (patient.roomId ?? null) && selectedPatient?.assignmentId === patient.assignmentId;
      if ((showAdminLayout || patient.assignmentId) && !sameChart) {
        const next = new URLSearchParams();
        const tab = latestSearchParams.current.get('tab');
        if (tab) next.set('tab', tab);
        next.set('patientId', patient.id);
        if (patient.roomId) next.set('roomId', String(patient.roomId));
        if (patient.assignmentId) next.set('assignmentId', patient.assignmentId);
        if (next.toString() !== searchParams.toString()) {
          latestSearchParams.current = next;
          setSearchParams(next);
          return;
        }
      }
      sidebarPickEpochRef.current = chartEpochRef.current;
      setSelectedPatient(patient);
    },
    [chartEpochRef, searchParams, selectedPatient, setSearchParams, setSelectedPatient, showAdminLayout, profile],
  );
  // The last directory list loaded for THIS account/scope: shown (only) while the next address re-reads the directory,
  // so a pick does not blank the sidebar. Never shown for another account or school scope.
  const lastDirectoryListRef = useRef<{ key: string; list: Patient[] } | null>(null);
  const [labsRefreshToken, setLabsRefreshToken] = useState(0);
  // Overview vitals carry the chart isolation key they were read under (same key as the flowsheet).
  const [overviewVitalsState, setOverviewVitals] = useState<{ key: string; vital: VitalSigns | null } | null>(null);
  // Tab availability is resolved below, independently of chart loading/draft epochs.
  const [assignmentStatus, setAssignmentStatus] = useState<string | null>(null);
  const [assignmentStatusKey, setAssignmentStatusKey] = useState<string | null>(null);
  const [assignmentCaseVersion, setAssignmentCaseVersion] = useState<string | null>(null);
  const [testAssignmentError, setTestAssignmentError] = useEpochState<string | null>(chartEpochRef, chartEpoch, null);
  const forceBaseline = isSuperAdmin(profile);
  const isTestUserProfile = isTestUser(profile);
  const effectiveAssignmentId = forceBaseline
    ? undefined
    : isLearnerChartView(profile) ? selectedPatient?.assignmentId : assignmentId;
  const educatorAccess = hasAdminAccess(profile);
  // Learner and sandbox/test-user chart: staff identity is hidden in what is shown (display only; stored data unchanged).
  const learnerChartView = isLearnerChartView(profile);
  // Server-backed Monitoring: only for a learner's own assignment, only when the server says this room uses it.
  const monitoring = useEmrMonitoring(forceBaseline ? undefined : effectiveAssignmentId);
  const monitoringTab = monitoring.status === 'enabled';
  const activeTab = resolveEmrTab({
    userTab: null,
    requestedTab: searchParams.get('tab'),
    monitoring: monitoringTab ? 'available' : monitoring.status === 'loading' ? 'loading' : 'unavailable',
  });
  // Attempt state from the verified read of THIS attempt (learners/test users: only their own, see getMarAssignmentContext).
  const orderAttemptState = resolveOrderAttemptState({ assignmentId: effectiveAssignmentId, statusKey: assignmentStatusKey, status: assignmentStatus });
  const studentEmrReadOnly = !educatorAccess && orderAttemptState !== 'active';
  // The single order write decision for the Orders tab and every order write on this page (incl. automatic ones).
  const orderAccess = decideOrderWriteAccess({
    profile,
    forceBaseline,
    assignmentId: effectiveAssignmentId,
    attempt: orderAttemptState,
    patientId: selectedPatient?.id ?? '',
    roomId: selectedPatient?.roomId ?? null,
  });
  const patientRequest = useRequestIdentity(
    `${chartEpoch}:${selectedPatient?.id ?? 'none'}:${selectedPatient?.roomId ?? 'none'}:${effectiveAssignmentId ?? 'none'}`,
  );
  const { capture: capturePatientRequest, isCurrent: isCurrentPatientRequest } = patientRequest;
  // Per-chart UI scope: unsaved drafts, added custom sections, edit modes, open dialogs and per-chart reads belong to
  // exactly one chart identity: chart context (account, role, school scope, link) + patient + room/stage + attempt.
  // Any change gives a NEW scope (A -> B -> A included), so all of it reads as empty in the same render that shows the
  // next chart (nothing old is ever painted) and an earlier visit's drafts never come back. The chart body below is
  // keyed by it too, so tab components (lab/notes/orders/MAR/imaging/vitals forms and their dialogs) remount.
  // Tab switches are not part of it: same-chart drafts and dialogs survive Overview <-> Labs etc.
  const chartDraftScope = useChartContextEpoch(
    JSON.stringify([chartEpoch, selectedPatient?.id ?? null, selectedPatient?.roomId ?? null, effectiveAssignmentId ?? null]),
  );
  const { epoch: chartDraftKey, epochRef: chartDraftRef, capture: captureChartDraft, isCurrent: isCurrentChartDraft } = chartDraftScope;
  const [noteClock, setNoteClock] = useEpochState<string | undefined>(chartDraftRef, chartDraftKey, undefined);
  const [sandboxLabs, setSandboxLabs] = useEpochState(chartDraftRef, chartDraftKey, NO_LABS);
  const [medicationOrders, setMedicationOrders] = useEpochState(chartDraftRef, chartDraftKey, NO_ORDERS);
  // Overview "Active Medications": loading / error (retry) / ready (confirmed, possibly empty); `incomplete` = earlier stages of a
  // multi-stage sequence could not be fully read. Per chart (resets with it); only the newest response for this chart applies.
  const [medsState, setMedsState] = useEpochState<MedsState>(chartDraftRef, chartDraftKey, MEDS_LOADING);
  const [isEditingCustomSections, setIsEditingCustomSections] = useEpochState(chartDraftRef, chartDraftKey, false);
  const [customSectionDraft, setCustomSectionDraft] = useEpochState(chartDraftRef, chartDraftKey, NO_SECTIONS);
  const [customSectionErrors, setCustomSectionErrors] = useEpochState(chartDraftRef, chartDraftKey, NO_SECTION_ERRORS);
  const [imageUploadState, setImageUploadState] = useEpochState(chartDraftRef, chartDraftKey, NO_UPLOADS);
  const [modalContent, setModalContent] = useEpochState<{ type: 'image' | 'text'; content: string; title: string } | null>(
    chartDraftRef,
    chartDraftKey,
    null,
  );
  // The Overview vitals editor/notice also carry the vitals isolation key they were created under.
  const [vitalsEditorState, setVitalsEditor] = useEpochState<OverviewVitalsEditor | null>(chartDraftRef, chartDraftKey, null);
  const [vitalsNoticeState, setVitalsNotice] = useEpochState<{ key: string; text: string } | null>(chartDraftRef, chartDraftKey, null);
  // Chart isolation key for Overview vitals: account + patient + room (stage) + attempt, shared with the flowsheet.
  const accountId = user?.id ?? profile?.id ?? null;
  const vitalsKey = flowsheetIsolationKey({
    accountId,
    patientId: selectedPatient?.id ?? '',
    roomId: selectedPatient?.roomId ?? null,
    assignmentId: effectiveAssignmentId ?? null,
  });
  const vitalsKeyRef = useRef(vitalsKey);
  vitalsKeyRef.current = vitalsKey; // updated during render so a response arriving before effects run is already stale
  const vitalsControllerRef = useRef<AbortController | null>(null);
  const vitalsInFlightKey = useRef<string | null>(null);
  const vitalsEditorSeq = useRef(0);
  const stageFeed = useStageFeed(vitalsKey, selectedPatient?.room, selectedPatient?.roomId, selectedPatient?.id, effectiveAssignmentId);
  const openingVitals = overviewVitalsState?.key === vitalsKey ? overviewVitalsState.vital : null;
  const overviewVitals = reachedRows(stageFeed, openingVitals ?? undefined, effectiveAssignmentId).at(-1) ?? openingVitals;
  // One resolved weight for the header (admin + learner): the shared, cutoff-scoped vitals read for this chart, the same
  // entry the Vitals tab shows. A failed read is "Unavailable" + Retry (never the patient record).
  const { weight: headerWeight, retry: retryHeaderWeight, bmi: patientBMI } = useResolvedPatientWeight(
    selectedPatient,
    effectiveAssignmentId,
    selectedPatient?.roomId ?? null,
  );
  const headerCode = codeStatusDisplay(selectedPatient?.codeStatus);
  const vitalsEditor = vitalsEditorState?.key === vitalsKey ? vitalsEditorState : null;
  const vitalsNotice = vitalsNoticeState?.key === vitalsKey ? vitalsNoticeState.text : null;
  // Super Admin authoring of one concrete room (no learner attempt); writes go through the audited flowsheet RPCs.
  const overviewVitalsEditable = isSuperAdmin(profile) && typeof selectedPatient?.roomId === 'number' && !effectiveAssignmentId;
  const isCurrentVitals = (requestKey: string, signal: AbortSignal) => !signal.aborted && vitalsKeyRef.current === requestKey;
  const [showMedModal, setShowMedModal] = useEpochState(chartDraftRef, chartDraftKey, false);
  const [medForm, setMedForm] = useEpochState(chartDraftRef, chartDraftKey, EMPTY_MED_FORM);
  const [ioModalOpen, setIoModalOpen] = useEpochState(chartDraftRef, chartDraftKey, false);
  const [ioForm, setIoForm] = useEpochState(chartDraftRef, chartDraftKey, EMPTY_IO_FORM);
  const [imagingRefreshToken, setImagingRefreshToken] = useState(0);
  // Disable sandbox mode - everyone should fetch from database
  // Superadmins see baseline scope, students see baseline + room + assignment scope
  const isSandbox = false;
  const [sandboxLabForm, setSandboxLabForm] = useEpochState(chartDraftRef, chartDraftKey, EMPTY_SANDBOX_LAB_FORM);
  const [baselineLabSetId, setBaselineLabSetId] = useEpochState(chartDraftRef, chartDraftKey, '');
  const [baselineRelativeHours, setBaselineRelativeHours] = useEpochState(chartDraftRef, chartDraftKey, '12');
  // '' = not edited on this chart: the default (12 h before this chart was opened) is shown and used.
  const [baselineLabTimestampDraft, setBaselineLabTimestamp] = useEpochState(chartDraftRef, chartDraftKey, '');
  const baselineDefaultTimestampRef = useRef<{ scope: string; value: string; run: string } | null>(null);
  if (baselineDefaultTimestampRef.current?.scope !== chartDraftKey) {
    baselineDefaultTimestampRef.current = { scope: chartDraftKey, value: defaultBaselineLabTimestamp(12), run: crypto.randomUUID?.() ?? String(Date.now()) };
  }
  // Automatic sets are private to this chart visit and time interval. A typed ID stays explicit.
  const historicalSet = baselineLabSetId.trim() || `prior-${baselineRelativeHours}h-${baselineDefaultTimestampRef.current.run}`;
  const baselineLabTimestamp = baselineLabTimestampDraft || baselineDefaultTimestampRef.current.value;
  const [labSaveError, setLabSaveError] = useEpochState(chartDraftRef, chartDraftKey, '');
  // This form writes to the shared patient. Never let a room-specific
  // history silently mask an edit, including after a slow generation.
  const allowSharedLabSave = async (chart: Patient, current: () => boolean) => {
    if (!current()) return false;
    if (chart.roomChoices && chart.roomChoices.length > 1) {
      setLabSaveError('This chart spans multiple stages. Select a stage and edit its opening lab sets in Labs.');
      return false;
    }
    if (!chart.roomId) {
      setLabSaveError('Choose a linked room to verify its lab history first.');
      return false;
    }
    try {
      const published = await emrApi.getOpeningLabHistory(chart.id, chart.roomId);
      if (!current()) return false;
      if (published) {
        setLabSaveError('This room uses opening lab sets. Open room labs to edit results for new attempts.');
        return false;
      }
      return true;
    } catch {
      if (current()) setLabSaveError('Could not verify the room lab history. Keep your draft and retry.');
      return false;
    }
  };
  const [isSavingSandboxLab, setIsSavingSandboxLab] = useEpochState(chartDraftRef, chartDraftKey, false);
  const selectedPatientRef = useRef(selectedPatient);
  selectedPatientRef.current = selectedPatient;
  // null = not edited on this chart: shows the open chart's own values (never the previous chart's).
  const [baselineEditFormDraft, setBaselineEditFormDraft] = useEpochState<BaselineEditForm | null>(chartDraftRef, chartDraftKey, null);
  const baselineEditForm = baselineEditFormDraft ?? baselineEditFormFor(selectedPatient);
  const setBaselineEditForm = useCallback(
    (next: BaselineEditForm | ((prev: BaselineEditForm) => BaselineEditForm)) =>
      setBaselineEditFormDraft((prev) => {
        const base = prev ?? baselineEditFormFor(selectedPatientRef.current);
        return typeof next === 'function' ? next(base) : next;
      }),
    [setBaselineEditFormDraft],
  );
  const [roomMeta, setRoomMeta] = useEpochState<RoomMeta | null>(chartDraftRef, chartDraftKey, null);
  const patientAge = displayAge(selectedPatient);

  const isAdminViewer = hasAdminAccess(profile);
  const sidebarPatients =
    patients === NO_PATIENTS && isAdminViewer && lastDirectoryListRef.current?.key === directoryKey ? lastDirectoryListRef.current.list : patients;
  const linkRejectedMessage = !isAdminViewer
    ? LEARNER_LINK_DENIED_MESSAGE
    : canOpenChartOutsideDirectory(profile)
      ? EMR_CHART_LINK_INVALID_MESSAGE
      : EMR_CHART_NOT_AVAILABLE_MESSAGE;

  // Chart list for this context (assignment scope, admin directory, or learner assignments).
  useEffect(() => {
    let cancelled = false;
    const token = captureChartContext();
    const stale = () => cancelled || !isCurrentChartContext(token);
    void (async () => {
      if (!user) return; // signed out: the epoch changed, so list/selection/denial already read as empty
      if (!chartLink.ok) setTestAssignmentError(linkRejectedMessage);
      if (isLearnerChartView(profile)) {
        try {
          const data = await emrApi.listPatientsForStudent(user.id, {
            sandboxOnly: isTestUserProfile, schoolId: profile?.school_id,
            pinnedAssignmentId: chartLink.ok ? chartLink.assignmentId : null,
          });
          if (stale()) return;
          setPatients(data);
          setDirectory({ ids: new Set(data.map(patient => patient.id)) });
          if (!chartLink.ok) { setSelectedPatient(null); return; }
          const matches = chartLink.hasTarget ? data.filter(patient =>
            (!chartLink.patientId || patient.id === chartLink.patientId)
            && (chartLink.roomId === null || patient.roomId === chartLink.roomId)
            && (!chartLink.assignmentId || patient.assignmentId === chartLink.assignmentId)) : data.slice(0, 1);
          // Assignment links must still provide their exact room. Patient-only
          // links shared by stages are ambiguous, never "first chart wins".
          if ((chartLink.assignmentId && chartLink.roomId === null) || matches.length !== 1) {
            setSelectedPatient(null);
            if (chartLink.hasTarget) setTestAssignmentError(LEARNER_LINK_DENIED_MESSAGE);
          } else {
            const target = matches[0];
            // Pin even the initial/default stage or a legacy room-only link.
            // A reload must not silently switch to a newer retry of that stage.
            if (!chartLink.assignmentId && target.assignmentId && target.roomId) {
              const next = new URLSearchParams();
              const tab = latestSearchParams.current.get('tab');
              if (tab) next.set('tab', tab);
              next.set('patientId', target.id); next.set('roomId', String(target.roomId));
              next.set('assignmentId', target.assignmentId);
              latestSearchParams.current = next;
              setSearchParams(next, { replace: true });
              return;
            }
            const scope = target.assignmentId && target.roomId ? await emrApi.getMarAssignmentContext(
              target.assignmentId, user.id, profile?.role, profile?.school_id, target.roomId,
            ) : null;
            if (stale()) return;
            if (!scope || scope.assignmentId !== target.assignmentId || scope.patientId !== target.id
              || scope.roomId !== target.roomId || (profile?.school_id && scope.schoolId !== profile.school_id)) {
              setSelectedPatient(null); setTestAssignmentError(LEARNER_LINK_DENIED_MESSAGE);
            } else { setSelectedPatient(target); setTestAssignmentError(null); }
          }
        } catch (error) {
          if (stale()) return;
          console.error('Error loading released stage attempts', error);
          setPatients([]); setSelectedPatient(null);
          setTestAssignmentError('Released stage assignments could not be loaded. Reload to try again.');
        }
        return;
      }
      // Assignment routes are scoped by the assignment, room, patient, and
      // school before the chart is allowed to render. This prevents a shared
      // stage URL or a stale broad list from selecting another patient's room.
      if (chartLink.ok && chartLink.assignmentId && chartLink.roomId !== null) {
        const deny = () => {
          setPatients([]);
          setSelectedPatient(null);
          setTestAssignmentError(ASSIGNMENT_LINK_DENIED_MESSAGE);
        };
        const routeRoomId = chartLink.roomId;
        try {
          const scope = await emrApi.getMarAssignmentContext(
            chartLink.assignmentId,
            user.id,
            profile?.role,
            profile?.school_id,
            routeRoomId,
          );
          if (stale()) return;
          const patient = scope ? atCaseStart(await emrApi.getPatientByRoomId(routeRoomId), scope.caseStart) : null;
          if (stale()) return;
          // Room, patient and assignment must all name the same chart; any disagreement is rejected.
          if (
            !scope ||
            !patient ||
            patient.id !== scope.patientId ||
            (scope.roomId !== undefined && scope.roomId !== null && Number(scope.roomId) !== routeRoomId) ||
            (chartLink.patientId && chartLink.patientId !== patient.id)
          ) {
            deny();
            return;
          }
          setPatients([patient]);
          setSelectedPatient(patient);
          setDirectory({ ids: new Set([patient.id]) });
        } catch (error) {
          if (stale()) return;
          console.error('Error loading assignment chart', error);
          deny();
        }
        return;
      }
      if (chartLink.ok && chartLink.assignmentId) {
        setPatients([]);
        setSelectedPatient(null);
        setTestAssignmentError('This assignment link is missing its authorized room scope.');
        return;
      }
      if (isAdminViewer) {
        let data: Patient[];
        try {
          // Every address change (pick, Back, Forward, refresh) is a new chart context and re-reads the authorized
          // directory, so access is revalidated each time.
          data =
            directoryScope.kind === 'school'
              ? await emrApi.listPatientDirectory(directoryScope.schoolId)
              : directoryScope.kind === 'all'
                ? await emrApi.listPatients()
                : [];
        } catch (error) {
          if (stale()) return;
          console.error('Error loading EMR patient directory', error);
          setPatients([]);
          setSelectedPatient(null);
          setDirectory({ ids: new Set() });
          setTestAssignmentError(EMR_DIRECTORY_UNAVAILABLE_MESSAGE);
          return;
        }
        if (stale()) return;
        setTestAssignmentError((prev) => (prev === EMR_DIRECTORY_UNAVAILABLE_MESSAGE ? null : prev));
        lastDirectoryListRef.current = { key: directoryKey, list: data };
        setPatients(data);
        setDirectory({ ids: directoryScope.kind === 'all' ? null : new Set(data.map((p) => p.id)) });
        if (!data.length) setSelectedPatient(null);
        else if (!chartLink.hasTarget) setSelectedPatient((prev) => (prev && data.some((p) => p.id === prev.id) ? prev : data[0]));
        return;
      }

      let data: Patient[];
      try {
        data = await emrApi.listPatientsForStudent(user.id);
      } catch (error) {
        if (stale()) return;
        console.error('Error loading assigned charts', error);
        data = [];
      }
      if (stale()) return;
      setPatients(data);
      setDirectory({ ids: new Set(data.map((p) => p.id)) });
      if (!data.length) setSelectedPatient(null);
      else if (!chartLink.hasTarget) setSelectedPatient((prev) => (prev && data.some((p) => p.id === prev.id) ? prev : data[0]));
    })();
    return () => {
      cancelled = true;
    };
    // Keyed on the chart context (not the whole query string): tab params never reload or clear the chart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartEpoch, isAdminViewer]);

  // Chart links (patientId / roomId without an assignment): resolve exactly one chart or show why none opened.
  useEffect(() => {
    if (!chartLink.ok || chartLink.assignmentId || isLearnerChartView(profile)) return; // exact learner attempts resolve above
    const { patientId: patientIdParam, roomId: roomIdParam } = chartLink;
    if (!patientIdParam && roomIdParam === null) return;
    if (isLinkSuperseded()) return; // the user already picked a chart from the sidebar in this context
    let cancelled = false;
    const token = captureChartContext();
    const stale = () => cancelled || !isCurrentChartContext(token) || isLinkSuperseded();
    const deny = (message: string) => {
      setSelectedPatient(null);
      setTestAssignmentError(message);
    };
    const open = (found: Patient) => {
      // A room link into a chart shared by several stages keeps the stage choices of the directory entry.
      const listed = patients.find((p) => p.id === found.id);
      const patient =
        listed && (listed.roomChoices || listed.roomStagesUnverified)
          ? { ...found, roomChoices: found.roomChoices ?? listed.roomChoices, roomStagesUnverified: found.roomStagesUnverified ?? listed.roomStagesUnverified }
          : found;
      setTestAssignmentError(null);
      setPatients((prev) => (prev.some((p) => p.id === patient.id) ? prev : [...prev, patient]));
      setSelectedPatient(patient);
    };

    if (!isAdminViewer) {
      if (!directory) return; // assigned charts not loaded yet for this context
      const matches = patients.filter(
        (patient) =>
          (!patientIdParam || patient.id === patientIdParam) && (roomIdParam === null || patient.roomId === roomIdParam),
      );
      // Exactly one assigned chart, never "the first of several".
      if (matches.length === 1) setSelectedPatient(matches[0]);
      else deny(LEARNER_LINK_DENIED_MESSAGE);
      return;
    }

    // School admin direct links: only charts in the server-authorized directory, checked BEFORE any chart body
    // is fetched. A Super Admin keeps full access (falls through to the unrestricted lookups below).
    if (!canOpenChartOutsideDirectory(profile)) {
      if (!directory) return;
      const ids = directory.ids ?? new Set<string>();
      if (roomIdParam === null) {
        const matches = patientIdParam && ids.has(patientIdParam) ? patients.filter((p) => p.id === patientIdParam) : [];
        if (matches.length === 1) setSelectedPatient(matches[0]);
        else deny(EMR_CHART_NOT_AVAILABLE_MESSAGE);
        return;
      }
      // A room the authorized directory itself resolved (single link or one of a shared chart's stages) opens locally.
      const fromDirectory = listedRoomMatch(patients, roomIdParam, patientIdParam, ids);
      if (fromDirectory) {
        open(fromDirectory);
        return;
      }
      void (async () => {
        try {
          const room = directoryScope.kind === 'school' ? await emrApi.getRoomScope(roomIdParam) : null;
          if (stale()) return;
          if (
            !room ||
            directoryScope.kind !== 'school' ||
            !isRoomLinkInDirectory(room, directoryScope.schoolId, ids) ||
            (patientIdParam && room.patient_id !== patientIdParam)
          ) {
            deny(EMR_CHART_NOT_AVAILABLE_MESSAGE);
            return;
          }
          const patient = await emrApi.getPatientByRoomId(roomIdParam);
          if (stale()) return;
          if (!patient || patient.id !== room.patient_id) deny(EMR_CHART_NOT_AVAILABLE_MESSAGE);
          else open(patient);
        } catch (error) {
          if (stale()) return;
          console.error('Error opening EMR chart link', error);
          deny(EMR_CHART_NOT_AVAILABLE_MESSAGE);
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    // Super Admin: full access by direct link, but room and patient must still name the same chart.
    if (roomIdParam !== null) {
      const fromList = listedRoomMatch(patients, roomIdParam, patientIdParam, null);
      if (fromList) {
        open(fromList);
        return;
      }
    }
    if (roomIdParam === null) {
      const listed = patients.filter((p) => p.id === patientIdParam);
      if (listed.length === 1) {
        setSelectedPatient(listed[0]);
        return;
      }
    }
    void (async () => {
      try {
        const patient =
          roomIdParam !== null ? await emrApi.getPatientByRoomId(roomIdParam) : await emrApi.getPatient(patientIdParam as string);
        if (stale()) return;
        // Keep the list (clearing it re-ran this effect in a loop) and say why nothing opened.
        if (!patient || (patientIdParam && patient.id !== patientIdParam)) {
          deny(EMR_CHART_LINK_INVALID_MESSAGE);
          return;
        }
        open(patient);
        if (roomIdParam === null) {
          setBaselineEditForm({
            firstName: patient.firstName,
            lastName: patient.lastName,
            mrn: patient.mrn,
            roomNumber: patient.room ?? '',
          });
        }
      } catch (error) {
        if (stale()) return;
        console.error('Error opening EMR chart link', error);
        deny(EMR_CHART_LINK_INVALID_MESSAGE);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartEpoch, directory, isAdminViewer, patients]);

  useEffect(() => {
    if (!selectedPatient) return;

    const request = capturePatientRequest();
    setRoomMeta(null);
    setBaselineEditForm({
      firstName: selectedPatient.firstName,
      lastName: selectedPatient.lastName,
      mrn: selectedPatient.mrn,
      roomNumber: selectedPatient.room ?? '',
    });

    void (async () => {
      if (selectedPatient.roomId) {
        const { data } = await supabase
          .from('rooms')
          .select('id, room_number, emr_context, specialty_id, specialty_ids')
          .eq('id', selectedPatient.roomId)
          .maybeSingle();
        if (data) {
          let deliveryNote = '';
          const specialties = await fetchSpecialtiesForRoom({
            specialty_id: data.specialty_id,
            specialty_ids: data.specialty_ids,
          });
          if (!isCurrentPatientRequest(request)) return;
          const isObgyn = hasObgynSpecialty(specialties);
          if (typeof data.emr_context === 'string') {
            try {
              const parsed = JSON.parse(data.emr_context) as { delivery_note?: unknown };
              if (typeof parsed.delivery_note === 'string') {
                deliveryNote = parsed.delivery_note;
              }
            } catch {
              // ignore non-JSON context
            }
          }
          if (!isCurrentPatientRequest(request)) return;
          setRoomMeta({ id: data.id, room_number: data.room_number, delivery_note: deliveryNote, isObgyn });
          setBaselineEditForm((prev) => ({ ...prev, roomNumber: data.room_number }));
        }
      }
    })();
  }, [selectedPatient, effectiveAssignmentId, capturePatientRequest, isCurrentPatientRequest, setBaselineEditForm, setRoomMeta]);

  // Active medications: read on opening a chart and again EVERY time Overview is shown (a medication discontinued in Orders
  // must not linger). A pending or failed read is never "No active orders in the Medication category"; a late response from another chart,
  // or from before a local change, is discarded (and re-read).
  const medsLoadSeq = useRef(0);
  const medsMutations = useRef(0);
  const loadMedications = useCallback(async (): Promise<void> => {
    if (!selectedPatient) return;
    const request = capturePatientRequest();
    const seq = ++medsLoadSeq.current;
    const mutationsAtStart = medsMutations.current;
    setMedsState(MEDS_LOADING);
    let unavailable = false;
    let incomplete: string | null = null;
    try {
      // Bounded like the Orders tab: a read that never answers becomes the error state with Retry (a later reply is ignored).
      const orders = await withTimeout(
        emrApi.listOrders(
          selectedPatient.id,
          effectiveAssignmentId,
          selectedPatient.roomId ?? null,
          () => { unavailable = true; },
          educatorAccess ? (reason) => { incomplete = reason; } : undefined,
        ),
        ORDERS_LOAD_TIMEOUT_MS,
        'Active medications load',
      );
      if (!isCurrentPatientRequest(request) || seq !== medsLoadSeq.current) return; // another chart / a newer read
      if (unavailable || !Array.isArray(orders)) throw new Error('Orders were unavailable.');
      if (mutationsAtStart !== medsMutations.current) { void loadMedications(); return; } // raced a local change: read again
      setMedicationOrders(orders.filter((order) => order.category === 'Medication' && order.status === 'Active'));
      setMedsState({ status: 'ready', incomplete });
    } catch (error) {
      if (!isCurrentPatientRequest(request) || seq !== medsLoadSeq.current) return;
      console.error('Could not load active medications', error);
      setMedsState({ status: 'error', incomplete: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPatient?.id, selectedPatient?.roomId, effectiveAssignmentId, educatorAccess, capturePatientRequest, isCurrentPatientRequest]);
  useEffect(() => {
    if (!selectedPatient || activeTab !== 'overview') return;
    void loadMedications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedPatient?.id, selectedPatient?.roomId, effectiveAssignmentId, activeTab]);

  const selectedPatientId = selectedPatient?.id ?? null;
  const selectedRoomId = selectedPatient?.roomId ?? null;
  /** Latest Overview reading for one chart; dropped unless that chart (key) is still the one open. */
  const loadOverviewVitals = useCallback(
    async (requestKey: string, signal: AbortSignal): Promise<VitalSigns | null | undefined> => {
      if (!selectedPatientId) return undefined;
      let vitals: VitalSigns[];
      try {
        vitals = sortVitalsLatestFirst(
          await emrApi.listFlowsheetVitals(selectedPatientId, effectiveAssignmentId, selectedRoomId, { signal }),
        );
      } catch (error) {
        if (signal.aborted || vitalsKeyRef.current !== requestKey) return undefined;
        console.error('Error fetching overview vitals', error);
        setOverviewVitals({ key: requestKey, vital: null }); // failed read: no overview values (header shows Unavailable)
        return null;
      }
      if (signal.aborted || vitalsKeyRef.current !== requestKey) return undefined; // late read for another chart
      const latest = selectLatestVitals(vitals, effectiveAssignmentId) ?? null;
      setOverviewVitals({ key: requestKey, vital: latest });
      publishChartVitals({ patientId: selectedPatientId, assignmentId: effectiveAssignmentId, roomId: selectedRoomId }, vitals);
      return latest;
    },
    [selectedPatientId, selectedRoomId, effectiveAssignmentId],
  );

  // Key change (patient, room/stage, attempt, account, sign-out): abort in-flight vitals requests, close the editor,
  // drop its draft and any notice, then read the new chart.
  useEffect(() => {
    const controller = new AbortController();
    vitalsControllerRef.current = controller;
    vitalsInFlightKey.current = null;
    setVitalsEditor(null);
    setVitalsNotice(null);
    setOverviewVitals(null);
    void loadOverviewVitals(vitalsKey, controller.signal);
    return () => controller.abort();
  }, [vitalsKey, loadOverviewVitals, setVitalsEditor, setVitalsNotice]);

  // Learner attempts come only from the verified released-stage directory or
  // its explicitly pinned historical link. Browsing never resolves by patient,
  // prefers a MAR-versioned retry, or creates a sandbox assignment.
  const testAssignmentPending = Boolean(
    isTestUserProfile && selectedPatient?.roomId && !effectiveAssignmentId,
  );

  // Assignment status of the learner's own attempt: read when the attempt opens and RE-CHECKED when the user returns to this
  // window, the browser reconnects, or another window of this browser confirms the completion (the signal carries only the
  // assignment id; the status is always re-read from the server). While a re-check runs, the browser is offline, or the check
  // failed, order actions are suspended (an open form and its draft stay for the same active attempt). Only the newest reply
  // for the open attempt applies; a stalled check times out and can be retried.
  // idle = the newest read confirmed this attempt; checking = a read is in flight; failed = the read failed or timed out;
  // stale = pending reads were invalidated (tab hidden, page hidden, offline) and no newer read has confirmed anything yet.
  const [attemptCheck, setAttemptCheck] = useState<'idle' | 'checking' | 'failed' | 'stale'>('idle');
  const [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && navigator.onLine === false);
  const attemptCheckSeq = useRef(0);
  const offlineRef = useRef(offline); // automatic reads are skipped while offline ...
  const pageHiddenRef = useRef(false); // ... and between pagehide and pageshow
  offlineRef.current = offline;
  const attemptCheckEnabled = Boolean(effectiveAssignmentId && !forceBaseline && selectedPatient?.roomId && user);
  const selectedPatientIdForCheck = selectedPatient?.id ?? null;
  const selectedRoomIdForCheck = selectedPatient?.roomId ?? null;
  const readAttemptStatus = useCallback(async (mode: 'initial' | 'recheck'): Promise<void> => {
    if (!effectiveAssignmentId || forceBaseline || !selectedPatientIdForCheck || !selectedRoomIdForCheck || !user) return;
    const seq = ++attemptCheckSeq.current;
    const assignmentKey = effectiveAssignmentId;
    const activeChart = captureChartDraft();
    setAttemptCheck('checking'); // a newer read supersedes any read still pending (its reply is ignored)
    try {
      let lookupFailure: string | null = null;
      const scope = await withTimeout(
        emrApi.getMarAssignmentContext(assignmentKey, user.id, profile?.role, profile?.school_id, selectedRoomIdForCheck, {
          onUnconfirmed: (reason) => { lookupFailure = reason; },
        }),
        ORDERS_LOAD_TIMEOUT_MS,
        'Assignment status check',
      );
      if (seq !== attemptCheckSeq.current || !isCurrentChartDraft(activeChart)) return; // another attempt/chart or a newer check owns the result
      // A FAILED lookup, or an empty/missing status, is UNCONFIRMED - never "not yours" and never a status: the catch below
      // keeps the last confirmed status, keeps the draft, pauses actions and offers Retry check.
      if (lookupFailure) throw new Error(`Assignment status unconfirmed: ${lookupFailure}.`);
      if (scope && !scope.status?.trim()) throw new Error('Assignment status unconfirmed: the status is empty.');
      // The newest reply must name THIS attempt, school, stage and patient; anything else is a confirmed mismatch: unresolved
      // (read-only, the unsent form is cleared), never "active". A learner in a class needs a matching school.
      const matches = Boolean(scope)
        && scope!.assignmentId === assignmentKey
        && scope!.patientId === selectedPatientIdForCheck
        && scope!.roomId === selectedRoomIdForCheck
        && (!profile?.school_id || scope!.schoolId === profile.school_id);
      if (!scope || !matches) {
        setNoteClock(undefined);
        setAssignmentStatus(null);
        setAssignmentCaseVersion(null);
        setAssignmentStatusKey(assignmentKey);
      } else {
        setNoteClock(scope.attemptStartedAt);
        setAssignmentStatus(scope.status);
        setAssignmentStatusKey(assignmentKey);
        // scenario_baseline_version is not a MAR case key. Only the immutable
        // case_key_version can authorize an assignment snapshot read.
        setAssignmentCaseVersion(scope.caseVersion);
      }
      setAttemptCheck('idle');
    } catch (error) {
      if (seq !== attemptCheckSeq.current) return;
      console.error(mode === 'initial' ? 'Could not read the assignment status' : 'Could not re-check the assignment status', error);
      setAttemptCheck('failed'); // the last confirmed status stays; actions stay suspended until a check succeeds
    }
  }, [effectiveAssignmentId, forceBaseline, selectedPatientIdForCheck, selectedRoomIdForCheck, user, profile?.role, profile?.school_id, captureChartDraft, isCurrentChartDraft, setNoteClock]);
  useEffect(() => {
    setAssignmentStatus(null);
    setAssignmentStatusKey(null);
    setNoteClock(undefined);
    setAssignmentCaseVersion(null);
    setAttemptCheck('idle');
    if (!attemptCheckEnabled) return;
    if (offlineRef.current || pageHiddenRef.current) {
      setAttemptCheck('stale'); // no automatic read now; the reconnect / pageshow / Retry check reads it
    } else {
      void readAttemptStatus('initial');
    }
    return () => {
      attemptCheckSeq.current += 1; // a reply for the previous attempt/chart/account is ignored
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveAssignmentId, forceBaseline, profile?.role, profile?.school_id, selectedPatientIdForCheck, selectedRoomIdForCheck, user?.id]);
  const recheckAttempt = useCallback(() => {
    if (!attemptCheckEnabled) return;
    void readAttemptStatus('recheck');
  }, [attemptCheckEnabled, readAttemptStatus]);
  useEffect(() => {
    if (!attemptCheckEnabled) return;
    // Returning (focus, visible, pageshow incl. back/forward-cache restore) or reconnecting ALWAYS starts a newer read, which
    // supersedes any read still pending: the old reply is ignored whatever it says. Hiding the page or going offline
    // invalidates pending reads at once; orders stay paused until a newer read confirms this attempt.
    const invalidate = () => {
      attemptCheckSeq.current += 1;
      setAttemptCheck('stale');
    };
    // Automatic reads are skipped while offline or between pagehide and pageshow (they would only stall or fail);
    // the reconnect / pageshow handlers start the next one. The manual Retry check always reads.
    const autoRecheck = () => {
      if (offlineRef.current || pageHiddenRef.current) return;
      recheckAttempt();
    };
    const onReturn = () => {
      if (document.visibilityState === 'hidden') return;
      autoRecheck();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') invalidate();
      else autoRecheck();
    };
    const onPageShow = () => {
      pageHiddenRef.current = false;
      onReturn();
    };
    const onPageHide = () => {
      pageHiddenRef.current = true;
      invalidate();
    };
    const onOnline = () => {
      offlineRef.current = false;
      setOffline(false);
      autoRecheck();
    };
    const onOffline = () => {
      offlineRef.current = true;
      setOffline(true);
      invalidate();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onReturn);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const unsubscribe = subscribeAssignmentCompleted((completedId) => {
      if (completedId === effectiveAssignmentId) autoRecheck();
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onReturn);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      unsubscribe();
    };
  }, [attemptCheckEnabled, effectiveAssignmentId, recheckAttempt]);
  const orderActionsSuspended: 'checking' | 'offline' | 'check_failed' | null = !attemptCheckEnabled
    ? null
    : offline
      ? 'offline'
      : attemptCheck === 'checking' && assignmentStatusKey === effectiveAssignmentId
        ? 'checking'
        : attemptCheck === 'failed' || attemptCheck === 'stale'
          ? 'check_failed' // unconfirmed: Retry check is offered
          : null;

  const startEditCustomSections = () => {
    if (!selectedPatient) return;
    setCustomSectionDraft(
      selectedPatient.customOverviewSections?.map((section) => ({ ...section })) ?? [],
    );
    setIsEditingCustomSections(true);
    setCustomSectionErrors({});
    setImageUploadState({});
  };

  const handleSaveCustomSections = async () => {
    if (!selectedPatient) return;
    const normalizeImageUrl = (value: string) => {
      const trimmed = value.trim();
      if (trimmed.includes('#:~:text=')) {
        return trimmed.split('#:~:text=')[0];
      }
      return trimmed;
    };

    const isValidImageUrl = (value: string) => {
      if (value.startsWith('data:image/')) return true;
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    };

    const nextSections = customSectionDraft.map((section) => ({
      ...section,
      id: section.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())),
      title: section.title.trim(),
      content: section.content.trim(),
    }));

    const nextErrors: Record<string, string> = {};
    const normalized = nextSections.map((section) => {
      if (section.type !== 'image') return section;
      const normalizedContent = normalizeImageUrl(section.content);
      if (!normalizedContent) {
        nextErrors[section.id] = 'Image URL is required.';
        return { ...section, content: normalizedContent };
      }
      if (!isValidImageUrl(normalizedContent)) {
        nextErrors[section.id] = 'Paste a direct image URL (https://... or data:image/...).';
      }
      if (section.content.includes('#:~:text=')) {
        nextErrors[section.id] =
          'Paste a direct image URL, not a text-highlight link.';
      }
      return { ...section, content: normalizedContent };
    });

    if (Object.keys(nextErrors).length > 0) {
      setCustomSectionDraft(normalized);
      setCustomSectionErrors(nextErrors);
      return;
    }

    setCustomSectionErrors({});
    const filtered = normalized.filter((section) => section.title && section.content);

    const request = capturePatientRequest();
    const patientId = selectedPatient.id;
    const updated = await emrApi.updatePatientCustomSections(patientId, filtered);
    if (updated) {
      // By id: a late save for patient A must not re-select A (or overwrite B) if B is open now.
      setSelectedPatient((prev) => (prev?.id === patientId ? { ...prev, customOverviewSections: updated } : prev));
      setPatients((prev) =>
        prev.map((p) => (p.id === patientId ? { ...p, customOverviewSections: updated } : p)),
      );
    }
    if (!isCurrentPatientRequest(request)) return;
    setIsEditingCustomSections(false);
  };

  const handleImageUpload = async (sectionId: string, file: File | null) => {
    if (!file) return;
    if (!selectedPatient) {
      setImageUploadState((prev) => ({ ...prev, [sectionId]: { uploading: false, error: 'No patient selected.' } }));
      return;
    }
    if (!file.type.startsWith('image/')) {
      setImageUploadState((prev) => ({
        ...prev,
        [sectionId]: { uploading: false, error: 'Please select an image file.' },
      }));
      return;
    }

    setImageUploadState((prev) => ({ ...prev, [sectionId]: { uploading: true } }));
    const extension = file.name.split('.').pop() || 'png';
    const safeExtension = extension.replace(/[^a-zA-Z0-9]/g, '') || 'png';
    const path = `overview/${selectedPatient.id}/${sectionId}-${Date.now()}.${safeExtension}`;
    const request = capturePatientRequest();

    const { error: uploadError } = await supabase
      .storage
      .from('imaging_studies')
      .upload(path, file, { contentType: file.type });
    if (!isCurrentPatientRequest(request)) return; // late upload for another chart: never into this chart's draft

    if (uploadError) {
      console.error('Failed to upload overview image', uploadError);
      setImageUploadState((prev) => ({
        ...prev,
        [sectionId]: { uploading: false, error: 'Upload failed. Please try again.' },
      }));
      return;
    }

    const { data } = supabase.storage.from('imaging_studies').getPublicUrl(path);
    const publicUrl = data.publicUrl;
    setCustomSectionDraft((prev) =>
      prev.map((section) => (section.id === sectionId ? { ...section, content: publicUrl } : section)),
    );
    setCustomSectionErrors((prev) => {
      if (!prev[sectionId]) return prev;
      const next = { ...prev };
      delete next[sectionId];
      return next;
    });
    setImageUploadState((prev) => ({ ...prev, [sectionId]: { uploading: false } }));
  };

  const openVitalsEditor = () => {
    if (!overviewVitalsEditable || vitalsInFlightKey.current || vitalsEditor?.pending) return;
    setVitalsNotice(null);
    vitalsEditorSeq.current += 1;
    setVitalsEditor({
      id: vitalsEditorSeq.current,
      key: vitalsKey,
      original: overviewVitals,
      values: overviewVitals ? vitalToEditValues(overviewVitals) : {},
      errors: [],
      saving: false,
    });
  };

  const setVitalsEditorValue = (field: keyof VitalEditValues, value: string) =>
    setVitalsEditor((prev) =>
      prev && prev.key === vitalsKeyRef.current && !prev.pending ? { ...prev, values: { ...prev.values, [field]: value }, errors: [] } : prev,
    );

  // Cancel closes the editor only; a save already sent may still complete server-side and is then shown on this chart.
  const cancelVitalsEditor = () => setVitalsEditor(null);

  /**
   * Overview "Edit vitals" (Super Admin): the same audited, prospective, exact-room path as the flowsheet —
   * a correction (new version, prior value kept) of the latest reading, or a new observation when none exists —
   * through the shared confirm-after-save (lib/vitalSaveConfirmation): "saved" only after a fresh read of this chart
   * shows the returned row/version with exactly the submitted values; otherwise the editor stays open with Recheck.
   * After every await the response is dropped unless the same chart (account/patient/room/attempt) is still open.
   */
  const handleSaveVitals = async () => {
    const draft = vitalsEditor;
    const signal = vitalsControllerRef.current?.signal;
    const patientId = selectedPatient?.id;
    const roomId = selectedPatient?.roomId;
    if (!draft || !signal || !patientId || typeof roomId !== 'number' || !overviewVitalsEditable) return;
    if (vitalsInFlightKey.current || draft.saving || draft.pending) return; // single-flight; unconfirmed: Recheck/Retry only
    const requestKey = draft.key;
    if (!isCurrentVitals(requestKey, signal)) return;
    const errors = validateVitalEditValues(draft.values);
    if (errors.length) {
      setVitalsEditor({ ...draft, errors }); // draft kept
      return;
    }
    const values = dataTableUpdateToCorrectionValues(
      buildVitalUpdate(draft.original ?? ({ id: '', patientId } as VitalSigns), draft.values),
    );
    if (!Object.keys(values).length) {
      setVitalsEditor({ ...draft, errors: ['No changes to save.'] });
      return;
    }
    const pending = createPendingVitalWrite({
      chartKey: requestKey,
      patientId,
      roomId,
      intent: draft.original
        ? { kind: 'correct', vitalId: draft.original.id, baseVersion: draft.original.version ?? 1, collectedAt: draft.original.timestamp, values }
        : { kind: 'add', collectedAt: new Date().toISOString(), values },
    });
    await runVitalsWrite(draft, pending, 'save', signal);
  };

  const runVitalsWrite = async (draft: OverviewVitalsEditor, pending: PendingVitalWrite, op: 'save' | 'recheck', signal: AbortSignal) => {
    const requestKey = draft.key;
    const sameEditor = (prev: OverviewVitalsEditor | null) => !!prev && prev.key === requestKey && prev.id === draft.id;
    const isCurrent = () => isCurrentVitals(requestKey, signal);
    vitalsInFlightKey.current = requestKey;
    setVitalsEditor(
      draft.unconfirmed ? { ...draft, unconfirmed: { ...draft.unconfirmed, busy: true } } : { ...draft, saving: true, errors: [] },
    );
    const showRows = (rows?: VitalSigns[]) => {
      if (rows) {
        setOverviewVitals({
          key: requestKey,
          vital: selectLatestVitals(sortVitalsLatestFirst(rows), effectiveAssignmentId) ?? null,
        });
        // Same chart as this view (overview editing is baseline-only): the header weight follows the confirmed rows.
        if (isCurrent()) publishChartVitals({ patientId: pending.patientId, assignmentId: effectiveAssignmentId, roomId: pending.roomId }, rows);
      }
    };
    try {
      const deps = { write: writePendingVital, read: (s: AbortSignal) => readPendingVitalChart(pending, s), isCurrent, signal };
      let outcome: VitalSaveOutcome;
      try {
        outcome = op === 'recheck' ? await recheckVitalWrite(pending, deps) : await saveVitalWithConfirmation(pending, deps);
      } catch {
        outcome = isCurrent()
          ? { status: 'unconfirmed', reason: 'The save could not be confirmed.', notRecorded: false, pending }
          : { status: 'stale' };
      }
      if (outcome.status === 'stale') return; // late response for another chart: discard
      if (outcome.status === 'rejected') {
        setVitalsEditor((prev) =>
          sameEditor(prev) ? { ...prev!, saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message] } : prev,
        ); // draft kept
        if (outcome.kind === 'conflict') {
          const latest = await loadOverviewVitals(requestKey, signal);
          if (!isCurrent()) return;
          // Keep the draft, now based on the reading that is current on the server.
          if (latest !== undefined) setVitalsEditor((prev) => (sameEditor(prev) ? { ...prev!, original: latest } : prev));
        }
        return;
      }
      if (outcome.status === 'unconfirmed') {
        showRows(outcome.rows); // what the server has now (e.g. still the old reading)
        // Cancelled while saving: reopen with the draft rather than silently losing an unconfirmed write.
        setVitalsEditor((prev) =>
          sameEditor(prev) || prev === null
            ? {
                ...(prev ?? draft),
                saving: false,
                errors: [],
                pending: outcome.pending,
                unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false },
              }
            : prev,
        );
        return;
      }
      showRows(outcome.rows); // readback from the confirming server read, not local state
      setVitalsEditor((prev) => (sameEditor(prev) ? null : prev));
      setVitalsNotice({
        key: requestKey,
        text:
          pending.intent.kind === 'correct'
            ? `Correction saved (version ${outcome.row.version ?? 1}); applies to attempts started from now on.`
            : 'Observation added; applies to attempts started from now on.',
      });
    } finally {
      if (vitalsInFlightKey.current === requestKey) vitalsInFlightKey.current = null;
    }
  };

  const recheckVitals = () => {
    const draft = vitalsEditor;
    const signal = vitalsControllerRef.current?.signal;
    if (!draft?.pending || vitalsInFlightKey.current || !signal) return;
    void runVitalsWrite(draft, draft.pending, 'recheck', signal);
  };

  const retryVitals = () => {
    const draft = vitalsEditor;
    const signal = vitalsControllerRef.current?.signal;
    if (!draft?.pending || !draft.unconfirmed?.notRecorded || vitalsInFlightKey.current || !signal) return;
    void runVitalsWrite(draft, draft.pending, 'save', signal); // same request key: cannot duplicate
  };

  // Keep only an already-visited Orders panel alive across tab changes.
  // Its write gate still invalidates account/chart/attempt/access changes.
  const ordersPanelKey = JSON.stringify([user?.id, selectedPatient?.id, effectiveAssignmentId]);
  const [visitedOrdersKey, setVisitedOrdersKey] = useState<string | null>(null);
  useEffect(() => {
    if (activeTab === 'orders') setVisitedOrdersKey(ordersPanelKey);
  }, [activeTab, ordersPanelKey]);

  const fitMonitor = !showAdminLayout && activeTab === 'monitoring' && monitoringTab;
  const content = selectedPatient ? (
    <div className={fitMonitor ? 'medical-grid [&>.main-content]:flex [&>.main-content]:min-w-0 [&>.main-content]:flex-col' : 'medical-grid'} style={{ minHeight: showAdminLayout ? 'calc(100vh - 64px)' : undefined }}>
      <PatientSidebar key={directoryKey} selectedPatient={selectedPatient} onPatientSelect={pickChartFromSidebar} patients={sidebarPatients} />

      {/* Keyed by the per-chart scope: a chart change remounts the whole chart body (tab components' local drafts,
          edit modes and dialogs) in the same commit that shows the next chart. */}
      <div key={chartDraftKey} className="main-content relative" data-chart-draft-scope="">
        {/* Patient Header (sticky inside the scrolling chart column; scrolls away on short viewports, see learnerPatientBanner.ts) */}
        <div
          data-testid="emr-patient-header"
          className={showAdminLayout ? 'chart-summary bg-card border-b border-border p-6' : fitMonitor
            ? `${LEARNER_PATIENT_BANNER_CLASS} shrink-0 lg:flex lg:items-center lg:justify-between lg:gap-3 lg:py-1.5 lg:[&>div]:mt-0`
            : LEARNER_PATIENT_BANNER_CLASS}
        >
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <h1 className={showAdminLayout ? 'text-2xl font-bold text-foreground' : 'truncate text-lg font-bold sm:text-xl'}>
                {selectedPatient.lastName}, {selectedPatient.firstName}
              </h1>
              <div className={showAdminLayout ? 'chart-demographics flex items-center gap-4 mt-2 text-sm text-muted-foreground' : 'mt-1 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-sm text-slate-200'}>
                <span>MRN: {selectedPatient.mrn}</span>
                {educatorAccess && <span>DOB: {formatCalendarDate(selectedPatient.dateOfBirth)}</span>}
                <span className={showAdminLayout ? 'font-semibold text-foreground' : 'font-semibold text-white'}>Age: {patientAge ?? '—'}</span>
                <span data-testid="emr-header-weight" className={showAdminLayout ? 'font-semibold text-foreground' : 'font-semibold text-white'}>
                  {weightLabel(headerWeight)}: {headerWeight === 'loading' ? '…' : formatResolvedWeight(headerWeight)}
                </span>
                {headerWeight && headerWeight !== 'loading' && headerWeight.status === 'unavailable' && (
                  <button
                    type="button"
                    data-testid="emr-header-weight-retry"
                    aria-label="Retry loading weight"
                    onClick={retryHeaderWeight}
                    className={`rounded px-1 text-xs font-semibold underline underline-offset-2 ${showAdminLayout ? 'text-primary hover:bg-muted' : 'text-white hover:bg-white/10'}`}
                  >
                    Retry
                  </button>
                )}
                {educatorAccess && headerWeight && headerWeight !== 'loading' && headerWeight.status === 'known' && headerWeight.source === 'vitals' && headerWeight.patientRecordKg !== undefined && (
                  <span data-testid="emr-header-weight-discrepancy" className={showAdminLayout ? 'text-amber-700' : 'text-amber-200'}>
                    (patient record {formatWeightKg(headerWeight.patientRecordKg)}; charted weight shown)
                  </span>
                )}
                <span className={showAdminLayout ? 'font-semibold text-foreground' : 'font-semibold text-white'}>BMI: {patientBMI ?? '—'}</span>
                <span>{selectedPatient.gender}</span>
                <span>{selectedPatient.room ? `Room ${selectedPatient.room}` : 'No room link'}</span>
              </div>
              {selectedPatient.roomStagesUnverified && (
                <p data-testid="emr-stages-unverified" role="alert" className="mt-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  The stages of this shared chart could not be verified ({selectedPatient.roomStagesUnverified}). No stage is selected{selectedPatient.roomId ? ' except the one in the link' : ''}; stage standing orders are not shown for a guessed stage.
                </p>
              )}
              {(selectedPatient.roomChoices?.length ?? 0) > 1 && (
                <div data-testid="emr-stage-choices" role="group" aria-label="Choose a stage" className="chart-stages mt-2 flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">
                    {selectedPatient.roomId ? 'Stage:' : 'Choose a stage to view its standing orders.'}
                  </span>
                  {selectedPatient.roomChoices?.map((choice) => (
                    <Button
                      key={choice.id}
                      size="sm"
                      variant={selectedPatient.roomId === choice.id ? 'default' : 'outline'}
                      aria-pressed={selectedPatient.roomId === choice.id}
                      onClick={() => pickChartFromSidebar({ ...selectedPatient, roomId: choice.id, room: choice.label })}
                    >
                      {choice.label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            <div className="text-right">
              {showAdminLayout && !canEditCaseContent(profile) && (
                <span
                  data-testid="emr-patient-read-only"
                  title="Patient record (demographics, allergies, header) is read-only: only a Super Admin can edit, replace or delete a teaching chart."
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
                >
                  <Lock className="h-3 w-3" aria-hidden="true" />
                  Patient record · Read-only
                </span>
              )}
            </div>
          </div>

          <div className={showAdminLayout ? 'flex items-center gap-4 mt-4' : 'mt-2 flex flex-wrap items-center gap-x-4 gap-y-1'}>
            <Badge
              data-testid="emr-header-code-status"
              variant={!headerCode.documented ? 'outline' : headerCode.emphasis ? 'destructive' : 'default'}
              // Outline text is dark by default: keep "Not documented" readable on the dark learner header.
              className={!headerCode.documented && !showAdminLayout ? 'border-slate-300 text-slate-100' : undefined}
            >
              {headerCode.documented ? headerCode.label : `Code status: ${headerCode.label}`}
            </Badge>
            <div className="text-sm">
              <span className={showAdminLayout ? 'text-muted-foreground' : 'text-slate-300'}>Allergies: </span>
              <span className={showAdminLayout ? 'font-medium' : 'font-semibold text-amber-200'}>{selectedPatient.allergies.join(', ')}</span>
            </div>
          </div>
        </div>

        {/* Focus restoration after chart loading is not a tab choice. Manual
            activation still supports click, Enter and Space; arrow keys move focus. */}
        <div className={fitMonitor ? 'flex min-h-0 flex-1 flex-col px-3 py-1.5' : showAdminLayout ? 'chart-sections p-6' : 'p-3 sm:p-6'}>
          {testAssignmentPending ? (
            <div className="flex items-center justify-center p-8">
              <div className="text-center">
                <p className="text-muted-foreground">Loading your test session...</p>
              </div>
            </div>
          ) : (
          <Tabs activationMode="manual" value={activeTab} onValueChange={setActiveTab} className={fitMonitor ? 'min-h-0 w-full flex-1 gap-1.5 [&>[role=tablist]]:shrink-0' : 'w-full'}>
            <TabsList
              aria-label="Chart sections"
              className={showAdminLayout ? (monitoringTab ? 'grid w-full grid-cols-8' : 'grid w-full grid-cols-7') : `flex h-auto w-full justify-start overflow-x-auto border border-border bg-muted md:grid ${monitoringTab ? 'md:grid-cols-8' : 'md:grid-cols-7'} [&>button]:shrink-0`}
            >
              <TabsTrigger value="overview" className="flex items-center gap-2">
                <Activity className="h-4 w-4" />
                Overview
              </TabsTrigger>
              <TabsTrigger value="vitals" className="flex items-center gap-2">
                <Activity className="h-4 w-4" />
                Vitals
              </TabsTrigger>
              <TabsTrigger value="notes" className="flex items-center gap-2">
                <FileText className="h-4 w-4" />
                Notes
              </TabsTrigger>
              <TabsTrigger value="labs" className="flex items-center gap-2">
                <TestTube className="h-4 w-4" />
                Labs
              </TabsTrigger>
              <TabsTrigger value="imaging" className="flex items-center gap-2">
                <Calendar className="h-4 w-4" />
                Imaging
              </TabsTrigger>
              <TabsTrigger value="orders" className="flex items-center gap-2">
                <Pill className="h-4 w-4" />
                Orders
              </TabsTrigger>
              <TabsTrigger value="mar" className="flex items-center gap-2">
                <Pill className="h-4 w-4" />
                MAR
              </TabsTrigger>
              {monitoringTab && (
                <TabsTrigger value="monitoring" className="flex items-center gap-2">
                  <Activity className="h-4 w-4" />
                  Monitoring
                </TabsTrigger>
              )}
            </TabsList>

            <TabsContent value="overview" className="mt-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-3">
                  <h2 className="text-xl font-semibold">Overview</h2>
                  <OpenMonitorAction enabled={monitoringTab} onOpen={() => setActiveTab('monitoring')} />
                  {isSuperAdmin(profile) && (
                    <Button
                      size="sm"
                      variant={isEditingCustomSections ? 'secondary' : 'outline'}
                      onClick={startEditCustomSections}
                      className="flex items-center gap-2"
                    >
                      {isEditingCustomSections ? (
                        <>
                          <Edit className="h-4 w-4" />
                          Editing sections
                        </>
                      ) : (
                        <>
                          <Plus className="h-4 w-4" />
                          Add custom section
                        </>
                      )}
                    </Button>
                  )}
                </div>
                {isEditingCustomSections && (
                  <div className="flex gap-2">
                    <Button size="sm" variant="outline" onClick={() => setIsEditingCustomSections(false)}>
                      Cancel
                    </Button>
                    <Button size="sm" onClick={handleSaveCustomSections}>
                      Save sections
                    </Button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Activity className="h-5 w-5" />
                      Recent Vitals
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-2">
                      {/* The learner/sandbox card omits the redundant Collected row (the Vitals tab keeps every collection time). */}
                      {!learnerChartView && (
                        <div className="flex justify-between" data-testid="overview-vitals-collected">
                          <span className="text-sm text-muted-foreground">Collected</span>
                          <span className="text-sm font-medium">
                            {stageFeed?.failed ? 'Last charted · live checks unavailable' : overviewVitals?.timestamp ? 'Latest reading' : '—'}
                          </span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">Temperature</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-temperature">
                          {typeof overviewVitals?.temperature === 'number' ? `${normalizeTemperatureC(overviewVitals.temperature)}°C` : '—'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">Blood Pressure</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-bp">
                          {formatVitalValue(overviewVitals?.bloodPressureSystolic)}/{formatVitalValue(overviewVitals?.bloodPressureDiastolic)}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">Heart Rate</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-hr">
                          {formatVitalValue(overviewVitals?.heartRate)} bpm
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">Resp Rate</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-rr">
                          {formatVitalValue(overviewVitals?.respiratoryRate)} /min
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">O2 Sat</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-spo2">
                          {formatVitalValue(overviewVitals?.oxygenSaturation)}%
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-sm text-muted-foreground">Pain</span>
                        <span className="text-sm font-medium" data-testid="overview-vitals-pain">
                          {formatVitalValue(overviewVitals?.pain)}/10
                        </span>
                      </div>
                    </div>
                    {vitalsNotice && (
                      <p role="status" data-testid="overview-vitals-notice" className="mt-2 text-xs text-green-700">
                        {vitalsNotice}
                      </p>
                    )}
                    {isSuperAdmin(profile) && (
                      <Button
                        size="sm"
                        className="mt-3"
                        variant="outline"
                        onClick={openVitalsEditor}
                        disabled={!overviewVitalsEditable}
                        title={overviewVitalsEditable ? undefined : 'Vitals can be edited for a room-linked patient only.'}
                      >
                        Edit vitals
                      </Button>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Droplets className="h-5 w-5" />
                      Intake & Output
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="grid grid-cols-1 gap-4">
                      <div>
                        <h4 className="text-sm font-semibold text-muted-foreground mb-2">Intake</h4>
                        <div className="space-y-2">
                          <div className="flex justify-between">
                            <span className="text-sm text-muted-foreground">IV Fluids</span>
                            <span className="text-sm font-medium">{selectedPatient.intakeOutput?.intake?.iv || '—'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-sm text-muted-foreground">Oral Fluids</span>
                            <span className="text-sm font-medium">{selectedPatient.intakeOutput?.intake?.oral || '—'}</span>
                          </div>
                          {selectedPatient.intakeOutput?.intake?.other && (
                            <div className="flex justify-between">
                              <span className="text-sm text-muted-foreground">Other</span>
                              <span className="text-sm font-medium">{selectedPatient.intakeOutput?.intake?.other}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div>
                        <h4 className="text-sm font-semibold text-muted-foreground mb-2">Output</h4>
                        <div className="space-y-2">
                          <div className="flex justify-between">
                            <span className="text-sm text-muted-foreground">Urine</span>
                            <span className="text-sm font-medium">{selectedPatient.intakeOutput?.output?.urine || '—'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-sm text-muted-foreground">Stool</span>
                            <span className="text-sm font-medium">{selectedPatient.intakeOutput?.output?.stool || '—'}</span>
                          </div>
                          {selectedPatient.intakeOutput?.output?.other && (
                            <div className="flex justify-between">
                              <span className="text-sm text-muted-foreground">Other</span>
                              <span className="text-sm font-medium">{selectedPatient.intakeOutput?.output?.other}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      {selectedPatient.intakeOutput?.notes && (
                        <div>
                          <h4 className="text-sm font-semibold text-muted-foreground mb-2">Notes</h4>
                          <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                            {selectedPatient.intakeOutput?.notes}
                          </p>
                        </div>
                      )}
                    </div>
                    {isSuperAdmin(profile) && (
                      <Button size="sm" className="mt-3" variant="outline" onClick={() => {
                        setIoForm(selectedPatient.intakeOutput ?? { intake: { iv: '', oral: '', other: '' }, output: { urine: '', stool: '', other: '' }, notes: '' });
                        setIoModalOpen(true);
                      }}>
                        Edit intake/output
                      </Button>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <Pill className="h-5 w-5" />
                      Active Medication Orders
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {medsState.status === 'loading' ? (
                      <p className="text-sm text-muted-foreground" role="status" data-testid="meds-loading">Loading medications…</p>
                    ) : medsState.status === 'error' ? (
                      <div role="alert" data-testid="meds-error" className="flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                        <span>Active medications could not be loaded — saved medications may exist.</span>
                        <Button size="sm" variant="outline" onClick={() => void loadMedications()}>Retry</Button>
                      </div>
                    ) : medicationOrders.length ? (
                      <div className="space-y-3">
                        {medicationOrders.map((order) => (
                          <div key={order.id} className="text-sm">
                            <div className="font-medium">{order.orderName}</div>
                            <div className="text-muted-foreground">
                              {[order.dose, order.route, order.frequency].filter(Boolean).join(' • ') || 'Medication'}
                            </div>
                          </div>
                        ))}
                        {isSuperAdmin(profile) && orderAccess.allowed && (
                          <Button size="sm" variant="outline" onClick={() => setShowMedModal(true)}>
                            Add medication
                          </Button>
                        )}
                      </div>
                    ) : medsState.incomplete ? (
                      <p className="text-sm text-muted-foreground" data-testid="meds-unconfirmed">Active medications cannot be confirmed until the earlier stage history is read.</p>
                    ) : (
                      <p className="text-sm text-muted-foreground">No active orders in the Medication category.</p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                      <Button size="sm" variant="outline" onClick={() => setActiveTab('orders')}>
                        {isSuperAdmin(profile) && orderAccess.allowed ? 'Manage orders' : 'All orders'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setActiveTab('mar')}>MAR history</Button>
                    </div>
                    {medsState.status === 'ready' && medsState.incomplete && (
                      <div role="alert" data-testid="meds-history-incomplete" className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                        <span>Earlier stage history could not be fully read ({medsState.incomplete}). Medications from earlier stages may be missing.</span>
                        <Button size="sm" variant="outline" onClick={() => void loadMedications()}>Retry</Button>
                      </div>
                    )}
                  </CardContent>
                </Card>

              {activeTab === 'overview' &&
                selectedPatient.customOverviewSections?.map((section) => (
                    <Card key={section.id}>
                      <CardHeader>
                        <CardTitle>{section.title}</CardTitle>
                      </CardHeader>
                      <CardContent>
                        {section.type === 'image' ? (
                          <div 
                            className="w-full flex justify-center cursor-pointer hover:opacity-80 transition-opacity"
                            onClick={() => setModalContent({ type: 'image', content: section.content, title: section.title })}
                          >
                            <img
                              src={section.content}
                              alt={section.title}
                              className="w-full object-contain rounded border border-border"
                              style={{ maxHeight: '320px' }}
                            />
                          </div>
                        ) : (
                          <p 
                            className="text-sm text-muted-foreground whitespace-pre-wrap cursor-pointer hover:bg-muted/50 p-2 rounded transition-colors"
                            onClick={() => setModalContent({ type: 'text', content: section.content, title: section.title })}
                          >
                            {section.content}
                          </p>
                        )}
                      </CardContent>
                    </Card>
                ))}
              {activeTab === 'overview' && isSuperAdmin(profile) && (
                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">Sandbox Builder (Baseline)</CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <h4 className="text-sm font-semibold text-muted-foreground">Edit patient baseline</h4>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <input
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="First name"
                            value={baselineEditForm.firstName}
                            onChange={(e) => setBaselineEditForm((prev) => ({ ...prev, firstName: e.target.value }))}
                          />
                          <input
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Last name"
                            value={baselineEditForm.lastName}
                            onChange={(e) => setBaselineEditForm((prev) => ({ ...prev, lastName: e.target.value }))}
                          />
                          <input
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="MRN"
                            value={baselineEditForm.mrn}
                            onChange={(e) => setBaselineEditForm((prev) => ({ ...prev, mrn: e.target.value }))}
                          />
                          <input
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Room number"
                            value={baselineEditForm.roomNumber}
                            onChange={(e) => setBaselineEditForm((prev) => ({ ...prev, roomNumber: e.target.value }))}
                          />
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={async () => {
                            if (!selectedPatient) return;
                            const basePatient = selectedPatient;
                            const updated = await emrApi.updatePatient(selectedPatient.id, {
                              firstName: baselineEditForm.firstName || selectedPatient.firstName,
                              lastName: baselineEditForm.lastName || selectedPatient.lastName,
                              mrn: baselineEditForm.mrn || selectedPatient.mrn,
                              service: baselineEditForm.roomNumber || selectedPatient.service,
                            });
                            if (roomMeta?.id && baselineEditForm.roomNumber) {
                              await emrApi.updateRoom(roomMeta.id, { room_number: baselineEditForm.roomNumber });
                            }
                            if (updated) {
                              // By id: never re-select this patient if another chart was opened meanwhile.
                              setSelectedPatient((prev) =>
                                prev?.id === basePatient.id
                                  ? { ...prev, ...updated, room: baselineEditForm.roomNumber || prev.room }
                                  : prev,
                              );
                              setPatients((prev) =>
                                prev.map((p) =>
                                  p.id === basePatient.id
                                    ? { ...p, ...updated, room: baselineEditForm.roomNumber || p.room }
                                    : p,
                                ),
                              );
                            }
                          }}
                        >
                          Save baseline
                        </Button>
                      </div>
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-semibold">Lab results</h4>
                          <Button type="button" size="sm" variant="outline" onClick={() => setActiveTab('labs')}>Open room labs</Button>
                        </div>
                        <p className="text-sm">Use Edit opening lab sets in Labs for new attempts. The quick form below changes the shared chart and can affect earlier attempts.</p>
                        <h5 className="text-sm font-semibold text-muted-foreground">Add lab (baseline)</h5>
                        <p className="text-sm text-muted-foreground">
                          Leave the set ID blank to group results by time during this visit. Enter a specific ID to edit an existing set.
                        </p>
                        {labSaveError && <p role="alert" className="text-sm text-red-600">{labSaveError}</p>}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Baseline set ID (e.g. admission-day-1)"
                            value={baselineLabSetId}
                            onChange={(e) => setBaselineLabSetId(e.target.value)}
                          />
                          <select
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            aria-label="Baseline relative case time"
                            value={baselineRelativeHours}
                            onChange={(e) => {
                              const hours = Number(e.target.value);
                              setBaselineRelativeHours(e.target.value);
                              setBaselineLabTimestamp(new Date(Date.now() - hours * 60 * 60 * 1000).toISOString().slice(0, 16));
                            }}
                          >
                            <option value="6">6h prior</option>
                            <option value="8">8h prior</option>
                            <option value="10">10h prior</option>
                            <option value="12">12h prior</option>
                            <option value="18">18h prior</option>
                            <option value="24">1 day prior</option>
                            <option value="36">36h prior</option>
                            <option value="48">2 days prior</option>
                          </select>
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Lab name"
                            value={sandboxLabForm.testName}
                            onChange={(e) => setSandboxLabForm((prev) => ({ ...prev, testName: e.target.value }))}
                          />
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Value (optional)"
                            value={sandboxLabForm.value}
                            onChange={(e) => setSandboxLabForm((prev) => ({ ...prev, value: e.target.value }))}
                          />
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Unit"
                            value={sandboxLabForm.unit}
                            onChange={(e) => setSandboxLabForm((prev) => ({ ...prev, unit: e.target.value }))}
                          />
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Reference range"
                            value={sandboxLabForm.referenceRange}
                            onChange={(e) => setSandboxLabForm((prev) => ({ ...prev, referenceRange: e.target.value }))}
                          />
                          <input
                            disabled={isSavingSandboxLab}
                            className="rounded-md border border-border px-3 py-2 text-sm"
                            placeholder="Status"
                            value={sandboxLabForm.status}
                            onChange={(e) => setSandboxLabForm((prev) => ({ ...prev, status: e.target.value }))}
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          <Button
                            size="sm"
                            disabled={isSavingSandboxLab || !sandboxLabForm.testName.trim()}
                            onClick={async () => {
                              if (!selectedPatient || !sandboxLabForm.testName.trim()) return;
                              const labRequest = capturePatientRequest();
                              const labDraftScope = captureChartDraft();
                              setLabSaveError('');
                              setIsSavingSandboxLab(true);
                              try {
                                if (!await allowSharedLabSave(selectedPatient, () => isCurrentChartDraft(labDraftScope))) return;
                                const authoredBaselineTime = datetimeLocalToUtc(baselineLabTimestamp);
                                const labsWithAssignment = [
                                  {
                                    id: `manual-${Date.now()}`,
                                    patientId: selectedPatient.id,
                                    assignmentId: null,
                                    roomId: selectedPatient.roomId ?? null,
                                    overrideScope: 'baseline' as const,
                                    testName: sandboxLabForm.testName.trim(),
                                    value: sandboxLabForm.value || '',
                                    unit: sandboxLabForm.unit,
                                    referenceRange: sandboxLabForm.referenceRange,
                                    status: (sandboxLabForm.status as LabResult['status']) || 'Normal',
                                    collectionTime: authoredBaselineTime,
                                    resultTime: authoredBaselineTime,
                                    orderedBy: selectedPatient.attendingPhysician || 'Super Admin',
                                    baselineSetId: historicalSet,
                                    baselineRelativeOffsetHours: Number(baselineRelativeHours),
                                  },
                                ];
                                const saved = await emrApi.addLabResults(labsWithAssignment, selectedPatient.roomId ?? null);
                                if (!isCurrentChartDraft(labDraftScope)) return;
                                if (!saved?.ok) {
                                  setLabSaveError('Could not confirm the save. Check the lab set before retrying.');
                                  return;
                                }
                                setLabsRefreshToken((t) => t + 1);
                                if (isCurrentPatientRequest(labRequest)) setSandboxLabForm({
                                  testName: '',
                                  value: '',
                                  unit: '',
                                  referenceRange: '',
                                  status: 'Normal',
                                });
                              } catch {
                                if (isCurrentChartDraft(labDraftScope)) setLabSaveError('Could not confirm the save. Check the lab set before retrying.');
                              } finally {
                                if (isCurrentChartDraft(labDraftScope)) setIsSavingSandboxLab(false); // never another chart's button
                              }
                            }}
                          >
                            Add lab (manual)
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={isSavingSandboxLab || !sandboxLabForm.testName.trim()}
                            onClick={async () => {
                              if (!selectedPatient || !sandboxLabForm.testName.trim()) return;
                              const labRequest = capturePatientRequest();
                              const labDraftScope = captureChartDraft();
                              setLabSaveError('');
                              setIsSavingSandboxLab(true);
                              try {
                                if (!await allowSharedLabSave(selectedPatient, () => isCurrentChartDraft(labDraftScope))) return;
                                const authoredBaselineTime = datetimeLocalToUtc(baselineLabTimestamp);
                                const [contextLabs, clinicalNotes, vitals, orders] = await Promise.all([
                                  emrApi.listLabResults(selectedPatient.id, undefined, selectedPatient.roomId ?? null),
                                  emrApi.listClinicalNotes(selectedPatient.id, undefined, selectedPatient.roomId ?? null),
                                  emrApi.listVitals(selectedPatient.id, undefined, selectedPatient.roomId ?? null),
                                  emrApi.listOrders(selectedPatient.id, undefined, selectedPatient.roomId ?? null),
                                ]);
                                if (!isCurrentChartDraft(labDraftScope)) return;
                                const tests = resolveLabTemplates(sandboxLabForm.testName.trim(), selectedPatient.gender);
                                if (!tests.length) throw new Error('No matching tests');
                                const aiResponse = await supabase.functions.invoke('lab-results', {
                                  body: {
                                    orderName: sandboxLabForm.testName.trim(),
                                    priority: 'STAT',
                                    tests: tests.map((t) => ({
                                      testName: t.testName,
                                      unit: t.unit,
                                      referenceRange: t.referenceRange,
                                    })),
                                    context: {
                                      patient: {
                                        firstName: selectedPatient.firstName,
                                        lastName: selectedPatient.lastName,
                                        dateOfBirth: selectedPatient.dateOfBirth,
                                        gender: selectedPatient.gender,
                                        mrn: selectedPatient.mrn,
                                        allergies: selectedPatient.allergies,
                                        codeStatus: selectedPatient.codeStatus,
                                        attendingPhysician: selectedPatient.attendingPhysician,
                                        service: selectedPatient.service,
                                      },
                                      room: {
                                        id: selectedPatient.roomId,
                                        number: selectedPatient.room,
                                      },
                                      assignmentId: null,
                                      clinicalNotes,
                                      vitals,
                                      previousLabs: contextLabs,
                                      orders,
                                      emrContext: null,
                                      nurseContext: null,
                                    },
                                  },
                                });
                                if (!isCurrentChartDraft(labDraftScope)) return;
                                if (aiResponse.error) throw new Error('Generation unavailable');
                                if (!await allowSharedLabSave(selectedPatient, () => isCurrentChartDraft(labDraftScope))) return;
                                const generatedLabs = validateCompleteLabPanel(tests, aiResponse.data?.labs);
                                const labsWithAssignment = generatedLabs.map((lab) => ({
                                  ...lab,
                                  patientId: selectedPatient.id,
                                  assignmentId: null,
                                  roomId: selectedPatient.roomId ?? null,
                                  overrideScope: 'baseline' as const,
                                  collectionTime: authoredBaselineTime,
                                  resultTime: authoredBaselineTime,
                                  orderedBy: selectedPatient.attendingPhysician || 'Super Admin',
                                  baselineSetId: historicalSet,
                                  baselineRelativeOffsetHours: Number(baselineRelativeHours),
                                }));
                                const saved = await emrApi.addLabResults(labsWithAssignment, selectedPatient.roomId ?? null);
                                if (!isCurrentChartDraft(labDraftScope)) return;
                                if (!saved?.ok) {
                                  setLabSaveError('Could not confirm the save. Check the lab set before retrying.');
                                  return;
                                }
                                setLabsRefreshToken((t) => t + 1);
                                if (isCurrentPatientRequest(labRequest)) setSandboxLabForm({
                                  testName: '',
                                  value: '',
                                  unit: '',
                                  referenceRange: '',
                                  status: 'Normal',
                                });
                              } catch {
                                if (isCurrentChartDraft(labDraftScope)) setLabSaveError('Could not confirm a complete panel. Check the lab set before retrying.');
                              } finally {
                                if (isCurrentChartDraft(labDraftScope)) setIsSavingSandboxLab(false); // never another chart's button
                              }
                            }}
                          >
                            {isSavingSandboxLab ? 'Generating…' : 'Generate via AI'}
                          </Button>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}
              </div>
            </TabsContent>

            <TabsContent value="vitals">
              <VitalSignsComponent stageFeed={stageFeed} attemptStartedAt={noteClock} patient={selectedPatient} assignmentId={effectiveAssignmentId} />
            </TabsContent>

            <TabsContent value="notes">
              <ClinicalNotes
                patient={selectedPatient}
                attemptStartedAt={noteClock}
                assignmentId={effectiveAssignmentId}
                forceBaseline={forceBaseline}
                isObgynRoom={Boolean(roomMeta?.isObgyn && roomMeta.id === selectedPatient.roomId)}
                roomDeliveryNote={roomMeta?.id === selectedPatient.roomId ? roomMeta?.delivery_note : undefined}
              />
            </TabsContent>

            <TabsContent value="labs">
              <LabResults
                patient={selectedPatient}
                assignmentId={effectiveAssignmentId}
                studentView={!educatorAccess}
                isSandbox={isSandbox}
                sandboxLabs={sandboxLabs}
                refreshToken={labsRefreshToken}
                onSandboxLabsChange={setSandboxLabs}
              />
            </TabsContent>

            <TabsContent value="imaging">
              <ImagingStudies
                patient={selectedPatient}
                assignmentId={effectiveAssignmentId}
                studentView={!educatorAccess}
                forceBaseline={forceBaseline}
                refreshToken={imagingRefreshToken}
              />
            </TabsContent>

            <TabsContent value="orders" forceMount={activeTab === 'orders' || visitedOrdersKey === ordersPanelKey ? true : undefined}>
              <OrdersManagement
                attemptStartedAt={noteClock}
                patient={selectedPatient}
                assignmentId={effectiveAssignmentId}
                studentView={!educatorAccess}
                forceBaseline={forceBaseline}
                onOrderAdded={() => setLabsRefreshToken((token) => token + 1)}
                onLabsGenerated={() => setLabsRefreshToken((token) => token + 1)}
                onImagingStudyUpdated={() => setImagingRefreshToken((token) => token + 1)}
                orderAccess={orderAccess}
                suspended={orderActionsSuspended}
                onRetryAssignmentCheck={recheckAttempt}
              />
            </TabsContent>

            <TabsContent value="mar">
              {attemptCheckEnabled && assignmentStatusKey !== effectiveAssignmentId ? (
                offline || attemptCheck === 'failed' || attemptCheck === 'stale' ? (
                  <div role="alert" className="p-4 text-sm">
                    Medication history could not be verified.
                    <button type="button" className="ml-2 underline" disabled={offline} onClick={recheckAttempt}>
                      {offline ? 'Reconnect to retry' : 'Retry check'}
                    </button>
                  </div>
                ) : <div role="status" className="p-4 text-sm">Loading medication history…</div>
              ) : profile?.role === 'school_admin' && !effectiveAssignmentId ? <SchoolTeachingMar patient={selectedPatient} /> : <MedicationAdministrationRecord
                patient={selectedPatient}
                assignmentId={effectiveAssignmentId}
                caseVersion={assignmentCaseVersion}
                forceBaseline={forceBaseline}
                readOnly={studentEmrReadOnly}
              />}
            </TabsContent>

            {monitoring.status === 'enabled' && (
              <TabsContent value="monitoring" className={fitMonitor ? 'min-h-0' : 'mt-6'}>
                <EmrMonitoringTab key={monitoring.attemptId} attemptId={monitoring.attemptId} source={monitoring.source} clock={monitoring.clock} storage={window.localStorage} />
              </TabsContent>
            )}

            {isEditingCustomSections && (
              <div className="mt-6 space-y-4">
                <h3 className="text-lg font-semibold">Custom Overview Sections</h3>
                <div className="space-y-3">
                  {customSectionDraft.map((section, index) => (
                    <Card key={section.id || index}>
                      <CardContent className="space-y-3 pt-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-sm font-medium text-muted-foreground">Title</label>
                            <input
                              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                              value={section.title}
                              onChange={(e) =>
                                setCustomSectionDraft((prev) =>
                                  prev.map((s, i) => (i === index ? { ...s, title: e.target.value } : s)),
                                )
                              }
                              placeholder="Fetal Tracing"
                            />
                          </div>
                          <div>
                            <label className="block text-sm font-medium text-muted-foreground">Type</label>
                            <select
                              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                              value={section.type}
                              onChange={(e) =>
                                setCustomSectionDraft((prev) =>
                                  prev.map((s, i) => (i === index ? { ...s, type: e.target.value as 'text' | 'image' } : s)),
                                )
                              }
                            >
                              <option value="text">Text</option>
                              <option value="image">Image</option>
                            </select>
                          </div>
                        </div>
                        <div>
                          <label className="block text-sm font-medium text-muted-foreground">
                            {section.type === 'image' ? 'Image URL' : 'Content'}
                          </label>
                          {section.type === 'image' ? (
                            <div className="mt-1 space-y-2">
                              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                <input
                                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                                  value={section.content}
                                  onChange={(e) => {
                                    const nextValue = e.target.value;
                                    setCustomSectionDraft((prev) =>
                                      prev.map((s, i) => (i === index ? { ...s, content: nextValue } : s)),
                                    );
                                    if (customSectionErrors[section.id]) {
                                      setCustomSectionErrors((prev) => {
                                        const next = { ...prev };
                                        delete next[section.id];
                                        return next;
                                      });
                                    }
                                  }}
                                  placeholder="https://example.com/image.png"
                                />
                                <label className="inline-flex items-center justify-center rounded-md border border-border bg-background px-3 py-2 text-sm font-medium text-foreground hover:bg-muted cursor-pointer">
                                  {imageUploadState[section.id]?.uploading ? 'Uploading...' : 'Upload image'}
                                  <input
                                    type="file"
                                    accept="image/*"
                                    className="hidden"
                                    onChange={(event) => {
                                      const file = event.target.files?.[0] ?? null;
                                      void handleImageUpload(section.id, file);
                                      event.currentTarget.value = '';
                                    }}
                                  />
                                </label>
                              </div>
                              {customSectionErrors[section.id] && (
                                <p className="text-xs text-red-600">{customSectionErrors[section.id]}</p>
                              )}
                              {imageUploadState[section.id]?.error && (
                                <p className="text-xs text-red-600">{imageUploadState[section.id]?.error}</p>
                              )}
                              {section.content && !customSectionErrors[section.id] && (
                                <p className="text-xs text-muted-foreground">Current image URL saved.</p>
                              )}
                            </div>
                          ) : (
                            <textarea
                              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                              rows={3}
                              value={section.content}
                              onChange={(e) =>
                                setCustomSectionDraft((prev) =>
                                  prev.map((s, i) => (i === index ? { ...s, content: e.target.value } : s)),
                                )
                              }
                              placeholder="Describe monitoring instructions or findings..."
                            />
                          )}
                        </div>
                        <div className="flex justify-end">
                          <Button
                            size="sm"
                            variant="destructive"
                            onClick={() =>
                              setCustomSectionDraft((prev) => prev.filter((_, i) => i !== index))
                            }
                          >
                            Remove
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                  <Button
                    variant="outline"
                    className="flex items-center gap-2"
                    onClick={() =>
                      setCustomSectionDraft((prev) => [
                        ...prev,
                        {
                          id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()),
                          title: '',
                          type: 'text',
                          content: '',
                        },
                      ])
                    }
                  >
                    <Plus className="h-4 w-4" />
                    Add section
                  </Button>
                </div>
              </div>
            )}
          </Tabs>
          )}
        </div>
        {/* end data-chart-draft-scope */}
      </div>
    </div>
  ) : (
    <div className="medical-grid" style={{ minHeight: showAdminLayout ? 'calc(100vh - 64px)' : undefined }}>
      <PatientSidebar key={directoryKey} selectedPatient={selectedPatient} onPatientSelect={pickChartFromSidebar} patients={sidebarPatients} />
      <div className="main-content flex items-center justify-center">
        <div className="text-center">
          <User className="h-16 w-16 text-muted-foreground mx-auto mb-4" />
          <h2 className="text-xl font-semibold text-foreground mb-2">
            {testAssignmentError ? 'Unable to open this EHR' : 'Select a Patient'}
          </h2>
          <p className="text-muted-foreground" data-testid="emr-open-message">
            {testAssignmentError ?? 'Choose a patient from the sidebar to view their medical record'}
          </p>
        </div>
      </div>
    </div>
  );

  const adminShell = (
    <AdminLayout chartWorkspace>
      <div className="admin-chart-workspace">
        <EmrWorkspaceNavigation view="charts" />
        {content}
      </div>
      {vitalsEditor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md space-y-4" role="dialog" aria-label="Edit vitals" data-testid="overview-vitals-editor">
            <h3 className="text-lg font-semibold">Edit vitals</h3>
            <p className="text-xs text-muted-foreground">
              {vitalsEditor.original
                ? 'Saves an audited correction of the latest reading (previous value kept); applies to attempts started from now on.'
                : 'No reading yet: saves a new observation collected now; applies to attempts started from now on.'}
            </p>
            <div className="grid grid-cols-2 gap-3">
              {([
                ['temperature', 'Temp (°C)'],
                ['heartRate', 'Heart Rate'],
                ['bloodPressureSystolic', 'BP Systolic'],
                ['bloodPressureDiastolic', 'BP Diastolic'],
                ['respiratoryRate', 'Resp Rate'],
                ['oxygenSaturation', 'O2 Sat'],
                ['pain', 'Pain'],
              ] as const).map(([field, label]) => (
                <label key={field} className="text-sm text-muted-foreground">
                  {label}
                  <input
                    type={field === 'temperature' ? 'number' : undefined}
                    step={field === 'temperature' ? '0.1' : undefined}
                    className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                    value={vitalsEditor.values[field] ?? ''}
                    disabled={vitalsEditor.saving || !!vitalsEditor.pending}
                    onChange={(e) => setVitalsEditorValue(field, e.target.value)}
                  />
                </label>
              ))}
            </div>
            {vitalsEditor.errors.length > 0 && (
              <div role="alert" className="text-sm text-red-600">
                {vitalsEditor.errors.map((error) => (
                  <p key={error}>{error}</p>
                ))}
              </div>
            )}
            {vitalsEditor.unconfirmed && (
              <VitalSaveUnconfirmedNotice state={vitalsEditor.unconfirmed} onRecheck={recheckVitals} onRetry={retryVitals} />
            )}
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={cancelVitalsEditor} disabled={!!vitalsEditor.unconfirmed?.busy}>
                Cancel
              </Button>
              <Button onClick={() => void handleSaveVitals()} disabled={vitalsEditor.saving || !!vitalsEditor.pending}>
                {vitalsEditor.saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        </div>
      )}
      {ioModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-lg space-y-4">
            <h3 className="text-lg font-semibold">Edit intake & output</h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <h4 className="text-sm font-semibold text-muted-foreground mb-2">Intake</h4>
                <label className="text-xs text-muted-foreground">IV Fluids</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.intake?.iv ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      intake: { ...(prev.intake ?? {}), iv: e.target.value },
                    }))
                  }
                />
                <label className="text-xs text-muted-foreground mt-3 block">Oral Fluids</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.intake?.oral ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      intake: { ...(prev.intake ?? {}), oral: e.target.value },
                    }))
                  }
                />
                <label className="text-xs text-muted-foreground mt-3 block">Other Intake</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.intake?.other ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      intake: { ...(prev.intake ?? {}), other: e.target.value },
                    }))
                  }
                />
              </div>
              <div>
                <h4 className="text-sm font-semibold text-muted-foreground mb-2">Output</h4>
                <label className="text-xs text-muted-foreground">Urine</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.output?.urine ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      output: { ...(prev.output ?? {}), urine: e.target.value },
                    }))
                  }
                />
                <label className="text-xs text-muted-foreground mt-3 block">Stool</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.output?.stool ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      output: { ...(prev.output ?? {}), stool: e.target.value },
                    }))
                  }
                />
                <label className="text-xs text-muted-foreground mt-3 block">Other Output</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={ioForm.output?.other ?? ''}
                  onChange={(e) =>
                    setIoForm((prev) => ({
                      ...prev,
                      output: { ...(prev.output ?? {}), other: e.target.value },
                    }))
                  }
                />
              </div>
            </div>
            <div>
              <label className="text-xs text-muted-foreground">Notes</label>
              <textarea
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                rows={3}
                value={ioForm.notes ?? ''}
                onChange={(e) => setIoForm((prev) => ({ ...prev, notes: e.target.value }))}
              />
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setIoModalOpen(false)}>
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  const request = capturePatientRequest();
                  const patientId = selectedPatient.id;
                  const updated = await emrApi.updatePatientIntakeOutput(patientId, ioForm);
                  if (updated) {
                    setSelectedPatient((prev) => (prev?.id === patientId ? { ...prev, intakeOutput: updated } : prev));
                    setPatients((prev) =>
                      prev.map((p) => (p.id === patientId ? { ...p, intakeOutput: updated } : p)),
                    );
                  }
                  if (isCurrentPatientRequest(request)) setIoModalOpen(false);
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      )}
      {showMedModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
          <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-md space-y-4">
            <h3 className="text-lg font-semibold">Add medication</h3>
            <div className="space-y-2">
              <label className="text-sm text-muted-foreground">Medication name</label>
              <input
                className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                value={medForm.name}
                onChange={(e) => setMedForm((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-sm text-muted-foreground">Dose</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={medForm.dose}
                  onChange={(e) => setMedForm((prev) => ({ ...prev, dose: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm text-muted-foreground">Route</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={medForm.route}
                  onChange={(e) => setMedForm((prev) => ({ ...prev, route: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm text-muted-foreground">Frequency</label>
                <input
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={medForm.frequency}
                  onChange={(e) => setMedForm((prev) => ({ ...prev, frequency: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm text-muted-foreground">Priority</label>
                <select
                  className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                  value={medForm.priority}
                  onChange={(e) => setMedForm((prev) => ({ ...prev, priority: e.target.value as 'Routine' | 'STAT' | 'Timed' }))}
                >
                  <option value="Routine">Routine</option>
                  <option value="STAT">STAT</option>
                  <option value="Timed">Timed</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => setShowMedModal(false)}>
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  if (!medForm.name.trim()) return;
                  if (!orderAccess.allowed) return; // same order write decision as the Orders tab
                  const request = capturePatientRequest();
                  const newOrder: MedicalOrder = {
                    id: crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(),
                    patientId: selectedPatient.id,
                    assignmentId: forceBaseline ? null : effectiveAssignmentId,
                    roomId: forceBaseline ? null : selectedPatient.roomId ?? null,
                    overrideScope: forceBaseline ? 'baseline' : 'assignment',
                    category: 'Medication',
                    orderName: medForm.name.trim(),
                    dose: medForm.dose || undefined,
                    route: medForm.route || undefined,
                    frequency: medForm.frequency || undefined,
                    priority: medForm.priority,
                    status: 'Active',
                    orderedBy: selectedPatient.attendingPhysician,
                    orderTime: new Date().toISOString(),
                  };
                  const savedOrder = await emrApi.addOrder(newOrder, forceBaseline ? null : selectedPatient.roomId ?? null);
                  if (!isCurrentPatientRequest(request)) return; // late response for another chart: discard
                  if (!savedOrder) {
                    alert('Could not save medication. Please try again.');
                    return;
                  }
                  medsMutations.current += 1;
                  setMedicationOrders((prev) => [savedOrder, ...prev.filter((order) => order.id !== newOrder.id)]);
                  setShowMedModal(false);
                  setMedForm({ name: '', dose: '', route: '', frequency: '', priority: 'Routine' });
                }}
              >
                Save
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Modal for viewing images and text in fullscreen */}
      {modalContent && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setModalContent(null)}
        >
          <div 
            className="relative w-full max-w-6xl max-h-[90vh] bg-background rounded-lg shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h3 className="text-lg font-semibold">{modalContent.title}</h3>
              <button
                onClick={() => setModalContent(null)}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 overflow-auto max-h-[calc(90vh-80px)]">
              {modalContent.type === 'image' ? (
                <img
                  src={modalContent.content}
                  alt={modalContent.title}
                  className="w-full h-auto object-contain"
                />
              ) : (
                <p className="text-base whitespace-pre-wrap leading-relaxed">{modalContent.content}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );

  const userShell = (
    <div className="learner-theme min-h-screen bg-background">
      <Navbar />
      {content}
      
      {/* Modal for viewing images and text in fullscreen */}
      {modalContent && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setModalContent(null)}
        >
          <div 
            className="relative w-full max-w-6xl max-h-[90vh] bg-background rounded-lg shadow-xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-4 border-b border-border">
              <h3 className="text-lg font-semibold">{modalContent.title}</h3>
              <button
                onClick={() => setModalContent(null)}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <svg className="h-6 w-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-6 overflow-auto max-h-[calc(90vh-80px)]">
              {modalContent.type === 'image' ? (
                <img
                  src={modalContent.content}
                  alt={modalContent.title}
                  className="w-full h-auto object-contain"
                />
              ) : (
                <p className="text-base whitespace-pre-wrap leading-relaxed">{modalContent.content}</p>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );

  return showAdminLayout ? adminShell : userShell;
}

import { reachedRows, type StageFeed } from '../lib/stageVitals';
import { EarlierChecks } from './StageVitalSchedule';
import { oxygenAtCollection, trendSeries, collectionTimeline, stageMonitoring, vitalSchedule, type VitalSchedule } from '../lib/vitalSchedule';
import { useEffect, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/Tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/Table';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ComposedChart,
} from 'recharts';
import { Activity, Heart, Thermometer, Gauge, Droplets, Zap, Sparkles } from 'lucide-react';
import { generateVitalSigns } from '../lib/aiLabGenerator';
import { emrApi } from '../lib/api';
import type { Patient, VitalSigns } from '../lib/types';
import { supabase } from '../../../lib/supabase';
import { useAuthStore } from '../../../stores/authStore';
import { isSuperAdmin } from '../../../lib/roles';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';
import { selectLatestVitals } from '../lib/vitalSelection';
import { describeWeightSource, formatResolvedWeight } from '../lib/patientWeight';
import { publishChartVitals } from '../lib/chartVitalsRead';
import { useResolvedPatientWeight } from '../../../hooks/useResolvedPatientWeight';
import { VitalsFlowsheet } from './VitalsFlowsheet';
import { dataTableUpdateToCorrectionValues, type FlowsheetObservation } from '../lib/vitalFlowsheet';
import {
  createPendingVitalWrite,
  readPendingVitalChart,
  recheckVitalWrite,
  saveVitalWithConfirmation,
  writePendingVital,
  UNCONFIRMED_SAVE_MESSAGE,
  type PendingVitalWrite,
  type VitalSaveOutcome,
} from '../lib/vitalSaveConfirmation';
import { VitalSaveUnconfirmedNotice, type UnconfirmedSaveState } from './VitalSaveUnconfirmedNotice';
import { sortVitalsLatestFirst } from '../lib/vitalSelection';
import { normalizeTemperatureC, normalizeTemperatureF } from '../lib/temperature';
import {
  buildVitalUpdate,
  validateVitalEditValues,
  vitalFieldRanges,
  vitalToEditValues,
  type VitalEditValues,
  type VitalEditableField,
} from '../lib/vitalEdit';

interface VitalSignsProps {
  stageFeed?: StageFeed;
  attemptStartedAt?: string;
  patient: Patient;
  assignmentId?: string;
}

export function VitalSignsComponent({ patient, assignmentId, attemptStartedAt, stageFeed }: VitalSignsProps) {
  const [opening, setVitals] = useState<VitalSigns[]>([]);
  const scheduled = reachedRows(stageFeed, selectLatestVitals(opening, assignmentId), assignmentId);
  const vitals = scheduled.length ? [...scheduled.reverse(), ...opening] : opening;
  const [isLoadingVitals, setIsLoadingVitals] = useState(true);
  // The list read failed (distinct from a confirmed read with no rows): show an error + Retry, never "No data".
  const [vitalsLoadFailed, setVitalsLoadFailed] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);
  const [editingVital, setEditingVital] = useState<VitalSigns | null>(null);
  const [editValues, setEditValues] = useState<VitalEditValues>({});
  const [editErrors, setEditErrors] = useState<string[]>([]);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [editNotice, setEditNotice] = useState<string | null>(null);
  // Data Table correction sent but not confirmed by a fresh read: editor + draft locked, Recheck / Retry (same key).
  const [editConfirm, setEditConfirm] = useState<{ pending: PendingVitalWrite; unconfirmed: UnconfirmedSaveState } | null>(null);
  const editInFlight = useRef(false);
  const { profile, user } = useAuthStore();
  const isAdmin = isSuperAdmin(profile);
  const accountId = user?.id ?? profile?.id ?? null;
  const [roomMeta, setRoomMeta] = useState<{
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
  } | null>(null);
  const [customRanges, setCustomRanges] = useState<
    Record<
      'temperature' | 'heartRate' | 'bloodPressureSystolic' | 'bloodPressureDiastolic' | 'respiratoryRate' | 'oxygenSaturation',
      { low: string; high: string }
    >
  >({
    temperature: { low: '', high: '' },
    heartRate: { low: '', high: '' },
    bloodPressureSystolic: { low: '', high: '' },
    bloodPressureDiastolic: { low: '', high: '' },
    respiratoryRate: { low: '', high: '' },
    oxygenSaturation: { low: '', high: '' },
  });
  // Chart isolation: account + patient + room (stage) + attempt. Responses captured under another identity are dropped.
  const requestIdentity = useRequestIdentity(
    `${accountId ?? 'anon'}:${patient.id}:${patient.roomId ?? 'none'}:${assignmentId ?? 'none'}`,
  );

  const [series, setSeries] = useState<{ identity: typeof requestIdentity; name: string }>();
  const [checks, setChecks] = useState<{ identity: typeof requestIdentity; value: VitalSchedule }>();
  const schedule = checks?.identity === requestIdentity ? checks.value : undefined;
  useEffect(() => {
    let active = true;
    const id = patient.id, roomId = patient.roomId, room = patient.room;
    const unavailable = () => {
      active = false;
      setChecks({ identity: requestIdentity, value: { label: 'Orders unavailable' } });
    };
    async function loadSchedule() {
      try {
        const orders = await emrApi.listOrders(id, assignmentId, roomId ?? null,
          () => { if (active) unavailable(); }, () => { if (active) unavailable(); });
        if (active) setChecks({ identity: requestIdentity, value: vitalSchedule(stageMonitoring(orders, {id, roomId, room}, assignmentId, attemptStartedAt), { id, roomId, room }) });
      } catch {
        if (active) unavailable();
      }
    }
    void loadSchedule();
    return () => { active = false; };
  }, [requestIdentity, patient.id, patient.roomId, patient.room, assignmentId, attemptStartedAt]);

  // Identity change closes the Data Table editor and drops its draft/notice (never carried to another chart/account).
  useEffect(() => {
    setEditingVital(null);
    setEditValues({});
    setEditErrors([]);
    setEditNotice(null);
    setIsSavingEdit(false);
    setEditConfirm(null);
    editInFlight.current = false;
    setIsGenerating(false);
  }, [requestIdentity]);

  // Weight: the shared, cutoff-scoped read for this chart (same entry as the EMR header and the learner banner).
  const { weight: sharedWeight, retry: retrySharedWeight } = useResolvedPatientWeight(patient, assignmentId, patient.roomId ?? null);

  /**
   * This view's vitals (throwing, cutoff-scoped read). Ok: rows shown and shared with the header/banner weight.
   * Failure: rows cleared and flagged; nothing is published, so a failed read never looks like "no vitals".
   */
  const readVitalsList = async (request: ReturnType<typeof requestIdentity.capture>): Promise<boolean> => {
    let data: VitalSigns[];
    try {
      data = sortVitalsLatestFirst(await emrApi.listFlowsheetVitals(patient.id, assignmentId, patient.roomId ?? null));
    } catch (error) {
      if (!requestIdentity.isCurrent(request)) return false;
      console.error('Error fetching vitals', error);
      setVitals([]);
      setVitalsLoadFailed(true);
      setIsLoadingVitals(false);
      return false;
    }
    if (!requestIdentity.isCurrent(request)) return false; // late read for another chart
    setVitals(data);
    setVitalsLoadFailed(false);
    setIsLoadingVitals(false);
    publishChartVitals({ patientId: patient.id, assignmentId, roomId: patient.roomId ?? null }, data);
    return true;
  };

  useEffect(() => {
    const request = requestIdentity.capture();
    setVitals([]);
    setVitalsLoadFailed(false);
    setIsLoadingVitals(true);
    void readVitalsList(request);
    // readVitalsList only uses the identity-scoped values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.id, patient.roomId, assignmentId, requestIdentity]);

  /** Retry after a failed read: re-read the list and the shared weight (header + banner recover too). */
  const retryVitalsRead = () => {
    const request = requestIdentity.capture();
    if (vitalsLoadFailed) {
      setIsLoadingVitals(true);
      void readVitalsList(request);
    }
    retrySharedWeight();
  };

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
        console.error('Failed to load room context for vitals', error);
        return;
      }
      if (data) {
        let emrContext = data.emr_context ?? null;
        if (typeof emrContext === 'string') {
          try {
            emrContext = JSON.parse(emrContext);
          } catch {
            // leave as string
          }
        }
        setRoomMeta({ ...data, emr_context: emrContext });
      }
    })();
  }, [patient.id, patient.roomId, assignmentId, requestIdentity]);

  const handleGenerateVitals = async () => {
    const request = requestIdentity.capture();
    setIsGenerating(true);
    try {
      const [contextVitals, clinicalNotes, labs, orders] = await Promise.all([
        emrApi.listVitals(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listClinicalNotes(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listOrders(patient.id, assignmentId, patient.roomId ?? null),
      ]);

      const aiResponse = await supabase.functions.invoke('vitals-generator', {
        body: {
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
              id: patient.roomId,
              number: patient.room,
            },
            assignmentId: assignmentId ?? null,
            emrContext: roomMeta?.emr_context ?? null,
            nurseContext: roomMeta?.nurse_context ?? roomMeta?.context ?? null,
            expectedDiagnosis: roomMeta?.expected_diagnosis ?? null,
            expectedTreatment: roomMeta?.expected_treatment ?? null,
            caseGoals: roomMeta?.case_goals ?? null,
            difficultyLevel: roomMeta?.difficulty_level ?? null,
            objective: roomMeta?.objective ?? null,
            progressNote: roomMeta?.progress_note ?? null,
            completionHint: roomMeta?.completion_hint ?? null,
            clinicalNotes,
            previousVitals: contextVitals,
            previousLabs: labs,
            orders,
          },
          count: 6,
        },
      });

      if (aiResponse.error) {
        throw aiResponse.error;
      }

      const aiVitals = Array.isArray((aiResponse.data as { vitals?: unknown })?.vitals)
        ? ((aiResponse.data as { vitals: unknown }).vitals as VitalSigns[])
        : null;

      const roomIdForScope =
        typeof patient.roomId === 'number' && patient.roomId > 0 ? patient.roomId : null;
      const newVitals = (aiVitals?.length ? aiVitals : await generateVitalSigns(patient.id, 'ai-vitals')).map(
        (vital, index) => ({
          ...vital,
          id: (vital as { id?: string }).id ?? `vital-${Date.now()}-${index}`,
          patientId: patient.id,
          assignmentId: assignmentId ?? null,
          roomId: isAdmin ? null : roomIdForScope,
          overrideScope: isAdmin ? 'baseline' : assignmentId ? 'assignment' : roomIdForScope ? 'room' : 'baseline',
        }),
      );

      const parseRangeValue = (val: string) => {
        if (!val.trim()) return undefined;
        const num = Number(val);
        return Number.isFinite(num) ? num : undefined;
      };

      const clampValue = (value: number | undefined, key: keyof typeof customRanges) => {
        if (value === undefined) return value;
        const low = parseRangeValue(customRanges[key].low);
        const high = parseRangeValue(customRanges[key].high);
        const hasLow = typeof low === 'number';
        const hasHigh = typeof high === 'number';
        if (hasLow && value < low) return low;
        if (hasHigh && value > high) return high;
        return value;
      };

      const rangedVitals = newVitals.map((vital) => ({
        ...vital,
        temperature: clampValue(vital.temperature, 'temperature'),
        heartRate: clampValue(vital.heartRate, 'heartRate'),
        bloodPressureSystolic: clampValue(vital.bloodPressureSystolic, 'bloodPressureSystolic'),
        bloodPressureDiastolic: clampValue(vital.bloodPressureDiastolic, 'bloodPressureDiastolic'),
        respiratoryRate: clampValue(vital.respiratoryRate, 'respiratoryRate'),
        oxygenSaturation: clampValue(vital.oxygenSaturation, 'oxygenSaturation'),
      }));

      if (requestIdentity.isCurrent(request)) setVitals([...rangedVitals, ...vitals]); // never onto another chart
      // Weight follows what the server stored (shared read), not the unsaved local rows.
      void emrApi.addVitals(rangedVitals, isAdmin ? null : roomIdForScope).then(() => {
        if (requestIdentity.isCurrent(request)) retrySharedWeight();
      });
    } catch (error) {
      console.error('Error generating vitals:', error);
    } finally {
      if (requestIdentity.isCurrent(request)) setIsGenerating(false); // identity change already reset it
    }
  };

  const latestVitals = selectLatestVitals(vitals, assignmentId);
  const timeFor = collectionTimeline(vitals, latestVitals?.timestamp);
  const resolvedWeight = sharedWeight;

  const openVitalEditor = (vital: VitalSigns) => {
    if (editInFlight.current || editConfirm) return; // an unconfirmed save keeps its editor
    setEditingVital(vital);
    setEditValues(vitalToEditValues(vital));
    setEditErrors([]);
    setEditNotice(null);
  };

  const reloadVitals = async (request = requestIdentity.capture()) => {
    if (!requestIdentity.isCurrent(request)) return;
    await readVitalsList(request);
  };

  const handleSaveVitalEdit = async () => {
    if (!editingVital) return;
    const request = requestIdentity.capture();
    const errors = validateVitalEditValues(editValues);
    setEditErrors(errors);
    if (errors.length) return;
    const update = buildVitalUpdate(editingVital, editValues);
    if (!Object.keys(update).length) {
      setEditNotice('No changes to save.');
      return;
    }
    if (isSavingEdit || editInFlight.current || editConfirm) return; // duplicate-save guard (ref: same-tick double click)
    // Super Admin editing a room reading: same audited, prospective, exact-room correction as the flowsheet
    // (new version, prior value kept) instead of an in-place UPDATE that would rewrite in-progress attempts, confirmed
    // by a fresh read through the shared confirm-after-save helper.
    if (isAdmin && typeof patient.roomId === 'number' && !editingVital.assignmentId) {
      const pending = createPendingVitalWrite({
        chartKey: request.key,
        patientId: patient.id,
        roomId: patient.roomId,
        intent: {
          kind: 'correct',
          vitalId: editingVital.id,
          baseVersion: editingVital.version ?? 1,
          collectedAt: editingVital.timestamp,
          values: dataTableUpdateToCorrectionValues(update),
        },
      });
      await runDataTableWrite(pending, 'save', request, null);
      return;
    }
    editInFlight.current = true;
    setIsSavingEdit(true);
    try {
      const saved = await emrApi.updateVitalRow(editingVital.id, update);
      if (!requestIdentity.isCurrent(request)) return;
      if (!saved) {
        setEditErrors(['Could not save the vital sign. Try again.']);
        return;
      }
      // Legacy in-place row (attempt-scoped / roomless): "updated" only when a fresh read shows this row with exactly the
      // submitted values. The UPDATE is idempotent, so the kept editor can simply be saved again.
      let fresh: VitalSigns[];
      try {
        fresh = await emrApi.listVitals(patient.id, assignmentId, patient.roomId ?? null);
      } catch {
        fresh = [];
      }
      if (!requestIdentity.isCurrent(request)) return;
      if (fresh.length) setVitals(fresh);
      const stored = fresh.find((row) => row.id === editingVital.id) as Record<string, unknown> | undefined;
      const matches =
        !!stored && saved.id === editingVital.id && Object.entries(update).every(([field, value]) =>
          field === 'temperature' // read value is the °F-normalized form of what was written
            ? typeof stored[field] === 'number' && typeof value === 'number' && Math.abs((stored[field] as number) - value) < 0.01
            : stored[field] === value,
        );
      if (!matches) {
        setEditErrors([`${UNCONFIRMED_SAVE_MESSAGE} Your edit is kept; save again to retry.`]); // editor + draft kept
        return;
      }
      setEditingVital(null);
      setEditValues({});
      setEditNotice('Vital sign updated.');
    } finally {
      if (requestIdentity.isCurrent(request)) {
        setIsSavingEdit(false);
        editInFlight.current = false;
      }
    }
  };

  const showConfirmedRows = async (rows: FlowsheetObservation[] | undefined, request: ReturnType<typeof requestIdentity.capture>) => {
    if (!rows) return;
    if (!assignmentId) {
      // The confirming read IS this view's read (same chart: shared with the header weight too).
      setVitals(sortVitalsLatestFirst(rows));
      setVitalsLoadFailed(false);
      if (requestIdentity.isCurrent(request)) publishChartVitals({ patientId: patient.id, assignmentId, roomId: patient.roomId ?? null }, rows);
    } else {
      await reloadVitals(request); // attempt view: keep its own (cutoff) read
    }
  };

  const runDataTableWrite = async (
    pending: PendingVitalWrite,
    op: 'save' | 'recheck',
    request: ReturnType<typeof requestIdentity.capture>,
    previous: UnconfirmedSaveState | null,
  ) => {
    const isCurrent = () => requestIdentity.isCurrent(request);
    editInFlight.current = true;
    if (previous) setEditConfirm({ pending, unconfirmed: { ...previous, busy: true } });
    else setIsSavingEdit(true);
    try {
      const deps = { write: writePendingVital, read: (s: AbortSignal) => readPendingVitalChart(pending, s), isCurrent };
      let outcome: VitalSaveOutcome;
      try {
        outcome = op === 'recheck' ? await recheckVitalWrite(pending, deps) : await saveVitalWithConfirmation(pending, deps);
      } catch {
        outcome = isCurrent() ? { status: 'unconfirmed', reason: 'The save could not be confirmed.', notRecorded: false, pending } : { status: 'stale' };
      }
      if (outcome.status === 'stale') return; // late response for another chart: discard
      if (outcome.status === 'rejected') {
        setEditConfirm(null);
        setEditErrors([outcome.message]); // draft (editValues) kept
        if (outcome.kind === 'conflict') await reloadVitals(request);
        return;
      }
      if (outcome.status === 'unconfirmed') {
        await showConfirmedRows(outcome.rows, request); // what the server has now (e.g. still the old reading)
        if (!isCurrent()) return;
        setEditErrors([]);
        setEditConfirm({ pending: outcome.pending, unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false } });
        return;
      }
      await showConfirmedRows(outcome.rows, request);
      if (!isCurrent()) return;
      setEditConfirm(null);
      setEditingVital(null);
      setEditValues({});
      setEditNotice(`Correction saved (version ${outcome.row.version ?? 1}); applies to attempts started from now on.`);
    } finally {
      if (isCurrent()) {
        setIsSavingEdit(false);
        editInFlight.current = false;
      }
    }
  };

  const recheckVitalEdit = () => {
    if (!editConfirm || editInFlight.current) return;
    void runDataTableWrite(editConfirm.pending, 'recheck', requestIdentity.capture(), editConfirm.unconfirmed);
  };

  const retryVitalEdit = () => {
    if (!editConfirm?.unconfirmed.notRecorded || editInFlight.current) return;
    void runDataTableWrite(editConfirm.pending, 'save', requestIdentity.capture(), editConfirm.unconfirmed); // same key
  };

  // Convert to Celsius for display, tolerating rows stored in either unit
  const fahrenheitToCelsius = (f: number | undefined) => normalizeTemperatureC(f);

  // Prepare data for trending charts
  const windows = trendSeries(vitals, latestVitals?.timestamp);
  const selected = windows.find(w => series?.identity === requestIdentity && series.name === w.name)
    ?? windows.find(w => w.name === 'Current series') ?? windows[0];
  const vitalTrends = (selected?.points ?? []).map(({ row: vital, seconds, label }) => ({
    seconds, label,
    temperature: fahrenheitToCelsius(vital.temperature),
    systolic: vital.bloodPressureSystolic,
    diastolic: vital.bloodPressureDiastolic,
    heartRate: vital.heartRate,
    respiratoryRate: vital.respiratoryRate,
    oxygenSaturation: vital.oxygenSaturation,
    pain: vital.pain,
  }));
  const elapsed = (seconds: number) => {
    const minutes = Math.floor(seconds / 60);
    const parts = [Math.floor(minutes / 60) && Math.floor(minutes / 60) + 'h',
      minutes % 60 && minutes % 60 + 'm', Math.floor(seconds % 60) && Math.floor(seconds % 60) + 's'];
    return parts.filter(Boolean).join(' ') || '0';
  };
  const trendLabel = (seconds: number) => vitalTrends.find(p => p.seconds === seconds)?.label ?? elapsed(seconds);

  const getVitalStatus = (vital: string, value: number | undefined) => {
    if (!value) return 'normal';

    switch (vital) {
      case 'temperature': {
        // Check in Fahrenheit regardless of the stored unit, display in Celsius
        const f = normalizeTemperatureF(value);
        if (f === undefined) return 'normal';
        return f < 97 || f > 100.4 ? 'abnormal' : 'normal';
      }
      case 'heartRate':
        return value < 60 || value > 100 ? 'abnormal' : 'normal';
      case 'systolic':
        return value < 90 || value > 140 ? 'abnormal' : 'normal';
      case 'diastolic':
        return value < 60 || value > 90 ? 'abnormal' : 'normal';
      case 'respiratoryRate':
        return value < 12 || value > 20 ? 'abnormal' : 'normal';
      case 'oxygenSaturation':
        return value < 95 ? 'abnormal' : 'normal';
      case 'pain':
        return value > 7 ? 'abnormal' : value > 4 ? 'moderate' : 'normal';
      default:
        return 'normal';
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'abnormal':
        return 'text-red-600 font-semibold';
      case 'moderate':
        return 'text-yellow-600 font-semibold';
      default:
        return 'text-green-600';
    }
  };

  // Same shared read + resolver as the banner/header: latest charted weight in this view, else (only after a successful
  // read) the patient record, else Not recorded. A failed read shows Unavailable + Retry.
  // Rendered even when no vitals are charted yet, so the Vitals tab never leaves weight blank while the header shows one.
  const weightIsKnown = resolvedWeight !== 'loading' && resolvedWeight?.status === 'known';
  const weightUnavailable = resolvedWeight !== 'loading' && resolvedWeight?.status === 'unavailable';
  const weightCard = (
    <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
      <CardContent className="p-3">
        <div className="flex items-center gap-1 mb-1">
          <Activity className="h-4 w-4 text-purple-500" />
          <span className="text-sm font-medium">Weight</span>
        </div>
        <div data-testid="vitals-weight" className={`text-xl font-bold ${weightIsKnown ? '' : 'text-muted-foreground'}`}>
          {resolvedWeight === 'loading' ? '…' : formatResolvedWeight(resolvedWeight)}
        </div>
        <p data-testid="vitals-weight-source" className="mt-1 text-xs text-muted-foreground">
          {resolvedWeight === 'loading' ? 'Loading…' : describeWeightSource(resolvedWeight)}
        </p>
        {weightUnavailable && (
          <Button data-testid="vitals-weight-retry" aria-label="Retry loading weight" variant="outline" size="sm" className="mt-2" onClick={retryVitalsRead}>
            Retry
          </Button>
        )}
      </CardContent>
    </Card>
  );

  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xl font-bold">Vital Signs</h2>
          <p className="text-muted-foreground">
            {isLoadingVitals ? 'Loading…' : vitalsLoadFailed ? 'Vitals could not be loaded' : latestVitals ? 'Latest vitals' : 'No data'}
          </p>
        </div>
        {isAdmin && (
          <Button onClick={handleGenerateVitals} disabled={isGenerating} className="flex items-center gap-2">
            <Sparkles className="h-4 w-4" />
            {isGenerating ? 'Generating...' : 'Generate AI Vitals'}
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-teal-200 bg-teal-50 px-3 py-2 text-sm text-teal-950">
        <span className="font-semibold">Ordered vital checks</span>
        <strong className="rounded bg-white px-2 py-1 text-teal-800">{schedule?.label ?? 'Loading…'}</strong>
        {schedule?.extra && <span>Additional checks per order</span>}
        <span className="ml-auto text-xs">Collection times relative to latest reading</span>
      </div>
      {isAdmin && (
        <details className="rounded-md border">
          <summary className="cursor-pointer px-3 py-2 text-sm font-medium">Clamp AI vitals (optional)</summary>
          <CardContent className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            {[
              { key: 'temperature', label: 'Temp (°C)' },
              { key: 'heartRate', label: 'HR' },
              { key: 'bloodPressureSystolic', label: 'BP Systolic' },
              { key: 'bloodPressureDiastolic', label: 'BP Diastolic' },
              { key: 'respiratoryRate', label: 'Resp Rate' },
              { key: 'oxygenSaturation', label: 'O2 Sat' },
            ].map(({ key, label }) => (
              <div key={key} className="space-y-1">
                <div className="text-xs text-muted-foreground">{label}</div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    placeholder="Low"
                    className="rounded-md border border-border px-2 py-1 text-sm"
                    value={customRanges[key as keyof typeof customRanges].low}
                    onChange={(e) =>
                      setCustomRanges((prev) => ({
                        ...prev,
                        [key]: { ...prev[key as keyof typeof customRanges], low: e.target.value },
                      }))
                    }
                  />
                  <input
                    type="number"
                    placeholder="High"
                    className="rounded-md border border-border px-2 py-1 text-sm"
                    value={customRanges[key as keyof typeof customRanges].high}
                    onChange={(e) =>
                      setCustomRanges((prev) => ({
                        ...prev,
                        [key]: { ...prev[key as keyof typeof customRanges], high: e.target.value },
                      }))
                    }
                  />
                </div>
              </div>
            ))}
          </CardContent>
        </details>
      )}

      {/* Current Vitals Overview */}
      {vitalsLoadFailed && !isLoadingVitals && (
        <div data-testid="vitals-load-error" role="alert" className="flex items-center justify-between gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <span>Vitals could not be loaded. The values shown may be incomplete.</span>
          <Button data-testid="vitals-load-retry" aria-label="Retry loading vitals" variant="outline" size="sm" onClick={retryVitalsRead}>
            Retry
          </Button>
        </div>
      )}

      {!latestVitals && !isLoadingVitals && <div className="grid grid-cols-2 md:grid-cols-4 gap-2">{weightCard}</div>}

      {latestVitals && (
        <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 8.25rem), 1fr))' }}>
          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Thermometer className="h-4 w-4 text-red-500" />
                <span className="text-sm font-medium">Temp</span>
              </div>
              <div
                className={`text-xl font-bold ${getStatusColor(getVitalStatus('temperature', latestVitals.temperature))}`}
              >
                {latestVitals.temperature == null ? '—' : fahrenheitToCelsius(latestVitals.temperature) + '°C'}
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Heart className="h-4 w-4 text-red-500" />
                <span className="text-sm font-medium">HR</span>
              </div>
              <div
                className={`text-xl font-bold ${getStatusColor(getVitalStatus('heartRate', latestVitals.heartRate))}`}
              >
                {latestVitals.heartRate ?? '—'}
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Gauge className="h-4 w-4 text-blue-500" />
                <span className="text-sm font-medium">BP</span>
              </div>
              <div className="text-lg font-bold">
                <span className={getStatusColor(getVitalStatus('systolic', latestVitals.bloodPressureSystolic))}>
                  {latestVitals.bloodPressureSystolic ?? '—'}
                </span>
                /
                <span className={getStatusColor(getVitalStatus('diastolic', latestVitals.bloodPressureDiastolic))}>
                  {latestVitals.bloodPressureDiastolic ?? '—'}
                </span>
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Activity className="h-4 w-4 text-green-500" />
                <span className="text-sm font-medium">RR</span>
              </div>
              <div
                className={`text-xl font-bold ${getStatusColor(getVitalStatus('respiratoryRate', latestVitals.respiratoryRate))}`}
              >
                {latestVitals.respiratoryRate ?? '—'}
              </div>
            </CardContent>
          </Card>

          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Droplets className="h-4 w-4 text-blue-500" />
                <span className="text-sm font-medium">SpO₂</span>
              </div>
              <div
                className={`text-xl font-bold ${getStatusColor(getVitalStatus('oxygenSaturation', latestVitals.oxygenSaturation))}`}
              >
                {latestVitals.oxygenSaturation == null ? '—' : latestVitals.oxygenSaturation + '%'}
              </div>
              <div className="text-xs text-slate-600">{oxygenAtCollection(latestVitals)}</div>
            </CardContent>
          </Card>

          <Card className="min-w-0 gap-0 rounded-md py-0 shadow-none">
            <CardContent className="p-3">
              <div className="flex items-center gap-1 mb-1">
                <Zap className="h-4 w-4 text-yellow-500" />
                <span className="text-sm font-medium">Pain</span>
              </div>
              <div className={`text-xl font-bold ${getStatusColor(getVitalStatus('pain', latestVitals.pain))}`}>
                {latestVitals.pain == null ? '—' : latestVitals.pain + '/10'}
              </div>
            </CardContent>
          </Card>

          {weightCard}
        </div>
      )}

      {editNotice && <p className="text-sm text-green-700">{editNotice}</p>}

      {stageFeed?.failed && <p role="alert" className="text-sm text-amber-900">Live checks unavailable. Showing opening observations. Retrying automatically.</p>}
      <EarlierChecks feed={stageFeed} />
      <Tabs defaultValue="flowsheet"  className="w-full">
        <TabsList className="h-auto max-w-full flex-wrap justify-start bg-teal-50">
          <TabsTrigger value="flowsheet">Flowsheet View</TabsTrigger>
          <TabsTrigger value="table">Data Table</TabsTrigger>
          <TabsTrigger value="trends">Trending Charts</TabsTrigger>
        </TabsList>

        <TabsContent value="trends" className="mt-3">
          <div className="mb-3 flex flex-wrap items-center gap-3 text-sm text-slate-700">
            {windows.length > 1 && <label>Recording period
              <select className="ml-2 rounded border px-2 py-1" value={selected.name}
                onChange={e => setSeries({ identity: requestIdentity, name: e.target.value })}>
                {windows.map(w => <option key={w.name} value={w.name}>{w.name} ({w.points.length})</option>)}
              </select>
            </label>}
            {vitalTrends.length ? <span>Time from first reading · {vitalTrends.length} {vitalTrends.length === 1 ? 'reading' : 'readings'} · {elapsed(vitalTrends[vitalTrends.length - 1].seconds)} elapsed</span> : 'No timed readings to plot.'}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Heart className="h-4 w-4" />
                  Heart Rate & Blood Pressure
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={250}>
                  <ComposedChart data={vitalTrends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="seconds" domain={[0, Math.max(1, vitalTrends.at(-1)?.seconds ?? 0)]} tickFormatter={elapsed} allowDecimals={false} minTickGap={24} />
                    <YAxis />
                    <Tooltip labelFormatter={trendLabel} />
                    <Line type="linear" dataKey="heartRate" stroke="#ef4444" strokeWidth={2} name="Heart Rate" />
                    <Line type="linear" dataKey="systolic" stroke="#3b82f6" strokeWidth={2} name="Systolic BP" />
                    <Line type="linear" dataKey="diastolic" stroke="#06b6d4" strokeWidth={2} name="Diastolic BP" />
                  </ComposedChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Thermometer className="h-4 w-4" />
                  Temperature & Respiratory Rate
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={250}>
                  <ComposedChart data={vitalTrends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="seconds" domain={[0, Math.max(1, vitalTrends.at(-1)?.seconds ?? 0)]} tickFormatter={elapsed} allowDecimals={false} minTickGap={24} />
                    <YAxis />
                    <Tooltip labelFormatter={trendLabel} />
                    <Line type="linear" dataKey="temperature" stroke="#f59e0b" strokeWidth={2} name="Temperature" />
                    <Line type="linear" strokeWidth={2} dataKey="respiratoryRate" stroke="#10b981" name="Respiratory Rate" />
                  </ComposedChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Droplets className="h-4 w-4" />
                  Oxygen Saturation
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={250}>
                  <LineChart data={vitalTrends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="seconds" domain={[0, Math.max(1, vitalTrends.at(-1)?.seconds ?? 0)]} tickFormatter={elapsed} allowDecimals={false} minTickGap={24} />
                    <YAxis domain={[90, 100]} />
                    <Tooltip labelFormatter={trendLabel} />
                    <Line type="linear" dataKey="oxygenSaturation" stroke="#8b5cf6" strokeWidth={2} name="SpO₂" />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Zap className="h-4 w-4" />
                  Pain Score
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={250}>
                  <LineChart data={vitalTrends}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="seconds" domain={[0, Math.max(1, vitalTrends.at(-1)?.seconds ?? 0)]} tickFormatter={elapsed} allowDecimals={false} minTickGap={24} />
                    <YAxis domain={[0, 10]} />
                    <Tooltip labelFormatter={trendLabel} />
                    <Line type="linear" dataKey="pain" stroke="#f97316" strokeWidth={2} name="Pain Score" />
                  </LineChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="table" className="mt-3">
          <Card>
            <CardHeader>
              <CardTitle>Vital Signs Data</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Temp (°C)</TableHead>
                      <TableHead>HR</TableHead>
                      <TableHead>BP</TableHead>
                      <TableHead>RR</TableHead>
                      <TableHead>SpO₂</TableHead>
                      <TableHead>O₂ support</TableHead>
                      <TableHead>Pain</TableHead>
                      <TableHead>Collected</TableHead>
                      {isAdmin && <TableHead />}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {vitals.map((vital) => (
                      <TableRow key={vital.id}>
                        <TableCell className={getStatusColor(getVitalStatus('temperature', vital.temperature))}>
                          {fahrenheitToCelsius(vital.temperature) ?? '—'}
                        </TableCell>
                        <TableCell className={getStatusColor(getVitalStatus('heartRate', vital.heartRate))}>
                          {vital.heartRate ?? '—'}
                        </TableCell>
                        <TableCell>
                          <span className={getStatusColor(getVitalStatus('systolic', vital.bloodPressureSystolic))}>
                            {vital.bloodPressureSystolic ?? '—'}
                          </span>
                          /
                          <span className={getStatusColor(getVitalStatus('diastolic', vital.bloodPressureDiastolic))}>
                            {vital.bloodPressureDiastolic ?? '—'}
                          </span>
                        </TableCell>
                        <TableCell className={getStatusColor(getVitalStatus('respiratoryRate', vital.respiratoryRate))}>
                          {vital.respiratoryRate ?? '—'}
                        </TableCell>
                        <TableCell
                          className={getStatusColor(getVitalStatus('oxygenSaturation', vital.oxygenSaturation))}
                        >
                          {vital.oxygenSaturation == null ? '—' : vital.oxygenSaturation + '%'}
                        </TableCell>
                        <TableCell>{oxygenAtCollection(vital) || '—'}</TableCell>
                        <TableCell className={getStatusColor(getVitalStatus('pain', vital.pain))}>
                          {vital.pain == null ? '—' : vital.pain + '/10'}
                        </TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {timeFor(vital)}
                        </TableCell>
                        {isAdmin && (
                          <TableCell>
                            <Button variant="outline" className="h-7 px-2 text-xs" onClick={() => openVitalEditor(vital)}>
                              Edit
                            </Button>
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        {isAdmin && editingVital && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
            <div className="bg-white rounded-lg shadow-xl p-6 w-full max-w-lg max-h-[90vh] overflow-y-auto space-y-4">
              <div>
                <h3 className="text-lg font-semibold">Edit vital sign</h3>
                <p className="text-xs text-muted-foreground break-all">
                  Row {editingVital.id} · collected {timeFor(editingVital)} (timestamp is preserved)
                </p>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                {(Object.keys(vitalFieldRanges) as VitalEditableField[]).map((field) => (
                  <label key={field} className="text-sm text-muted-foreground">
                    {vitalFieldRanges[field].label} ({vitalFieldRanges[field].unit})
                    <input
                      type="number"
                      step="0.1"
                      disabled={isSavingEdit || !!editConfirm}
                      aria-label={vitalFieldRanges[field].label}
                      className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                      value={editValues[field] ?? ''}
                      onChange={(e) => setEditValues((prev) => ({ ...prev, [field]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
              {editErrors.length > 0 && (
                <ul className="text-sm text-red-600 space-y-1">
                  {editErrors.map((error) => (
                    <li key={error}>{error}</li>
                  ))}
                </ul>
              )}
              {editConfirm && (
                <VitalSaveUnconfirmedNotice state={editConfirm.unconfirmed} onRecheck={recheckVitalEdit} onRetry={retryVitalEdit} />
              )}
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setEditConfirm(null);
                    setEditingVital(null);
                  }}
                  disabled={isSavingEdit || !!editConfirm?.unconfirmed.busy}
                >
                  Cancel
                </Button>
                <Button onClick={handleSaveVitalEdit} disabled={isSavingEdit || !!editConfirm}>
                  {isSavingEdit ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </div>
          </div>
        )}

        <TabsContent value="flowsheet" className="mt-3">
          <Card className="min-w-0 rounded-md py-0">
            <CardContent className="p-3">
              <VitalsFlowsheet stageFeed={stageFeed}
                patient={patient}
                assignmentId={assignmentId}
                schedule={schedule}
                canEdit={isAdmin}
                accountId={accountId}
                onSaved={() => void reloadVitals()}
              />
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/Tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/Table';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { TestTube, TrendingUp, Sparkles, Trash2, Pencil } from 'lucide-react';
import { generateLabResults, resolveLabTemplates } from '../lib/aiLabGenerator';
import { emrApi } from '../lib/api';
import { LabSourceReview, OpeningLabSetsEditor } from './OpeningLabSetsEditor';
import { projectOpeningLabHistory } from '../lib/openingLabHistory';
import type { Patient, LabResult } from '../lib/types';
import { supabase } from '../../../lib/supabase';
import { useAuthStore } from '../../../stores/authStore';
import { isSuperAdmin } from '../../../lib/roles';
import { instantLabs, pendingLabs } from '../lib/labCatalog';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';
import { readSupabaseErrorDiagnostic } from '../../../lib/supabaseErrorDiagnostic';
import { buildLabDisplayColumns, buildLabTrends, formatLabDisplayColumnLabel } from '../lib/labDisplayTime';
import { firstRuntimeTime, chartEventTime } from '../lib/studentDisplayTime';
import {
  applyBaselineSetOffset,
  formatOffsetDraft,
  groupBaselineLabSets,
  isBaselineLab,
  joinBaselineSet,
  parseBaselineOffsetInput,
  showsPerResultTiming,
  unreleasedLabLabel,
  labStoredTime,
  type BaselineLabSet,
} from '../lib/labSets';

interface LabResultsProps {
  patient: Patient;
  assignmentId?: string;
  refreshToken?: number;
  isSandbox?: boolean;
  sandboxLabs?: LabResult[];
  onSandboxLabsChange?: (labs: LabResult[]) => void;
  studentView?: boolean;
}

export function LabResults(props: LabResultsProps) {
  const { profile } = useAuthStore();
  const key = JSON.stringify([profile?.id, profile?.role, props.patient.id, props.patient.roomId,
    props.assignmentId, props.studentView, props.isSandbox]);
  return <LabChart key={key} {...props} />;
}

function LabChart({ patient, assignmentId, refreshToken, isSandbox, sandboxLabs, onSandboxLabsChange, studentView = false }: LabResultsProps) {
  const [persistedLabs, setLabResults] = useState<LabResult[]>(sandboxLabs ?? []);
  const [admissionLabs, setAdmissionLabs] = useState<LabResult[]>([]);
  const [isLoadingAdmissionLabs, setIsLoadingAdmissionLabs] = useState(Boolean(patient.roomId && !isSandbox));
  const [labLoadFailed, setLabLoadFailed] = useState(false);
  const [admissionLoadFailed, setAdmissionLoadFailed] = useState(false);
  const [labReload, setLabReload] = useState(0);
  const persistedLabIds = useMemo(() => new Set(persistedLabs.map((lab) => lab.id)), [persistedLabs]);
  const hasOpeningHistory = persistedLabs.some((lab) => lab.openingLab);
  const labResults = useMemo(
    () => hasOpeningHistory || labLoadFailed ? persistedLabs : [...admissionLabs, ...persistedLabs],
    [hasOpeningHistory, labLoadFailed, persistedLabs, admissionLabs],
  );
  const [isLoadingLabs, setIsLoadingLabs] = useState(!isSandbox);
  const [isGenerating, setIsGenerating] = useState(false);
  const [selectedTrendKey, setSelectedTrendKey] = useState('');
  const [labSaveError, setLabSaveError] = useState<string | null>(null);
  const { profile } = useAuthStore();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const canAuthor = isSuperAdmin(profile) && !studentView && !assignmentId && !patient.assignmentId;
  const incompleteLabRead = labLoadFailed || (admissionLoadFailed && !hasOpeningHistory);
  const [openingHistoryEditor, setOpeningHistoryEditor] = useState(false);
  const [deletingLab, setDeletingLab] = useState(false);
  const canEditLoadedResults = !deletingLab && canAuthor && !openingHistoryEditor && !isLoadingLabs && !isLoadingAdmissionLabs && !incompleteLabRead;
  const canEditSharedBaseline = canEditLoadedResults && !hasOpeningHistory;
  const canCorrect = (lab: LabResult) => canEditLoadedResults && !lab.openingLab && !isSandbox
    && !lab.assignmentId && !lab.sourceOrderId && lab.patientId === patient.id && persistedLabIds.has(lab.id)
    && (lab.roomId == null ? isBaselineLab(lab) : lab.overrideScope === 'room' && lab.roomId === patient.roomId);
  const forceBaseline = canAuthor;
  const [openingHistorySaved, setOpeningHistorySaved] = useState(false);
  const [aiLabName, setAiLabName] = useState('');
  const [aiLabRequest, setAiLabRequest] = useState('');
  const [showManualLabModal, setShowManualLabModal] = useState(false);
  const [editingLab, setEditingLab] = useState<LabResult | null>(null);
  const [labEditForm, setLabEditForm] = useState({
    value: '',
    unit: '',
    referenceRange: '',
    status: 'Normal' as LabResult['status'],
    shiftMinutes: '',
  });
  const [isSavingLabEdit, setIsSavingLabEdit] = useState(false);
  /** Only sets the admin is editing have a draft; otherwise the saved label is shown. */
  const [baselineOffsetDrafts, setBaselineOffsetDrafts] = useState<Record<string, string>>({});
  const [baselineOffsetErrors, setBaselineOffsetErrors] = useState<Record<string, string>>({});
  const [savingBaselineSet, setSavingBaselineSet] = useState<string | null>(null);
  const [newBaselineSetOffset, setNewBaselineSetOffset] = useState('12 hours prior');
  /** 'new' creates an independent set; otherwise the setKey of an existing set to add labs to. */
  const [targetBaselineSetKey, setTargetBaselineSetKey] = useState<string>('new');
  const [studentFallbackClock] = useState(() => new Date().toISOString());
  const [manualLabForm, setManualLabForm] = useState({
    testName: '',
    value: '',
    unit: '',
    referenceRange: '',
    status: 'Normal' as LabResult['status'],
  });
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
  const requestIdentity = useRequestIdentity(`${patient.id}:${patient.roomId ?? 'none'}:${assignmentId ?? 'none'}`);
  const { capture, isCurrent } = requestIdentity;
  const labOptions = useMemo(
    () => [...instantLabs, ...pendingLabs].sort((a, b) => a.localeCompare(b)),
    [],
  );

  useEffect(() => {
    const request = capture();
    // A lab order can refresh this same chart while a previous read is pending.
    // A superseded response must not hide newly resulted labs or raise an old alert.
    let active = true;
    const latest = () => active && isCurrent(request);
    setLabResults([]);
    setLabLoadFailed(false);
    if (isSandbox) {
      if (latest()) setLabResults(sandboxLabs ?? []);
      setIsLoadingLabs(false);
      return () => { active = false; };
    }
    setIsLoadingLabs(true);
    void (async () => {
      const data = await emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null, () => {
        if (latest()) setLabLoadFailed(true);
      });
      if (!latest()) return;
      setLabResults(data);
      setIsLoadingLabs(false);
    })().catch(() => {
      if (!latest()) return;
      setLabLoadFailed(true);
      setIsLoadingLabs(false);
    });
    return () => { active = false; };
  }, [patient.id, patient.roomId, assignmentId, refreshToken, labReload, isSandbox, sandboxLabs, capture, isCurrent]);

  useEffect(() => {
    // Set targets/drafts belong to one chart; never carry them to another patient or room.
    setSelectedTrendKey('');
    setOpeningHistoryEditor(false);
    setOpeningHistorySaved(false);
    setShowManualLabModal(false);
    setEditingLab(null);
    setTargetBaselineSetKey('new');
    setBaselineOffsetDrafts({});
    setBaselineOffsetErrors({});
    setSavingBaselineSet(null);
    setNewBaselineSetOffset('12 hours prior');
  }, [patient.id, patient.roomId, assignmentId]);

  useEffect(() => {
    const request = capture();
    let active = true;
    setRoomMeta(null);
    setAdmissionLabs([]);
    setAdmissionLoadFailed(false);
    const contextRoomId = patient.roomId;
    if (!contextRoomId || isSandbox) {
      setIsLoadingAdmissionLabs(false);
      return;
    }
    setIsLoadingAdmissionLabs(true);
    void (async () => {
      const { data, error } = await emrApi.getRoomContext(contextRoomId, assignmentId);
      if (!active || !isCurrent(request)) return;
      setIsLoadingAdmissionLabs(false);
      if (error) {
        setAdmissionLoadFailed(true);
        console.error('Failed to load room context for labs', error);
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
        if (emrContext && typeof emrContext === 'object' && 'admission' in emrContext) {
          const labs = (emrContext as Record<string, unknown>)?.admission as { labs?: LabResult[] } | undefined;
          if (labs?.labs && labs.labs.length) {
            const admissionLabs = labs.labs
              .filter((lab) => lab.testName && lab.value !== undefined)
              .map((lab, idx) => ({
                ...lab,
                id: lab.id ?? `admission-${data.id}-${idx}`,
                patientId: patient.id,
                // These are chart context entries, never results of an attempt order.
                assignmentId: null,
                roomId: patient.roomId ?? null,
                overrideScope: 'baseline' as const,
                baselineSetId: lab.baselineSetId ?? `admission:${data.id}`,
                baselineTimeLabel: lab.baselineTimeLabel ?? 'Admission',
                collectionTime: lab.collectionTime ?? lab.resultTime ?? '2000-01-01T00:00:00.000Z',
                orderedBy: lab.orderedBy ?? 'Admission',
                status: lab.status ?? 'Normal',
              }));
            setAdmissionLabs(admissionLabs);
          }
        }
      }
    })().catch(() => {
      if (!active || !isCurrent(request)) return;
      setAdmissionLoadFailed(true);
      setIsLoadingAdmissionLabs(false);
    });
    return () => { active = false; };
  }, [assignmentId, patient.id, patient.roomId, labReload, isSandbox, capture, isCurrent]);

  const baselineSets = useMemo(() => groupBaselineLabSets(labResults), [labResults]);
  const baselineSetNumber = useMemo(
    () => new Map(baselineSets.map((set, index) => [set.setKey, index + 1])),
    [baselineSets],
  );
  const baselineSetByKey = useMemo(
    () => new Map(baselineSets.map((set) => [set.setKey, set])),
    [baselineSets],
  );

  const commitLabs = (updater: (labs: LabResult[]) => LabResult[]) => {
    setLabResults((current) => {
      const updated = updater(current);
      if (isSandbox) onSandboxLabsChange?.(updated);
      return updated;
    });
  };

  const legacyPanel = (set: BaselineLabSet) => {
    const lab = set.labs[0];
    return lab.collectionTime ?? {
      resultTime: lab.resultTime ?? null,
      savedHours: lab.baselineRelativeOffsetHours ?? null,
      legacyHours: lab.relativeOffsetHours ?? null,
    };
  };

  /** Gives a legacy (id-less) set a persisted id so labs can be added to it; labels only, no values/timestamps change. */
  const ensureBaselineSetId = async (set: BaselineLabSet): Promise<string | null> => {
    if (set.setId) return set.setId;
    if (isSandbox) {
      const sandboxId = crypto.randomUUID();
      commitLabs((current) => applyBaselineSetOffset(current, set, set.offsetHours, sandboxId));
      return sandboxId;
    }
    const request = capture();
    const assigned = await emrApi.assignLegacyBaselineSet(patient.id, legacyPanel(set), set.offsetHours, set.labs.map(l => l.id));
    if (!isCurrent(request)) return null;
    if (assigned) commitLabs((current) => applyBaselineSetOffset(current, set, set.offsetHours, assigned));
    return assigned;
  };

  /**
   * Validates where newly authored baseline labs go: a new independently
   * timed set, or an existing set (which keeps its id, stored time and offset).
   */
  const planAuthoringTarget = (): { stamp: (labs: LabResult[]) => Promise<LabResult[] | null> } | null => {
    setLabSaveError(null);
    const existing = targetBaselineSetKey === 'new'
      ? null
      : baselineSets.find((set) => set.setKey === targetBaselineSetKey) ?? null;
    if (targetBaselineSetKey !== 'new' && !existing) {
      setLabSaveError('The selected lab set no longer exists. Choose another set or create a new one.');
      return null;
    }
    if (existing) {
      return {
        stamp: async (labs) => {
          const setId = await ensureBaselineSetId(existing);
          if (!setId) {
            setLabSaveError('Could not prepare the selected lab set. No lab values or timestamps were changed.');
            return null;
          }
          if (setId !== existing.setId) setTargetBaselineSetKey(setId);
          return joinBaselineSet(labs, { setId, storedTime: existing.storedTime, offsetHours: existing.offsetHours });
        },
      };
    }
    const parsed = parseBaselineOffsetInput(newBaselineSetOffset);
    if (!parsed.ok || parsed.hours === null) {
      setLabSaveError(parsed.ok ? 'Enter a time for the new lab set, for example "12 hours prior".' : parsed.error);
      return null;
    }
    const hours = parsed.hours;
    const setId = crypto.randomUUID();
    return {
      stamp: async (labs) => labs.map((lab) => ({
        ...lab,
        overrideScope: 'baseline' as const,
        baselineSetId: setId,
        baselineRelativeOffsetHours: hours,
      })),
    };
  };

  const saveBaselineOffset = async (set: BaselineLabSet) => {
    const draft = baselineOffsetDrafts[set.setKey];
    if (!canEditSharedBaseline || draft === undefined) return;
    const parsed = parseBaselineOffsetInput(draft);
    if (!parsed.ok) {
      setBaselineOffsetErrors((current) => ({ ...current, [set.setKey]: parsed.error }));
      return;
    }
    if (savingBaselineSet) return;
    const request = capture();
    const expectedIds = set.labs.map(l => l.id);
    const offset = parsed.hours;
    setSavingBaselineSet(set.setKey);
    setBaselineOffsetErrors((current) => {
      const next = { ...current };
      delete next[set.setKey];
      return next;
    });
    setLabSaveError(null);
    try {
      let assignedSetId: string | null = set.setId;
      let saved = true;
      if (isSandbox) {
        assignedSetId = set.setId ?? crypto.randomUUID();
      } else if (set.setId) {
        saved = await emrApi.updateBaselineSetRelativeOffset(patient.id, set.setId, offset, expectedIds);
      } else {
        assignedSetId = await emrApi.assignLegacyBaselineSet(patient.id, legacyPanel(set), offset, expectedIds);
        saved = Boolean(assignedSetId);
      }
      if (!isCurrent(request)) return;
      if (!saved) throw new Error('Unconfirmed lab set');
      commitLabs((current) => applyBaselineSetOffset(current, set, offset, assignedSetId));
      setBaselineOffsetDrafts((current) => {
        const next = { ...current };
        delete next[set.setKey];
        return next;
      });
      if (targetBaselineSetKey === set.setKey && assignedSetId && assignedSetId !== set.setId) {
        setTargetBaselineSetKey(assignedSetId);
      }
    } catch {
      if (isCurrent(request)) setBaselineOffsetErrors(current => ({
        ...current, [set.setKey]: 'Could not verify every result in this set. Reopen the chart to check its saved time.',
      }));
    } finally {
      if (isCurrent(request)) setSavingBaselineSet(null);
    }
  };

  const handleGenerateLabResults = async () => {
    if (!aiLabName.trim() || !canEditSharedBaseline) return;
    const target = forceBaseline ? planAuthoringTarget() : null;
    if (forceBaseline && !target) return;
    const orderName = aiLabName.trim();
    const requestDetails = aiLabRequest.trim();
    setIsGenerating(true);
    setLabSaveError(null);
    try {
      const [contextLabs, clinicalNotes, vitals, orders] = await Promise.all([
        emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listClinicalNotes(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listVitals(patient.id, assignmentId, patient.roomId ?? null),
        emrApi.listOrders(patient.id, assignmentId, patient.roomId ?? null),
      ]);

      if (!mounted.current) return;
      const tests = resolveLabTemplates(orderName);
      const requestedTests = tests.length ? tests : resolveLabTemplates('default');

      const aiResponse = await supabase.functions.invoke('lab-results', {
        body: {
          orderName,
          priority: 'STAT',
          instructions: requestDetails || undefined,
          tests: requestedTests.map((t) => ({
            testName: t.testName,
            unit: t.unit,
            referenceRange: t.referenceRange,
          })),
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
            vitals,
            previousLabs: contextLabs,
            orders,
            userRequest: requestDetails || undefined,
          },
        },
      });

      if (!mounted.current) return;
      if (aiResponse.error) {
        throw aiResponse.error;
      }

      const aiLabs = Array.isArray((aiResponse.data as { labs?: unknown })?.labs)
        ? ((aiResponse.data as { labs: unknown }).labs as Array<{
            testName?: string;
            value?: string | number;
            unit?: string;
            referenceRange?: string;
            status?: LabResult['status'];
            collectionTime?: string;
            resultTime?: string;
          }>)
        : null;

      const roomIdForScope = forceBaseline ? null : patient.roomId ?? null;
      const assignmentForScope = forceBaseline ? null : assignmentId ?? null;

      const generatedLabs =
        aiLabs?.length && requestedTests.length
          ? aiLabs
          : await generateLabResults(patient.id, orderName, {
              patient,
              assignmentId: assignmentForScope,
              roomId: roomIdForScope,
              orderName: requestDetails ? `${orderName} — ${requestDetails}` : orderName,
              previousLabs: contextLabs,
              clinicalNotes,
              vitals,
            });

      if (!mounted.current) return;
      const runTimestamp = new Date().toISOString();
      const generatedRows: LabResult[] = generatedLabs.map((lab, index) => ({
        id: (lab as { id?: string }).id ?? `lab-${Date.now()}-${index}`,
        patientId: patient.id,
        assignmentId: assignmentForScope,
        roomId: roomIdForScope,
        overrideScope: forceBaseline ? 'baseline' : undefined,
        testName: (lab as { testName?: string }).testName ?? requestedTests[index]?.testName ?? 'Lab',
        value: (lab as { value?: string | number }).value ?? '',
        unit: (lab as { unit?: string }).unit ?? requestedTests[index]?.unit ?? '',
        referenceRange:
          (lab as { referenceRange?: string }).referenceRange ?? requestedTests[index]?.referenceRange ?? '',
        status: ((lab as { status?: LabResult['status'] }).status ?? 'Normal'),
        collectionTime: runTimestamp,
        resultTime: runTimestamp,
        orderedBy: patient.attendingPhysician ?? 'Attending',
      }));
      const labsWithAssignment = target ? await target.stamp(generatedRows) : generatedRows;
      if (!mounted.current || !labsWithAssignment) return;
      if (isSandbox) {
        setLabResults((prev) => {
          const updated = [...labsWithAssignment, ...prev];
          onSandboxLabsChange?.(updated);
          return updated;
        });
      } else {
        // Save to database
        const writeResult = await emrApi.addLabResults(labsWithAssignment, roomIdForScope);
        if (!writeResult.ok) {
          setLabSaveError(`Could not save generated labs: ${writeResult.error}`);
          return;
        }
        
        // Refresh labs from database to get merged results
        const refreshedLabs = await emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null);
        setLabResults(refreshedLabs);
      }
      setAiLabName('');
      setAiLabRequest('');
    } catch (error) {
      console.error('Error generating labs:', await readSupabaseErrorDiagnostic(error));
    } finally {
      setIsGenerating(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'Normal':
        return 'text-green-600';
      case 'Abnormal':
        return 'text-yellow-600 font-semibold';
      case 'Critical':
        return 'text-red-600 font-bold';
      default:
        return 'text-gray-500';
    }
  };

  const labDisplayColumns = useMemo(() => buildLabDisplayColumns(labResults), [labResults]);

  const studentCaseClock = useMemo(() => {
    const runtimeTimes = labResults
      .filter(showsPerResultTiming)
      .map(labStoredTime);
    return firstRuntimeTime(runtimeTimes) ?? patient.admissionDate ?? studentFallbackClock;
  }, [labResults, patient.admissionDate, studentFallbackClock]);

  // Categorize labs by type
  const getLabCategory = (testName: string): string => {
    const name = testName.toLowerCase();

    if (name.includes('serum lactate')) {
      return 'Chemistry/Electrolytes';
    }

    // Hematology
    if (name.includes('hemoglobin') || name.includes('hematocrit') || name.includes('wbc') || 
        name.includes('white blood cell') || name.includes('platelet') || name.includes('neutrophil') ||
        name.includes('lymphocyte') || name.includes('rbc') || name.includes('red blood cell')) {
      return 'Hematology';
    }
    
    // Chemistry/Electrolytes
    if (name.includes('sodium') || name.includes('potassium') || name.includes('chloride') || 
        name.includes('co2') || name.includes('bicarbonate') || name.includes('calcium') || 
        name.includes('magnesium') || name.includes('phosphorus') || name.includes('lactate')) {
      return 'Chemistry/Electrolytes';
    }
    
    // Renal Function
    if (name.includes('bun') || name.includes('creatinine') || name.includes('gfr')) {
      return 'Renal Function';
    }
    
    // Liver Function
    if (name.includes('ast') || name.includes('alt') || name.includes('alkaline phosphatase') || 
        name.includes('bilirubin') || name.includes('albumin') || name.includes('protein')) {
      return 'Liver Function';
    }
    
    // Coagulation
    if (name.includes('pt') || name.includes('inr') || name.includes('ptt') || name.includes('aptt') ||
        name.includes('fibrinogen') || name.includes('d-dimer')) {
      return 'Coagulation';
    }
    
    // Cardiac
    if (name.includes('troponin') || name.includes('bnp') || name.includes('ck') || 
        name.includes('creatine kinase')) {
      return 'Cardiac Markers';
    }
    
    // Blood Gas
    if (name.includes('ph') || name.includes('paco2') || name.includes('pao2') || 
        name.includes('hco3') || name.includes('base excess')) {
      return 'Blood Gas';
    }
    
    // Inflammatory
    if (name.includes('crp') || name.includes('esr') || name.includes('procalcitonin')) {
      return 'Inflammatory Markers';
    }
    
    // Metabolic
    if (name.includes('glucose') || name.includes('a1c') || name.includes('hemoglobin a1c') ||
        name.includes('cholesterol') || name.includes('triglyceride') || name.includes('hdl') || 
        name.includes('ldl')) {
      return 'Metabolic';
    }
    
    // Endocrine
    if (name.includes('tsh') || name.includes('t3') || name.includes('t4') || name.includes('thyroid')) {
      return 'Endocrine';
    }
    
    // Other
    return 'Other';
  };

  const labsByTest = useMemo(
    () =>
      labResults.reduce<Record<string, Record<string, LabResult[]>>>((acc, lab) => {
        const columnKey = labDisplayColumns.keyByLabId.get(lab.id);
        if (!columnKey) return acc;
        const panels = acc[lab.testName] ??= {};
        (panels[columnKey] ??= []).push(lab);
        return acc;
      }, Object.create(null)),
    [labDisplayColumns.keyByLabId, labResults],
  );

  // Group labs by category
  const labsByCategory = useMemo(() => {
    const categories: Record<string, typeof labsByTest> = {};
    
    Object.entries(labsByTest).forEach(([testName, timeMap]) => {
      const category = getLabCategory(testName);
      if (!categories[category]) {
        categories[category] = Object.create(null);
      }
      categories[category][testName] = timeMap;
    });
    
    // Sort categories
    const categoryOrder = [
      'Hematology',
      'Chemistry/Electrolytes',
      'Renal Function',
      'Liver Function',
      'Metabolic',
      'Coagulation',
      'Cardiac Markers',
      'Blood Gas',
      'Inflammatory Markers',
      'Endocrine',
      'Other',
    ];
    
    const sorted: Record<string, typeof labsByTest> = {};
    categoryOrder.forEach(cat => {
      if (categories[cat]) {
        sorted[cat] = categories[cat];
      }
    });
    
    return sorted;
  }, [labsByTest]);

  const formatRuntimeLabTime = (value?: string | null) => {
    return chartEventTime(value, studentCaseClock, 'Now');
  };

  const labTrends = useMemo(
    () => buildLabTrends(labDisplayColumns.columns, labResults, studentView, studentCaseClock),
    [labDisplayColumns, labResults, studentView, studentCaseClock],
  );
  const selectedTrend = labTrends.find((trend) => trend.key === selectedTrendKey) ?? labTrends[0];

  const criticalCount = labResults.filter((lab) => !unreleasedLabLabel(lab) && lab.status === 'Critical').length;
   const abnormalCount = criticalCount + labResults.filter((lab) => !unreleasedLabLabel(lab) && lab.status === 'Abnormal').length;
   const resultSummary = isLoadingLabs || isLoadingAdmissionLabs ? 'Loading…' : incompleteLabRead ? 'Totals unavailable' : (
     <>
       {abnormalCount} Abnormal
       {criticalCount > 0 && <strong className="text-red-700"> ({criticalCount} Critical)</strong>}
       {' • '}{labResults.length} Total
     </>
   );

  const startLabEdit = (lab: LabResult) => {
    setEditingLab(lab);
    setLabEditForm({
      value: String(lab.value ?? ''),
      unit: lab.unit,
      referenceRange: lab.referenceRange,
      status: lab.status,
      shiftMinutes: '',
    });
    setLabSaveError(null);
  };

  const saveLabEdit = async () => {
    if (!editingLab || !canCorrect(editingLab)) return;
    const shift = Number(labEditForm.shiftMinutes);
    if (!Number.isInteger(shift) || Math.abs(shift) > 44640 || (shift && !Number.isFinite(Date.parse(editingLab.collectionTime ?? '')))) {
      setLabSaveError('Enter a whole number of minutes within 31 days of the recorded collection.');
      return;
    }
    setIsSavingLabEdit(true);
    setLabSaveError(null);
    try {
      const numericValue = Number(labEditForm.value);
      const valueType = labEditForm.value.trim() !== '' && Number.isFinite(numericValue) ? 'numeric' : 'coded';
      const updated = await emrApi.updateLabResult(
        editingLab.id,
        {
          value: valueType === 'numeric' ? numericValue : labEditForm.value,
          valueType,
          unit: labEditForm.unit,
          referenceRange: labEditForm.referenceRange,
          status: labEditForm.status,
          // Only a deliberate time adjustment changes the saved specimen time.
          ...(shift && editingLab.collectionTime
            ? { collectionTime: new Date(Date.parse(editingLab.collectionTime) + shift * 60000).toISOString() } : {}),
          lifecycleStatus: labEditForm.status === 'Pending' ? 'pending' : 'corrected',
        },
        editingLab.recordVersion,
      );
      if (!updated) {
        setLabSaveError('Could not save this correction. Please try again.');
      } else if ('conflict' in updated) {
        setLabResults((prev) => prev.map((lab) => (lab.id === editingLab.id ? updated.current : lab)));
        setLabSaveError('This result changed elsewhere. The newer server version is now shown.');
        setEditingLab(null);
      } else {
        setLabResults((prev) => prev.map((lab) => (lab.id === editingLab.id ? updated : lab)));
        setEditingLab(null);
      }
    } finally {
      setIsSavingLabEdit(false);
    }
  };

  const handleDeleteLab = async (lab: LabResult) => {
    if (!canCorrect(lab) || isSavingLabEdit || editingLab || isGenerating || savingBaselineSet) return;
    if (lab.recordVersion == null) {
      setLabSaveError('Refresh this chart to verify the saved version before deleting.');
      return;
    }

    setLabSaveError(null);
    setDeletingLab(true);
    const unconfirmed = 'Could not confirm deletion. Refresh this chart before trying again.';
    try {
      let query = supabase.from('lab_results')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', lab.id).eq('patient_id', patient.id).eq('record_version', lab.recordVersion)
        .is('assignment_id', null).is('source_order_id', null).is('deleted_at', null);
      query = lab.roomId == null ? query.is('room_id', null) : query.eq('room_id', lab.roomId);
      const { data, error } = await query.select('id,deleted_at').maybeSingle();
      if (!mounted.current) return;
      if (error || data?.id !== lab.id || !data.deleted_at) {
        setLabSaveError(unconfirmed);
        return;
      }
      setLabResults(rows => rows.filter(row => row.id !== lab.id || row.recordVersion !== lab.recordVersion));
    } catch {
      if (mounted.current) setLabSaveError(unconfirmed);
    } finally {
      if (mounted.current) setDeletingLab(false);
    }
  };

  const renderBaselineSetHeader = (set: BaselineLabSet) => {
    const draft = baselineOffsetDrafts[set.setKey];
    const value = draft ?? formatOffsetDraft(set.offsetHours);
    const error = baselineOffsetErrors[set.setKey];
    const isSaving = savingBaselineSet === set.setKey;
    const setNumber = baselineSetNumber.get(set.setKey);
    return (
      <div className="space-y-1 py-1 font-normal">
        <div className="text-xs font-semibold text-muted-foreground">
          Lab set {setNumber} · {set.labs.length} result{set.labs.length === 1 ? '' : 's'}
        </div>
        {set.offsetHours === null && <div className="text-xs text-muted-foreground">{set.label}</div>}
        <div className="flex items-center gap-1">
          <input
            aria-label={`Lab set ${setNumber} time`}
            disabled={isSaving}
            aria-invalid={Boolean(error)}
            type="text"
            className={`w-36 rounded-md border px-2 py-1 text-sm ${error ? 'border-red-500' : 'border-border'}`}
            placeholder="e.g. 12 hours prior"
            value={value}
            onChange={(event) => {
              const next = event.target.value;
              setBaselineOffsetDrafts((current) => ({ ...current, [set.setKey]: next }));
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveBaselineOffset(set);
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={savingBaselineSet !== null || draft === undefined}
            onClick={() => void saveBaselineOffset(set)}
          >
            {isSaving ? 'Saving…' : 'Save'}
          </Button>
        </div>
        {error && <p role="alert" className="max-w-xs whitespace-normal text-xs text-red-600">{error}</p>}
        <button
          type="button"
          className="text-xs text-blue-600 hover:text-blue-800"
          onClick={() => setTargetBaselineSetKey(set.setKey)}
        >
          {targetBaselineSetKey === set.setKey ? 'Adding labs to this set' : 'Add labs to this set'}
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-6">
      {incompleteLabRead && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-red-200 bg-red-50 p-3">
          <p role="alert" className="text-sm text-red-800">Could not read the full opening chart. Retry to load all lab results.</p>
          <Button variant="outline" size="sm" onClick={() => setLabReload((current) => current + 1)}>
            Retry lab results
          </Button>
        </div>
      )}
      {canAuthor && !assignmentId && !isSandbox && patient.roomId && (
        <div className="space-y-3">
          <Button variant="outline" disabled={deletingLab || isLoadingLabs || isLoadingAdmissionLabs || incompleteLabRead || openingHistoryEditor || isGenerating || Boolean(editingLab) || showManualLabModal}
            onClick={() => { setOpeningHistorySaved(false); setOpeningHistoryEditor(true); }}>
            Edit opening lab sets
          </Button>
          {openingHistorySaved && <p role="status" className="text-sm">Opening lab sets published for new attempts.</p>}
          {canEditLoadedResults && <LabSourceReview labs={labResults} roomId={patient.roomId} />}
          {openingHistoryEditor && (
            <OpeningLabSetsEditor
              key={`${patient.id}:${patient.roomId}`}
              roomId={patient.roomId}
              roomLabel={patient.room ?? String(patient.roomId)}
              patientId={patient.id}
              currentLabs={labResults}
              incomplete={isLoadingLabs || isLoadingAdmissionLabs || incompleteLabRead}
              onCancel={() => setOpeningHistoryEditor(false)}
              onSaved={(history) => {
                setLabResults((current) => [...projectOpeningLabHistory(history), ...current.filter((lab) => !isBaselineLab(lab))]);
                setOpeningHistoryEditor(false);
                setOpeningHistorySaved(true);
              }}
            />
          )}
        </div>
      )}
      {labSaveError && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {labSaveError}
        </p>
      )}
      {canEditSharedBaseline && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-2xl font-bold">Laboratory Results</h2>
              <p className="text-muted-foreground">
                {resultSummary}
              </p>
            </div>
            <Button
              onClick={() => setShowManualLabModal(true)}
              variant="outline"
              className="flex items-center gap-2"
            >
              <TestTube className="h-4 w-4" />
              Add Manual Lab
            </Button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-[1.3fr,1fr,auto,auto] gap-3 items-end">
            <div className="space-y-1">
              <label className="text-sm text-muted-foreground">Choose a lab to generate</label>
              <div className="flex gap-2">
                <input
                  list="lab-options"
                  className="w-full rounded-md border border-border px-3 py-2 text-sm"
                  placeholder="Start typing a lab name"
                  value={aiLabName}
                  onChange={(e) => setAiLabName(e.target.value)}
                />
                <datalist id="lab-options">
                  {labOptions.map((lab) => (
                    <option key={lab} value={lab} />
                  ))}
                </datalist>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-sm text-muted-foreground">AI instructions (optional)</label>
              <textarea
                rows={2}
                className="w-full rounded-md border border-border px-3 py-2 text-sm"
                placeholder="E.g., simulate septic shock with rising lactate"
                value={aiLabRequest}
                onChange={(e) => setAiLabRequest(e.target.value)}
              />
            </div>
            {forceBaseline && (
              <div className="space-y-1">
                <label className="text-sm text-muted-foreground" htmlFor="lab-set-target">Add to</label>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    id="lab-set-target"
                    aria-label="Add to lab set"
                    className="rounded-md border border-border px-3 py-2 text-sm"
                    value={targetBaselineSetKey}
                    onChange={(event) => setTargetBaselineSetKey(event.target.value)}
                  >
                    <option value="new">New lab set</option>
                    {baselineSets.map((set) => (
                      <option key={set.setKey} value={set.setKey}>
                        Lab set {baselineSetNumber.get(set.setKey)} · {set.label} ({set.labs.length} result{set.labs.length === 1 ? '' : 's'})
                      </option>
                    ))}
                  </select>
                  {targetBaselineSetKey === 'new' && (
                    <input
                      aria-label="New lab set time"
                      type="text"
                      className="w-40 rounded-md border border-border px-3 py-2 text-sm"
                      placeholder="e.g. 12 hours prior"
                      value={newBaselineSetOffset}
                      onChange={(event) => setNewBaselineSetOffset(event.target.value)}
                    />
                  )}
                </div>
              </div>
            )}
            <div className="flex justify-end md:justify-start">
              <Button
                onClick={handleGenerateLabResults}
                disabled={isGenerating || !aiLabName.trim()}
                className="flex items-center gap-2 whitespace-nowrap"
              >
                <Sparkles className="h-4 w-4" />
                {isGenerating ? 'Generating...' : forceBaseline ? (targetBaselineSetKey === 'new' ? 'Add lab set' : 'Add to lab set') : 'Generate AI Labs'}
              </Button>
            </div>
          </div>
        </div>
      )}
      {!canEditSharedBaseline && (
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold">Laboratory Results</h2>
            <p className="text-muted-foreground">
              {resultSummary}
            </p>
          </div>
        </div>
      )}

      <Tabs defaultValue="results" className="w-full">
        <TabsList>
          <TabsTrigger value="results">Results Grid</TabsTrigger>
          <TabsTrigger value="trends">Trending</TabsTrigger>
        </TabsList>

        <TabsContent value="results" className="mt-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <TestTube className="h-5 w-5" />
                Lab Results
              </CardTitle>
            </CardHeader>
            <CardContent>
              {isLoadingLabs ? (
                <p className="text-sm text-muted-foreground">Loading labs…</p>
              ) : labResults.length === 0 ? (
                <p className="text-sm text-muted-foreground">No labs yet. Order labs from the Orders tab.</p>
              ) : (
                <div className="rounded-md border overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Test</TableHead>
                        {labDisplayColumns.columns.map((column) => {
                          const set = column.setKey ? baselineSetByKey.get(column.setKey) : undefined;
                          return (
                            <TableHead key={column.key} className="whitespace-nowrap align-top">
                              {canEditSharedBaseline && !studentView && set
                                ? renderBaselineSetHeader(set)
                                : formatLabDisplayColumnLabel(column, labResults, studentView, studentCaseClock)}
                            </TableHead>
                          );
                        })}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {Object.entries(labsByCategory).map(([category, tests]) => (
                        <Fragment key={category}>
                          <TableRow>
                            <TableCell
                              className="bg-muted font-semibold text-muted-foreground"
                              colSpan={labDisplayColumns.columns.length + 1}
                            >
                              {category}
                            </TableCell>
                          </TableRow>
                          {Object.entries(tests).map(([testName, resultsByTime]) => (
                            <TableRow key={`${category}-${testName}`}>
                              <TableCell className="font-medium whitespace-nowrap">{testName}</TableCell>
                              {labDisplayColumns.columns.map((column) => {
                                const readings = resultsByTime[column.key];
                                return (
                                  <TableCell key={column.key} className={readings?.length === 1 ? getStatusColor(unreleasedLabLabel(readings[0]) ?? readings[0].status) : 'space-y-3'}>
                                    {readings?.length ? readings.map(lab => {
                                      const withheld = unreleasedLabLabel(lab);
                                      const resultTime = withheld ? undefined : lab.resultTime;
                                      return (
                                        <div key={lab.id} className={readings.length === 1 ? 'space-y-1' : `space-y-1 ${getStatusColor(withheld ?? lab.status)}`}>
                                          {withheld ? (
                                            <div className="font-medium">{withheld}</div>
                                          ) : (
                                            <>
                                              <div className="font-semibold">
                                                {lab.reportedValue ?? lab.value}
                                                {lab.unit ? ` ${lab.unit}` : ''}
                                              </div>
                                              <div className="text-xs text-muted-foreground">{lab.referenceRange}</div>
                                              {lab.status !== 'Unknown' && <div className="text-xs text-muted-foreground">{lab.status}</div>}
                                            </>
                                          )}
                                          {showsPerResultTiming(lab) && (lab.collectionTime || resultTime) && (
                                            <div className="text-xs text-muted-foreground">
                                              {lab.collectionTime && `Collected ${formatRuntimeLabTime(lab.collectionTime)}`}
                                              {lab.collectionTime && resultTime && ' • '}
                                              {resultTime && `Resulted ${formatRuntimeLabTime(resultTime)}`}
                                            </div>
                                          )}
                                          {canCorrect(lab) && (
                                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                                              <button
                                                type="button"
                                                className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800"
                                                onClick={() => startLabEdit(lab)}
                                                title="Edit lab result"
                                              >
                                                <Pencil className="h-3 w-3" />
                                                Edit
                                              </button>
                                              <button
                                                type="button"
                                                className="inline-flex items-center gap-1 text-red-600 hover:text-red-800"
                                                disabled={isSavingLabEdit || Boolean(editingLab) || isGenerating || Boolean(savingBaselineSet)}
                                                onClick={() => void handleDeleteLab(lab)}
                                                title="Delete lab"
                                              >
                                                <Trash2 className="h-3 w-3" />
                                                Delete
                                              </button>
                                            </div>
                                          )}
                                        </div>
                                      );
                                    }) : (
                                      <span className="text-muted-foreground">—</span>
                                    )}
                                  </TableCell>
                                );
                              })}
                            </TableRow>
                          ))}
                        </Fragment>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="trends" className="mt-6">
          {selectedTrend ? (
            <Card>
              <CardHeader className="space-y-3">
                <CardTitle className="flex items-center gap-2">
                  <TrendingUp className="h-4 w-4" />
                  {selectedTrend.testName} Trend
                </CardTitle>
                <label className="flex flex-wrap items-center gap-2 text-sm">
                  Lab to trend
                  <select
                    className="rounded-md border border-border bg-background px-3 py-2"
                    value={selectedTrend.key}
                    onChange={(event) => setSelectedTrendKey(event.target.value)}
                  >
                    {labTrends.map((trend) => (
                      <option key={trend.key} value={trend.key}>
                        {trend.unit ? `${trend.testName} (${trend.unit})` : trend.testName}
                      </option>
                    ))}
                  </select>
                </label>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={220}>
                  <LineChart data={selectedTrend.points}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis dataKey="time" />
                    <YAxis />
                    <Tooltip formatter={(value, _name, item) => [
                      `${item.payload?.reportedValue ?? value} ${selectedTrend.unit}`.trim(),
                      selectedTrend.testName,
                    ]} />
                    <Line type="linear" dataKey="value" stroke="#2563eb" strokeWidth={2} dot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
                <Table aria-label={`${selectedTrend.testName} trend measurements`}>
                  <TableHeader>
                    <TableRow><TableHead>Time</TableHead><TableHead>Result</TableHead></TableRow>
                  </TableHeader>
                  <TableBody>
                    {selectedTrend.points.map((point) => (
                      <TableRow key={point.id}>
                        <TableCell>{point.time}</TableCell>
                        <TableCell>{`${point.reportedValue ?? point.value} ${selectedTrend.unit}`.trim()}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          ) : (
            <p className="text-sm text-muted-foreground">Trends appear when a lab has two or more numeric results in the same units.</p>
          )}
        </TabsContent>
      </Tabs>

      {editingLab && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setEditingLab(null)}>
          <div className="relative w-full max-w-md rounded-lg bg-background p-6 shadow-xl" onClick={(event) => event.stopPropagation()}>
            <h3 className="mb-4 text-lg font-semibold">Correct {editingLab.testName}</h3>
            <div className="space-y-3">
              <label className="block text-sm font-medium">Value
                <input className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm" value={labEditForm.value} onChange={(event) => setLabEditForm((prev) => ({ ...prev, value: event.target.value }))} />
              </label>
              <label className="block text-sm font-medium">Unit
                <input className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm" value={labEditForm.unit} onChange={(event) => setLabEditForm((prev) => ({ ...prev, unit: event.target.value }))} />
              </label>
              <label className="block text-sm font-medium">Reference range
                <input className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm" value={labEditForm.referenceRange} onChange={(event) => setLabEditForm((prev) => ({ ...prev, referenceRange: event.target.value }))} />
              </label>
              {!isBaselineLab(editingLab) && editingLab.collectionTime ? (
                <label className="block text-sm font-medium">Adjust collection by minutes (− earlier, + later)
                  <input type="text" placeholder="0" className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm"
                    value={labEditForm.shiftMinutes}
                    onChange={(event) => setLabEditForm((prev) => ({ ...prev, shiftMinutes: event.target.value }))} />
                </label>
              ) : (
                <p className="text-xs text-muted-foreground">Timing for historical labs is set once in the lab set header.</p>
              )}
              <label className="block text-sm font-medium">Status
                <select className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm" value={labEditForm.status} onChange={(event) => setLabEditForm((prev) => ({ ...prev, status: event.target.value as LabResult['status'] }))}>
                  <option value="Normal">Normal</option>
                  <option value="Abnormal">Abnormal</option>
                  <option value="Critical">Critical</option>
                  <option value="Pending">Pending</option>
                </select>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setEditingLab(null)}>Cancel</Button>
              <Button onClick={() => void saveLabEdit()} disabled={isSavingLabEdit || !labEditForm.value.trim()}>
                {isSavingLabEdit ? 'Saving…' : 'Save correction'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Lab Entry Modal */}
      {canEditSharedBaseline && showManualLabModal && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowManualLabModal(false)}
        >
          <div 
            className="relative w-full max-w-md bg-background rounded-lg shadow-xl p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold mb-4">Add Manual Lab Result</h3>
            {forceBaseline && (
              <p className="-mt-2 mb-4 text-xs text-muted-foreground">
                {targetBaselineSetKey === 'new'
                  ? `Creates a new lab set (${newBaselineSetOffset.trim() || 'time required'}).`
                  : `Adds to ${baselineSets.find((set) => set.setKey === targetBaselineSetKey)?.label ?? 'the selected'} lab set.`}
              </p>
            )}
            {labSaveError && (
              <p role="alert" className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{labSaveError}</p>
            )}
            <div className="space-y-4">
              <div>
                <label className="text-sm font-medium">Test Name</label>
                <input
                  type="text"
                  className="w-full rounded-md border border-border px-3 py-2 text-sm mt-1"
                  placeholder="e.g., Hemoglobin"
                  value={manualLabForm.testName}
                  onChange={(e) => setManualLabForm((prev) => ({ ...prev, testName: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Value</label>
                <input
                  type="text"
                  className="w-full rounded-md border border-border px-3 py-2 text-sm mt-1"
                  placeholder="e.g., 12.5"
                  value={manualLabForm.value}
                  onChange={(e) => setManualLabForm((prev) => ({ ...prev, value: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Unit (optional)</label>
                <input
                  type="text"
                  className="w-full rounded-md border border-border px-3 py-2 text-sm mt-1"
                  placeholder="e.g., g/dL"
                  value={manualLabForm.unit}
                  onChange={(e) => setManualLabForm((prev) => ({ ...prev, unit: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Reference Range (optional)</label>
                <input
                  type="text"
                  className="w-full rounded-md border border-border px-3 py-2 text-sm mt-1"
                  placeholder="e.g., 12.0-15.5"
                  value={manualLabForm.referenceRange}
                  onChange={(e) => setManualLabForm((prev) => ({ ...prev, referenceRange: e.target.value }))}
                />
              </div>
              <div>
                <label className="text-sm font-medium">Status</label>
                <select
                  className="w-full rounded-md border border-border px-3 py-2 text-sm mt-1"
                  value={manualLabForm.status}
                  onChange={(e) => setManualLabForm((prev) => ({ ...prev, status: e.target.value as LabResult['status'] }))}
                >
                  <option value="Normal">Normal</option>
                  <option value="Abnormal">Abnormal</option>
                  <option value="Critical">Critical</option>
                  <option value="Pending">Pending</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 mt-6">
              <Button
                variant="outline"
                onClick={() => {
                  setShowManualLabModal(false);
                  setManualLabForm({ testName: '', value: '', unit: '', referenceRange: '', status: 'Normal' });
                }}
              >
                Cancel
              </Button>
              <Button
                onClick={async () => {
                  if (!manualLabForm.testName.trim() || !manualLabForm.value.trim()) return;
                  
                  const roomIdForScope = forceBaseline ? null : patient.roomId ?? null;
                  const assignmentForScope = forceBaseline ? null : assignmentId ?? null;
                  const target = forceBaseline ? planAuthoringTarget() : null;
                  if (forceBaseline && !target) return;

                  const draftLab: LabResult = {
                    id: `lab-${Date.now()}`,
                    patientId: patient.id,
                    assignmentId: assignmentForScope,
                    roomId: roomIdForScope,
                    overrideScope: forceBaseline ? 'baseline' : undefined,
                    testName: manualLabForm.testName.trim(),
                    value: manualLabForm.value.trim(),
                    unit: manualLabForm.unit.trim(),
                    referenceRange: manualLabForm.referenceRange.trim(),
                    status: manualLabForm.status,
                    collectionTime: new Date().toISOString(),
                    resultTime: new Date().toISOString(),
                    orderedBy: patient.attendingPhysician ?? 'Manual Entry',
                  };
                  const stamped = target ? await target.stamp([draftLab]) : [draftLab];
                  if (!mounted.current || !stamped) return;
                  const [newLab] = stamped;

                  if (isSandbox) {
                    setLabResults((prev) => {
                      const updated = [newLab, ...prev];
                      onSandboxLabsChange?.(updated);
                      return updated;
                    });
                  } else {
                    // Save to database
                    setLabSaveError(null);
                    const writeResult = await emrApi.addLabResults([newLab], roomIdForScope);
                    if (!writeResult.ok) {
                      setLabSaveError(`Could not save lab: ${writeResult.error}`);
                      return;
                    }
                    
                    // Refresh labs from database to get merged results
                    const refreshedLabs = await emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null);
                    setLabResults(refreshedLabs);
                  }

                  setShowManualLabModal(false);
                  setManualLabForm({ testName: '', value: '', unit: '', referenceRange: '', status: 'Normal' });
                }}
                disabled={!manualLabForm.testName.trim() || !manualLabForm.value.trim()}
              >
                Add Lab
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

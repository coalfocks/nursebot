import { Fragment, useEffect, useMemo, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/Tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/Table';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { TestTube, TrendingUp, Sparkles, Trash2, Pencil } from 'lucide-react';
import { generateLabResults, resolveLabTemplates } from '../lib/aiLabGenerator';
import { emrApi } from '../lib/api';
import type { Patient, LabResult } from '../lib/types';
import { supabase } from '../../../lib/supabase';
import { useAuthStore } from '../../../stores/authStore';
import { isSuperAdmin } from '../../../lib/roles';
import { instantLabs, pendingLabs } from '../lib/labCatalog';
import { useRequestIdentity } from '../../../hooks/useRequestIdentity';
import { readSupabaseErrorDiagnostic } from '../../../lib/supabaseErrorDiagnostic';
import { buildLabDisplayColumns, datetimeLocalToUtc, formatLabColumnLabel, formatLabRelativeTime } from '../lib/labDisplayTime';
import { firstRuntimeTime, formatPriorOffsetHours, formatStudentRelativeTime } from '../lib/studentDisplayTime';

interface LabResultsProps {
  patient: Patient;
  assignmentId?: string;
  refreshToken?: number;
  isSandbox?: boolean;
  sandboxLabs?: LabResult[];
  onSandboxLabsChange?: (labs: LabResult[]) => void;
  studentView?: boolean;
}

type LabTrendPoint = {
  time: string;
  value: number;
  status: LabResult['status'];
  baselineOffsetHours?: number | null;
  isBaseline: boolean;
};

export function LabResults({ patient, assignmentId, refreshToken, isSandbox, sandboxLabs, onSandboxLabsChange, studentView = false }: LabResultsProps) {
  const [labResults, setLabResults] = useState<LabResult[]>(sandboxLabs ?? []);
  const [isLoadingLabs, setIsLoadingLabs] = useState(!isSandbox);
  const [isGenerating, setIsGenerating] = useState(false);
  const [labSaveError, setLabSaveError] = useState<string | null>(null);
  const { profile } = useAuthStore();
  const canEdit = isSuperAdmin(profile);
  const forceBaseline = isSuperAdmin(profile);
  const [aiLabName, setAiLabName] = useState('');
  const [aiLabRequest, setAiLabRequest] = useState('');
  const [showManualLabModal, setShowManualLabModal] = useState(false);
  const [editingLab, setEditingLab] = useState<LabResult | null>(null);
  const [labEditForm, setLabEditForm] = useState({
    value: '',
    unit: '',
    referenceRange: '',
    status: 'Normal' as LabResult['status'],
    collectionTime: '',
    resultTime: '',
  });
  const [isSavingLabEdit, setIsSavingLabEdit] = useState(false);
  const [baselineOffsetDrafts, setBaselineOffsetDrafts] = useState<Record<string, string>>({});
  const [savingBaselineSet, setSavingBaselineSet] = useState<string | null>(null);
  const [newBaselineSetOffset, setNewBaselineSetOffset] = useState('12');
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
    setLabResults([]);
    if (isSandbox) {
      if (isCurrent(request)) setLabResults(sandboxLabs ?? []);
      setIsLoadingLabs(false);
      return;
    }
    setIsLoadingLabs(true);
    void (async () => {
      const data = await emrApi.listLabResults(patient.id, assignmentId, patient.roomId ?? null);
      if (!isCurrent(request)) return;
      setLabResults(data);
      setIsLoadingLabs(false);
    })();
  }, [patient.id, patient.roomId, assignmentId, refreshToken, isSandbox, sandboxLabs, capture, isCurrent]);

  useEffect(() => {
    if (!canEdit) return;
    setBaselineOffsetDrafts((current) => {
      const next = { ...current };
      labResults
        .filter((lab) => (lab.overrideScope ?? 'baseline') === 'baseline')
        .forEach((lab) => {
          const key = lab.baselineSetId ?? `legacy:${lab.collectionTime ?? lab.resultTime}`;
          if (!(key in next)) {
            next[key] = lab.baselineRelativeOffsetHours == null ? '' : String(lab.baselineRelativeOffsetHours);
          }
        });
      return next;
    });
  }, [canEdit, labResults]);

  useEffect(() => {
    const request = capture();
    setRoomMeta(null);
    if (!patient.roomId) {
      return;
    }
    void (async () => {
      const { data, error } = await emrApi.getRoomContext(patient.roomId, assignmentId);
      if (!isCurrent(request)) return;
      if (error) {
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
                assignmentId: assignmentId ?? null,
                roomId: patient.roomId ?? null,
                collectionTime: lab.collectionTime ?? new Date().toISOString(),
                resultTime: lab.resultTime ?? new Date().toISOString(),
                orderedBy: lab.orderedBy ?? 'Admission',
                status: lab.status ?? 'Normal',
              }));
            setLabResults((prev) => [...admissionLabs, ...prev]);
          }
        }
      }
    })();
  }, [assignmentId, patient.id, patient.roomId, capture, isCurrent]);

  const handleGenerateLabResults = async () => {
    if (!aiLabName.trim()) return;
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
      const authoredOffset = Number(newBaselineSetOffset);
      if (forceBaseline && (!Number.isFinite(authoredOffset) || authoredOffset < 0 || authoredOffset > 720)) {
        setLabSaveError('New lab set time must be between 0 and 720 hours prior.');
        return;
      }
      const authoredBaselineSetId = forceBaseline ? crypto.randomUUID() : undefined;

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

      const runTimestamp = new Date().toISOString();
      const labsWithAssignment: LabResult[] = generatedLabs.map((lab, index) => ({
        id: (lab as { id?: string }).id ?? `lab-${Date.now()}-${index}`,
        patientId: patient.id,
        assignmentId: assignmentForScope,
        roomId: roomIdForScope,
        overrideScope: forceBaseline ? 'baseline' : undefined,
        baselineSetId: authoredBaselineSetId,
        baselineRelativeOffsetHours: forceBaseline ? authoredOffset : undefined,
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
      .filter((lab) => (lab.overrideScope ?? 'baseline') !== 'baseline')
      .map((lab) => lab.collectionTime ?? lab.resultTime);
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
      labResults.reduce<Record<string, Record<string, LabResult>>>((acc, lab) => {
        const columnKey = labDisplayColumns.keyByLabId.get(lab.id);
        if (!columnKey) return acc;
        if (!acc[lab.testName]) {
          acc[lab.testName] = {};
        }
        acc[lab.testName][columnKey] = lab;
        return acc;
      }, {}),
    [labDisplayColumns.keyByLabId, labResults],
  );

  // Group labs by category
  const labsByCategory = useMemo(() => {
    const categories: Record<string, Record<string, Record<string, LabResult>>> = {};
    
    Object.entries(labsByTest).forEach(([testName, timeMap]) => {
      const category = getLabCategory(testName);
      if (!categories[category]) {
        categories[category] = {};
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
    
    const sorted: Record<string, Record<string, Record<string, LabResult>>> = {};
    categoryOrder.forEach(cat => {
      if (categories[cat]) {
        sorted[cat] = categories[cat];
      }
    });
    
    return sorted;
  }, [labsByTest]);

  const formatCollectionLabel = (columnKey: string) => {
    const column = labDisplayColumns.columns.find((entry) => entry.key === columnKey);
    return column ? formatLabColumnLabel(column.time, labResults, studentView, studentCaseClock) : 'Not recorded';
  };

  const formatStudentLabTime = (lab: LabResult, value?: string | null) => {
    if ((lab.overrideScope ?? 'baseline') === 'baseline') return formatPriorOffsetHours(lab.baselineRelativeOffsetHours);
    return formatStudentRelativeTime(value, studentCaseClock);
  };

  const baselineSets = useMemo(() => {
    const sets = new Map<string, LabResult[]>();
    labResults
      .filter((lab) => (lab.overrideScope ?? 'baseline') === 'baseline')
      .forEach((lab) => {
        const setKey = lab.baselineSetId ?? `legacy:${lab.collectionTime ?? lab.resultTime}`;
        if (!sets.has(setKey)) sets.set(setKey, []);
        sets.get(setKey)!.push(lab);
      });
    return Array.from(sets.entries()).map(([setKey, labs]) => ({
      setKey,
      setId: labs[0]?.baselineSetId ?? null,
      legacyTime: labs[0]?.collectionTime ?? labs[0]?.resultTime ?? null,
      labs,
    }));
  }, [labResults]);

  const saveBaselineOffset = async (setKey: string, setId: string | null, legacyTime: string | null) => {
    const raw = baselineOffsetDrafts[setKey]?.trim() ?? '';
    const offset = raw === '' ? null : Number(raw);
    if (offset !== null && (!Number.isFinite(offset) || offset < 0 || offset > 720)) {
      setLabSaveError('Baseline offset must be blank or between 0 and 720 hours prior.');
      return;
    }
    setSavingBaselineSet(setKey);
    setLabSaveError(null);
    const assignedSetId = setId ?? (legacyTime ? await emrApi.assignLegacyBaselineSet(patient.id, legacyTime, offset) : null);
    const saved = setId
      ? await emrApi.updateBaselineSetRelativeOffset(patient.id, setId, offset)
      : Boolean(assignedSetId);
    if (!saved || (!setId && !assignedSetId)) {
      setLabSaveError('Could not save this baseline set offset. No lab values or timestamps were changed.');
    } else {
      setLabResults((current) => current.map((lab) => {
        const matches = setId
          ? lab.baselineSetId === setId
          : (lab.baselineSetId == null && (lab.collectionTime ?? lab.resultTime) === legacyTime);
        return matches
          ? { ...lab, baselineSetId: assignedSetId ?? lab.baselineSetId, baselineRelativeOffsetHours: offset }
          : lab;
      }));
    }
    setSavingBaselineSet(null);
  };

  // Group labs by category for trending
  const labTrends = labResults.reduce<Record<string, LabTrendPoint[]>>((acc, lab) => {
    if (lab.status === 'Pending' || !lab.collectionTime) return acc;
    const numericValue =
      typeof lab.value === 'number' ? lab.value : Number.parseFloat(String(lab.value));
    if (Number.isNaN(numericValue)) return acc;
    if (!acc[lab.testName]) {
      acc[lab.testName] = [];
    }
    acc[lab.testName].push({
      time: lab.collectionTime,
      value: numericValue,
      status: lab.status,
      baselineOffsetHours: (lab.overrideScope ?? 'baseline') === 'baseline' ? lab.baselineRelativeOffsetHours : undefined,
      isBaseline: (lab.overrideScope ?? 'baseline') === 'baseline',
    });
    return acc;
  }, {});

  const labTrendsWithSequence = Object.fromEntries(
    Object.entries(labTrends).map(([key, data]) => [
      key,
      [...data]
        .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())
        .map((entry) => ({
          ...entry,
          time: studentView
            ? entry.isBaseline
              ? formatPriorOffsetHours(entry.baselineOffsetHours)
              : formatStudentRelativeTime(entry.time, studentCaseClock)
            : formatLabRelativeTime(entry.time, data[data.length - 1]?.time),
        })),
    ]),
  );

  const abnormalLabs = useMemo(() => labResults.filter((lab) => lab.status === 'Abnormal'), [labResults]);

  const startLabEdit = (lab: LabResult) => {
    setEditingLab(lab);
    setLabEditForm({
      value: String(lab.value ?? ''),
      unit: lab.unit,
      referenceRange: lab.referenceRange,
      status: lab.status,
      collectionTime: lab.collectionTime,
      resultTime: lab.resultTime ?? lab.collectionTime,
    });
    setLabSaveError(null);
  };

  const saveLabEdit = async () => {
    if (!editingLab || isSandbox) return;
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
          collectionTime: labEditForm.collectionTime,
          resultTime: labEditForm.resultTime || labEditForm.collectionTime,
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

  const handleDeleteLab = async (labId: string) => {
    if (!canEdit) return;
    const deletedLab = labResults.find((lab) => lab.id === labId);
    setLabSaveError(null);
    if (!deletedLab) return;
    setLabResults((prev) => prev.filter((lab) => lab.id !== labId));
    if (!isSandbox) {
      const { error } = await supabase.from('lab_results').update({ deleted_at: new Date().toISOString() }).eq('id', labId);
      if (error) {
        console.error('Failed to delete lab', error);
        setLabResults((prev) => [deletedLab, ...prev]);
        setLabSaveError(`Could not delete lab: ${error.message}`);
      }
    }
  };

  return (
    <div className="space-y-6">
      {labSaveError && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {labSaveError}
        </p>
      )}
      {canEdit && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-2xl font-bold">Laboratory Results</h2>
              <p className="text-muted-foreground">
                {isLoadingLabs ? 'Loading…' : `${abnormalLabs.length} Abnormal • ${labResults.length} Total`}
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
          <div className="grid grid-cols-1 md:grid-cols-[1.3fr,1fr,auto] gap-3 items-end">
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
                <label className="text-sm text-muted-foreground">New lab set time</label>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="New lab set time"
                    type="number"
                    min="0"
                    max="720"
                    step="1"
                    className="w-28 rounded-md border border-border px-3 py-2 text-sm"
                    value={newBaselineSetOffset}
                    onChange={(event) => setNewBaselineSetOffset(event.target.value)}
                  />
                  <span className="text-sm text-muted-foreground">hours prior</span>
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
                {isGenerating ? 'Generating...' : forceBaseline ? 'Add lab set' : 'Generate AI Labs'}
              </Button>
            </div>
          </div>
        </div>
      )}
      {!canEdit && (
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-2xl font-bold">Laboratory Results</h2>
            <p className="text-muted-foreground">
              {isLoadingLabs ? 'Loading…' : `${abnormalLabs.length} Abnormal • ${labResults.length} Total`}
            </p>
          </div>
        </div>
      )}

      {canEdit && baselineSets.length > 0 && (
        <Card>
          <CardHeader><CardTitle>Lab set time</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">Set the learner-facing relative time for each authored lab set. This changes timing metadata only; values, provenance, and stored timestamps remain unchanged.</p>
            {baselineSets.map(({ setKey, setId, legacyTime, labs }, index) => (
              <div key={setKey} className="flex flex-wrap items-center gap-2">
                <span className="min-w-48 text-sm font-medium">Lab set {index + 1}{setId ? ` · ${setId}` : ' · existing set'}</span>
                <input
                  aria-label={`Lab set time ${setKey}`}
                  type="number"
                  min="0"
                  max="720"
                  step="1"
                  className="w-28 rounded-md border border-border px-3 py-2 text-sm"
                  placeholder="Unknown"
                  value={baselineOffsetDrafts[setKey] ?? ''}
                  onChange={(event) => setBaselineOffsetDrafts((current) => ({ ...current, [setKey]: event.target.value }))}
                />
                <span className="text-sm text-muted-foreground">hours prior</span>
                <Button size="sm" variant="outline" disabled={savingBaselineSet === setKey} onClick={() => void saveBaselineOffset(setKey, setId, legacyTime)}>
                  {savingBaselineSet === setKey ? 'Saving…' : 'Save lab set time'}
                </Button>
                {!setId && <span className="text-xs text-muted-foreground">{labs.length} existing result(s) will receive an ID.</span>}
              </div>
            ))}
            <p className="text-xs text-muted-foreground">Use “Add lab set” above to create another independent authored set.</p>
          </CardContent>
        </Card>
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
                        {labDisplayColumns.columns.map((column) => (
                          <TableHead key={column.key} className="whitespace-nowrap">
                            {formatCollectionLabel(column.key)}
                          </TableHead>
                        ))}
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
                                const lab = resultsByTime?.[column.key];
                                return (
                                  <TableCell
                                    key={column.key}
                                    className={lab ? getStatusColor(lab.status) : 'text-muted-foreground'}
                                  >
                                    {lab ? (
                                      <div className="space-y-1">
                                        <div className="font-semibold">
                                          {lab.value}
                                          {lab.unit ? ` ${lab.unit}` : ''}
                                        </div>
                                        <div className="text-xs text-muted-foreground">{lab.referenceRange}</div>
                                        <div className="text-xs text-muted-foreground">{lab.status}</div>
                                        <div className="text-xs text-muted-foreground">
                                          Collected {studentView ? formatStudentLabTime(lab, lab.collectionTime) : (lab.collectionTime ? new Date(lab.collectionTime).toLocaleString() : 'Not recorded')}
                                          {lab.resultTime && ` • Resulted ${studentView ? formatStudentLabTime(lab, lab.resultTime) : new Date(lab.resultTime).toLocaleString()}`}
                                        </div>
                                        {canEdit && (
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
                                              onClick={() => void handleDeleteLab(lab.id)}
                                              title="Delete lab"
                                            >
                                              <Trash2 className="h-3 w-3" />
                                              Delete
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    ) : (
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
          {Object.keys(labTrendsWithSequence).length === 0 ? (
            <p className="text-sm text-muted-foreground">No trendable labs yet. Order labs to see trends.</p>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {Object.entries(labTrendsWithSequence)
                .slice(0, 4)
                .map(([testName, data]) => (
                  <Card key={testName}>
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <TrendingUp className="h-4 w-4" />
                        {testName} Trend
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      <ResponsiveContainer width="100%" height={200}>
                        <LineChart data={data}>
                          <CartesianGrid strokeDasharray="3 3" />
                          <XAxis dataKey="time" />
                          <YAxis />
                          <Tooltip />
                          <Line
                            type="monotone"
                            dataKey="value"
                            stroke="#2563eb"
                            strokeWidth={2}
                            dot={{ fill: '#2563eb', strokeWidth: 2, r: 4 }}
                          />
                        </LineChart>
                      </ResponsiveContainer>
                    </CardContent>
                  </Card>
                ))}
            </div>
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
              <label className="block text-sm font-medium">Collection time
                <input type="datetime-local" className="mt-1 w-full rounded-md border border-border px-3 py-2 text-sm" value={labEditForm.collectionTime.slice(0, 16)} onChange={(event) => setLabEditForm((prev) => ({ ...prev, collectionTime: datetimeLocalToUtc(event.target.value) }))} />
              </label>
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
      {showManualLabModal && (
        <div 
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={() => setShowManualLabModal(false)}
        >
          <div 
            className="relative w-full max-w-md bg-background rounded-lg shadow-xl p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold mb-4">Add Manual Lab Result</h3>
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

                  const newLab: LabResult = {
                    id: `lab-${Date.now()}`,
                    patientId: patient.id,
                    assignmentId: assignmentForScope,
                    roomId: roomIdForScope,
                    overrideScope: forceBaseline ? 'baseline' : undefined,
                    baselineSetId: forceBaseline ? crypto.randomUUID() : undefined,
                    baselineRelativeOffsetHours: forceBaseline ? Number(newBaselineSetOffset) : undefined,
                    testName: manualLabForm.testName.trim(),
                    value: manualLabForm.value.trim(),
                    unit: manualLabForm.unit.trim(),
                    referenceRange: manualLabForm.referenceRange.trim(),
                    status: manualLabForm.status,
                    collectionTime: new Date().toISOString(),
                    resultTime: new Date().toISOString(),
                    orderedBy: patient.attendingPhysician ?? 'Manual Entry',
                  };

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

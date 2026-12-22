import { ld05Groups, stageOrder } from '../lib/ld05Sequences';
import React, { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { Loader2, Plus, Search, MessageSquare, Download, Eye, RefreshCw, X, ArrowUp, ArrowDown } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import type { Database } from '../lib/database.types';
import { useAuthStore } from '../stores/authStore';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { hasAdminAccess, isSuperAdmin } from '../lib/roles';
import { checkClassAssignment, filterClassAssignableRooms, loadClassAssignableRoomIds, type ClassAssignableRoomIds } from '../lib/classAssignmentEligibility';
import {
  ASSIGNABLE_STUDENT_LOOKBACK_MONTHS,
  getAssignableStudentCutoffDate,
  isAssignableStudentProfile,
} from '../lib/studentVisibility';
import { isRoomVisibleToSchool } from '../lib/caseVisibility';
import { useRequestIdentity, type RequestToken } from '../hooks/useRequestIdentity';
import { getSchoolDisplayName } from '../hooks/useSchools';
import { classifyFeedbackScore } from '../lib/feedbackScore';
import { withTimeout } from '../lib/asyncTimeout';
import { buildAssignmentByIdQuery, buildAssignmentListQuery } from '../lib/assignmentQueries';
import { safeAnalyticsReturnPath } from '../lib/analyticsScope';
import { downloadText, eventContent, eventLabel, formatEvidenceTime, manifestToCsv, type AssignmentEventManifest } from '../lib/assignmentEventManifest';
import {
  PENDING_ASSIGNMENT_PLAN_VERSION,
  getMarVersionMismatches,
  getMissingAssignmentRows,
  pendingAssignmentInsert,
  pendingMaterializationArgs,
  resolveRoomMarPlan,
  readBackAssignmentVersions,
  ASSIGNMENT_WRITE_CHUNK,
  type AssignmentVersionRow,
  type MarLookupRpc,
  type PendingAssignmentCreate,
  type RoomMarPlan,
} from '../lib/assignmentCreation';

// MAR lookup/materialization RPCs are not in the generated Database types.
const assignmentRpc: MarLookupRpc = (name, args) =>
  (supabase as unknown as { rpc: MarLookupRpc }).rpc(name, args);
import { FeedbackSheet, feedbackSheetStyles, mapFeedbackSheet, renderFeedbackSheetHtml } from '../lib/feedbackSheet';
import type { FeedbackSheetAssignment } from '../lib/feedbackSheet';
import { clinicalTagKey, clinicalTagOptions, formatClinicalTags, hasClinicalTag, roomClinicalTags, type ClinicalRoomTagRelation } from '../lib/clinicalRoomTags';
import ClinicalTopicFilter from '../components/admin/ClinicalTopicFilter';

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  student: {
    id: string;
    full_name: string;
    study_year: number;
    email: string | null;
    school_id: string | null;
    specialization_interest: string | null;
  };
  room: ClinicalRoomTagRelation & {
    id: number;
    room_number: string;
    specialty_id: string | null;
    specialty_ids: string[] | null;
    difficulty_level: string | null;
    school_id: string;
  };
};

type Room = Database['public']['Tables']['rooms']['Row'] & ClinicalRoomTagRelation;
type Profile = Database['public']['Tables']['profiles']['Row'];
type AssignmentStudent = Pick<Profile, 'id' | 'full_name' | 'study_year' | 'email' | 'school_id' | 'specialization_interest' | 'created_at'>;
const studentDetails = (student: Pick<AssignmentStudent, 'study_year' | 'specialization_interest'>, school?: string) =>
  [student.study_year ? `Year ${student.study_year}` : '', student.specialization_interest?.trim(), school].filter(Boolean).join(' • ');

type ChatMessage = Database['public']['Tables']['chat_messages']['Row'];
type Specialty = Pick<Database['public']['Tables']['specialties']['Row'], 'id' | 'name'>;
type School = Database['public']['Tables']['schools']['Row'] & { display_name?: string | null };

type AssignmentCreateStatus = {
  kind: 'error' | 'success' | 'info';
  code: string;
  message: string;
  requestId?: string;
};

type EvidenceAudit = AssignmentEventManifest;

const assignmentListClient = {
  from: (table: 'student_room_assignments') => supabase.from(table),
};
const CATALOG_PAGE_SIZE = 500;

async function readCatalogPages<T extends { id: string | number }>(
  fetchPage: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown; count: number | null }>,
  incompleteMessage = 'The assignment list is incomplete or changed while loading. Please retry.',
  independentQueries = false,
) {
  const rows: T[] = [];
  const ids = new Set<T['id']>();
  const incomplete = new Error(incompleteMessage);
  let total: number | undefined;
  // Learn the server's page cap first. Only the assignment list builds an
  // independent query per range. Catalog and chat builders can be mutable.
  let size = CATALOG_PAGE_SIZE;
  while (total === undefined || rows.length < total) {
    const width = independentQueries && total !== undefined
      ? Math.min(3, Math.ceil((total - rows.length) / size)) : 1;
    const batch = await Promise.all(Array.from({ length: width }, (_, index) => {
      const start = rows.length + index * size;
      return fetchPage(start, start + size - 1);
    }));
    // Promise.all keeps offset order, even when the last request returns first.
    for (const { data, error, count } of batch) {
      if (error) throw error;
      if (count === null || !Number.isSafeInteger(count) || count < 0 || !data ||
          (total !== undefined && count !== total) || (!data.length && count > rows.length) ||
          rows.length + data.length > count) throw incomplete;
      if (independentQueries) {
        if (total === undefined) size = Math.min(size, data.length);
        if (data.length !== Math.min(size, count - rows.length)) throw incomplete;
      }
      total = count;
      for (const row of data) {
        if (ids.has(row.id)) throw incomplete;
        ids.add(row.id);
        rows.push(row);
      }
    }
  }
  return rows;
}

function readAssignmentPages(scope: string | null, current: () => boolean) {
  return readCatalogPages<Assignment>(async (start, end) => {
    if (!current()) throw new Error('The selected school changed.');
    const page = await buildAssignmentListQuery(assignmentListClient, scope).range(start, end);
    return { ...page, data: page.data as Assignment[] | null };
  }, undefined, true);
}

// Only match whole aliases. Preserve custom specialty labels, including numeric suffixes.
const specialtyAliases = new Map<string, string>([
  ['internalmedicine', 'im'], ['im', 'im'],
  ['obgyn', 'obgyn'], ['obstetricsandgynecology', 'obgyn'], ['obstetricsgynecology', 'obgyn'],
  ['surgery', 'surgery'], ['generalsurgery', 'surgery'],
  ['psychiatry', 'psych'], ['psych', 'psych'],
  ['pediatrics', 'peds'], ['pediatry', 'peds'], ['peds', 'peds'],
  ['emergencymedicine', 'em'], ['em', 'em'],
  ['familymedicine', 'fm'], ['fm', 'fm'],
]);

function specialtyKey(value?: string | null) {
  const name = value?.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
  return specialtyAliases.get(name.replace(/[\s.&/_-]/g, '')) ?? name;
}

type SpecialtyRef = Pick<Room, 'specialty_id' | 'specialty_ids'>;
const specialtyIds = (room: SpecialtyRef) => [room.specialty_id, ...(room.specialty_ids ?? [])]
  .filter((id): id is string => Boolean(id));

// A shared case can reference a specialty owned by its authoring school.
// Resolve only referenced names with the signed-in admin's existing access.
async function sharedSpecialties(
  rooms: Room[], scope: string, known: Specialty[], current: () => boolean,
) {
  const resolved = new Set(known.map(item => item.id));
  const missing = new Set<string>();
  for (const room of rooms) {
    if (room.school_id === scope || !isRoomVisibleToSchool(room, scope)) continue;
    for (const id of specialtyIds(room)) {
      if (!resolved.has(id)) missing.add(id);
    }
  }
  const ids = [...missing];
  const extra: Specialty[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    if (!current()) break;
    const batch = ids.slice(i, i + 50);
    const labels = supabase.from('specialties').select('id, name', { count: 'exact' })
      .in('id', batch).order('id');
    const matches = await readCatalogPages<Specialty>((start, end) => labels.range(start, end));
    extra.push(...matches.filter(label => batch.includes(label.id)));
  }
  return extra;
}

function AssignmentFeedback({ assignment }: { assignment: Assignment & { technical_incomplete?: boolean | null } }) {
  const feedback = assignment.nurse_feedback;
  const legacyValue = feedback && typeof feedback === 'object' && !Array.isArray(feedback)
    ? feedback.overall_score : undefined;
  const legacy = classifyFeedbackScore(legacyValue, 'legacy');
  const scores: string[] = [];
  for (const [name, value] of [['Communication', assignment.communication_score], ['MDM', assignment.mdm_score]] as const) {
    const score = classifyFeedbackScore(value);
    if (score.kind === 'canonical') scores.push(name + ' ' + score.displayText);
  }

  // A failed refresh can leave valid scores from an earlier assessment. Keep both facts visible.
  const status = assignment.feedback_status;
  const saved = scores.length > 0 || Boolean(feedback) || Boolean(assignment.feedback_generated_at);
  let label = saved ? 'Saved feedback' : 'No feedback yet';
  if (assignment.status === 'completed') {
    if (status === 'failed') label = 'Feedback unavailable';
    else if (status === 'processing' || status === 'pending') label = 'Feedback pending';
    else if (assignment.technical_incomplete && !scores.length && legacy.kind !== 'legacy') label = 'No score assigned';
    else if (status === 'completed') label = 'Feedback provided';
  }

  return (
    <div className="max-w-sm whitespace-normal text-sm">
      {scores.length > 0 && <div className="font-medium text-gray-900">{scores.join(' · ')}</div>}
      <div className={status === 'failed' ? 'text-amber-800' : 'text-gray-600'}>{label}</div>
      {legacy.kind === 'legacy' && (
        <details className="mt-1 text-xs text-gray-600">
          <summary className="cursor-pointer">{legacy.displayText}</summary>
          <p>{legacy.explanation}</p>
        </details>
      )}
    </div>
  );
}

export default function AssignmentManager() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, profile, activeSchoolId } = useAuthStore();
  const hasAdmin = hasAdminAccess(profile);
  const superAdmin = isSuperAdmin(profile);
  const scopedSchoolId = superAdmin ? activeSchoolId : profile?.school_id ?? null;
  const missingSchool = hasAdmin && !superAdmin && !scopedSchoolId;
  const canLoad = Boolean(user && hasAdmin && !missingSchool);
  const schoolScopeKey = JSON.stringify([user?.id, profile?.role, scopedSchoolId]);
  const schoolRequest = useRequestIdentity(schoolScopeKey);
  const [loadedSchoolScopeKey, setLoadedSchoolScopeKey] = useState<string | null>(null);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(true);
  const schoolLoading = loading || loadedSchoolScopeKey !== schoolScopeKey;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [students, setStudents] = useState<AssignmentStudent[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [schools, setSchools] = useState<School[]>([]);
  // Ordinary class assignment: eligible active teaching cases only (server list from
  // list_class_assignable_rooms AND the client mirror; the server trigger enforces the same rule).
  const [classEligibility, setClassEligibility] = useState<ClassAssignableRoomIds>({ status: 'loading' });
  const classEligibilitySeqRef = useRef(0);
  const assignableRooms = filterClassAssignableRooms(rooms, {
    schoolId: scopedSchoolId,
    schoolName: (schoolId) => schools.find((school) => school.id === schoolId)?.name ?? null,
    server: classEligibility,
  });
  const [filters, setFilters] = useState({
    status: '',
    studentId: '',
    roomIds: [] as string[],
    specialtyName: '',
    clinicalTag: '',
    search: ''
  });
  const [listPage, setListPage] = useState(0);
  useLayoutEffect(() => { setListPage(0); }, [filters, schoolScopeKey, assignments]);
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [targetingMode, setTargetingMode] = useState<'individual' | 'bulk'>('individual');
  const [selectedStudent, setSelectedStudent] = useState<string>('');
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [roomSpecialty, setRoomSpecialty] = useState('');
  const [roomClinicalTag, setRoomClinicalTag] = useState('');
  const [windowStart, setWindowStart] = useState<string>('');
  const [windowEnd, setWindowEnd] = useState<string>('');
  const [selectedTimezone, setSelectedTimezone] = useState<string>(Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Denver');
  const [bulkTargetSchoolId, setBulkTargetSchoolId] = useState<string>('');
  const [bulkTargetSpecialty, setBulkTargetSpecialty] = useState<string>('');
  const [selectedBulkStudents, setSelectedBulkStudents] = useState<string[]>([]);
  const [createStatusMessage, setCreateStatus] = useState<AssignmentCreateStatus | null>(null);
  const [pendingCreateByScope, setPendingCreateByScope] = useState<{
    key: string; request: PendingAssignmentCreate;
  } | null>(null);
  const [createInFlight, setCreateInFlight] = useState(false);
  const createLock = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const canContinueCreate = (scope: RequestToken) => mounted.current && schoolRequest.isCurrent(scope);
  const mutationToken = useRef<RequestToken | null>(null);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');
  const [editingAssignment, setEditingAssignment] = useState<{
    original: Assignment;
    schoolKey: string;
    release: string;
    id: string;
    window_start: string;
    window_end: string;
  } | null>(null);
  const [showChatModal, setShowChatModal] = useState(false);
  const [selectedChatMessages, setSelectedChatMessages] = useState<ChatMessage[]>([]);
  const [chatLoading, setChatLoading] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [selectedAssignment, setSelectedAssignment] = useState<Assignment | null>(null);
  const [reviewAssignment, setReviewAssignment] = useState<Assignment | null>(null);
  const [showEvidenceModal, setShowEvidenceModal] = useState(false);
  const [evidenceAudit, setEvidenceAudit] = useState<EvidenceAudit | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);
  const [evidenceError, setEvidenceError] = useState<string | null>(null);
  const evidenceCloseButtonRef = useRef<HTMLButtonElement>(null);
  // Chat evidence is secondary: a failed lookup must never hide assignments or read as "no chat".
  // 'loaded' = lookup confirmed which assignments have persisted chat; 'unavailable' = lookup failed (unknown).
  const [chatResult, setChatResult] = useState<{
    key: string; source: Assignment[]; status: 'loaded' | 'unavailable'; ids: Set<string>;
  } | null>(null);
  const [chatRetry, setChatRetry] = useState(0);
  const chatRequestId = useRef(0);
  // Monotonic list-load token: responses from an older load (e.g. before a school switch) are discarded.
  const listLoadSeqRef = useRef(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [rerunningAssessments, setRerunningAssessments] = useState<Set<string>>(new Set());
  const assignableStudents = students.filter((student) => isAssignableStudentProfile(student));
  const assignableStudentCutoff = getAssignableStudentCutoffDate();
  const requestedStudentId = searchParams.get('studentId');
  // Deep link from educator Analytics: open the authorized admin review for this exact attempt.
  const requestedAttemptId = searchParams.get('attempt');
  const requestedPanel: 'feedback' | 'evidence' = searchParams.get('panel') === 'feedback' ? 'feedback' : 'evidence';
  const analyticsReturnPath = safeAnalyticsReturnPath(searchParams.get('returnTo'));
  // Analytics already chose an attempt. Defer the roster, room directory and
  // class eligibility requests until the user actually opens Case Assignments.
  const directReview = Boolean(requestedAttemptId && analyticsReturnPath);
  const [attemptLinkStatus, setAttemptLinkStatus] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const linkRequest = useRequestIdentity(JSON.stringify([schoolScopeKey, requestedAttemptId, requestedPanel, directReview]));
  const handledAttemptLinkRef = useRef<string | null>(null);
  const evidenceRequestId = useRef(0);
  const pendingAssignmentStorageKey = user && canLoad
    ? `assignment-create-pending:${user.id}:${scopedSchoolId ?? 'all-schools'}`
    : null;
  const pendingAssignmentCreate = pendingCreateByScope && pendingCreateByScope.key === pendingAssignmentStorageKey
    ? pendingCreateByScope.request : null;
  const createStatus: AssignmentCreateStatus | null = createStatusMessage ?? (pendingAssignmentCreate ? {
    kind: 'info',
    code: 'ASSIGNMENT_CREATE_RECOVERED',
    message: 'An earlier assignment request was not confirmed. Retry the original request to read back its assignments.',
    requestId: pendingAssignmentCreate.requestId,
  } : null);

  const resetAssignmentDraft = useCallback(() => {
    setSelectedStudent('');
    setStudentSearch('');
    setSelectedRooms([]);
    setRoomSpecialty('');
    setRoomClinicalTag('');
    setWindowStart('');
    setWindowEnd('');
    setTargetingMode('individual');
    setBulkTargetSchoolId('');
    setBulkTargetSpecialty('');
    setSelectedBulkStudents([]);
  }, []);

  useEffect(() => {
    setShowAssignModal(false);
    setFilters(previous => previous.clinicalTag ? { ...previous, clinicalTag: '' } : previous);
    setCreateStatus(null);
    resetAssignmentDraft();
    mutationToken.current = null;
    setEditingAssignment(null);
    setSavingSchedule(false);
    setScheduleError('');
  }, [schoolScopeKey, resetAssignmentDraft]);

  useEffect(() => {
    if (!pendingAssignmentStorageKey || pendingAssignmentCreate) return;
    try {
      const raw = window.localStorage.getItem(pendingAssignmentStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PendingAssignmentCreate;
      if (typeof parsed.requestId === 'string' && Array.isArray(parsed.assignments) && parsed.assignments.length > 0) {
        setPendingCreateByScope({ key: pendingAssignmentStorageKey, request: parsed });
      }
    } catch (error) {
      console.error('Unable to recover pending assignment creation:', error);
      window.localStorage.removeItem(pendingAssignmentStorageKey);
    }
  }, [pendingAssignmentStorageKey, pendingAssignmentCreate]);

  const persistPendingAssignmentCreate = (request: PendingAssignmentCreate) => {
    if (!pendingAssignmentStorageKey) return;
    setPendingCreateByScope({ key: pendingAssignmentStorageKey, request });
    try {
      window.localStorage.setItem(pendingAssignmentStorageKey, JSON.stringify(request));
    } catch (error) {
      console.error('Unable to persist pending assignment creation:', error);
    }
  };

  const clearPendingAssignmentCreate = () => {
    if (!pendingAssignmentStorageKey) return;
    setPendingCreateByScope(current => current?.key === pendingAssignmentStorageKey ? null : current);
    try {
      window.localStorage.removeItem(pendingAssignmentStorageKey);
    } catch (error) {
      console.error('Unable to clear pending assignment creation:', error);
    }
  };

  // Eligible-case list for the picker. Never fails the assignment list; on failure the picker offers nothing.
  const loadClassEligibility = async () => {
    const seq = ++classEligibilitySeqRef.current;
    setClassEligibility({ status: 'loading' });
    const result = await loadClassAssignableRoomIds(supabase as unknown as Parameters<typeof loadClassAssignableRoomIds>[0], scopedSchoolId);
    if (seq === classEligibilitySeqRef.current) setClassEligibility(result);
  };

  useEffect(() => {
    if (!canLoad) return;
    const request = schoolRequest.capture();
    handledAttemptLinkRef.current = null;
    const seq = ++listLoadSeqRef.current;
    const isCurrent = () => seq === listLoadSeqRef.current && schoolRequest.isCurrent(request);
    evidenceRequestId.current += 1;
    chatRequestId.current += 1;
    setSelectedChatMessages([]);
    setSelectedAssignment(null);
    setReviewAssignment(null);
    setShowEvidenceModal(false);
    setShowChatModal(false);
    setEvidenceAudit(null);
    setEvidenceError(null);
    setAttemptLinkStatus(null);
    if (directReview) {
      setLoading(true);
      setAssignments([]);
      setRooms([]);
      return;
    }
    const loadData = async () => {
      setLoading(true);
      setLoadError(null);
      classEligibilitySeqRef.current += 1;
      setClassEligibility({ status: 'loading' });
      // Never show rows from a previous school scope while the new scope loads (or if it fails).
      setAssignments([]);
      setChatResult(null);
      let reading = true;
      try {
        const assignmentsQuery = readAssignmentPages(scopedSchoolId, () => reading && isCurrent());

        let studentsQuery = supabase
          .from('profiles')
          .select('id, full_name, study_year, email, role, school_id, specialization_interest, created_at', { count: 'exact' })
          .eq('role', 'student')
          .order('full_name')
          .order('id');

        const loadRooms = async (includeTags: boolean) => {
          const directory = supabase.from('rooms');
          const builder = includeTags
            ? directory.select('*, room_clinical_tags(labels)', { count: 'exact' })
            : directory.select('*', { count: 'exact' });
          let roomsQuery = builder.order('room_number').order('id');
          if (scopedSchoolId) {
            roomsQuery = roomsQuery.or(`school_id.eq.${scopedSchoolId},available_school_ids.cs.{${scopedSchoolId}},available_school_ids.eq.{}`);
          }
          return readCatalogPages<Room>((start, end) => roomsQuery.range(start, end));
        };
        const loadRoomDirectory = async () => {
          try {
            return await loadRooms(true);
          } catch (error) {
            // An older deployment may lack tag storage. Restart paging under the same scope.
            const failure = error as { code?: string; message?: string } | null;
            if (!isCurrent() || !['PGRST200', 'PGRST205', '42P01'].includes(failure?.code ?? '')
              || !failure?.message?.includes('room_clinical_tags')) throw error;
            return loadRooms(false);
          }
        };

        let specialtiesQuery = supabase
          .from('specialties')
          .select('id, name', { count: 'exact' })
          .order('name')
          .order('id');

        let schoolsQuery = supabase.from('schools').select('*', { count: 'exact' }).order('name').order('id');
        if (scopedSchoolId) {
          schoolsQuery = schoolsQuery.eq('id', scopedSchoolId);
          studentsQuery = studentsQuery.eq('school_id', scopedSchoolId);
          specialtiesQuery = specialtiesQuery.or(`school_id.eq.${scopedSchoolId},school_id.is.null`);
        }

        const [
          assignmentsResult,
          scopedStudents,
          scopedRooms,
          scopedSpecialties,
          scopedSchools,
        ] = await withTimeout(Promise.all([
          assignmentsQuery,
          readCatalogPages((start, end) => studentsQuery.range(start, end)),
          loadRoomDirectory(),
          readCatalogPages((start, end) => specialtiesQuery.range(start, end)),
          readCatalogPages((start, end) => schoolsQuery.range(start, end)),
        ]), 'case assignments data load', 30000);


        if (!isCurrent()) return;
        const shared = scopedSchoolId
          ? await withTimeout(sharedSpecialties(scopedRooms, scopedSchoolId, scopedSpecialties, isCurrent), 'shared specialty labels', 15000)
          : [];
        if (!isCurrent()) return;
        const loadedAssignments = assignmentsResult.filter(a => a.room !== null);
        if (!schoolRequest.isCurrent(request)) return;
        setAssignments(loadedAssignments);
        setStudents(scopedStudents);
        setRooms(scopedRooms);
        setSpecialties([...scopedSpecialties, ...shared]);
        setSchools(scopedSchools);
        void loadClassEligibility();
      } catch (error) {
        if (!isCurrent()) return;
        console.error('Error fetching data:', error);
        // Fail closed: primary assignment or scope failures show no rows at all.
        setAssignments([]);
        setLoadError(error instanceof Error ? error.message : 'Unable to load case assignments.');
      } finally {
        reading = false;
        if (isCurrent()) {
          setLoadedSchoolScopeKey(schoolScopeKey);
          setLoading(false);
        }
      }
    };

    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoad, scopedSchoolId, schoolRequest, schoolScopeKey, reloadToken, directReview]);

  useEffect(() => {
    if (!canLoad || loadError || schoolLoading || !requestedStudentId || showAssignModal || pendingAssignmentCreate) return;

    const requestedStudent = assignableStudents.find((student) => student.id === requestedStudentId);
    if (!requestedStudent) {
      setCreateStatus({
        kind: 'error',
        code: 'STUDENT_NOT_ASSIGNABLE',
        message: 'That student is not available in the current school scope or assignment window.',
      });
      setSearchParams({}, { replace: true });
      return;
    }

    setTargetingMode('individual');
    setSelectedStudent(requestedStudent.id);
    setStudentSearch(requestedStudent.full_name);
    setCreateStatus(null);
    setShowAssignModal(true);
    setSearchParams({}, { replace: true });
  }, [assignableStudents, canLoad, loadError, schoolLoading, pendingAssignmentCreate, requestedStudentId, setSearchParams, showAssignModal]);

  const handleViewEvidence = useCallback(async (assignment: Assignment) => {
    if (scopedSchoolId && assignment.school_id !== scopedSchoolId) return;
    const request = schoolRequest.capture();
    chatRequestId.current += 1;
    setShowChatModal(false);
    setSelectedChatMessages([]);
    const id = ++evidenceRequestId.current;
    const current = () => schoolRequest.isCurrent(request) && evidenceRequestId.current === id;
    setSelectedAssignment(assignment);
    setShowEvidenceModal(true);
    setEvidenceAudit(null);
    setEvidenceError(null);
    setEvidenceLoading(true);
    try {
      const { data, error: manifestError } = await withTimeout(supabase.rpc(
        'get_assignment_event_manifest' as never, { p_assignment_id: assignment.id } as never,
      ), 'Assignment timeline');
      const manifest = data as unknown as EvidenceAudit | null;
      if (!current()) return;
      if (manifestError) throw manifestError;
      if (!manifest || !Array.isArray(manifest.events)) throw new Error('The assignment history manifest was not returned by the server.');
      if (manifest.assignment_id !== assignment.id) throw new Error('This timeline does not match the selected attempt.');
      if (!Array.isArray(manifest.gaps) || manifest.gaps.some((gap) => typeof gap !== 'string') ||
          manifest.events.some((entry) => !entry || typeof entry.event_id !== 'string' ||
            typeof entry.event_type !== 'string' ||
            (entry.occurred_at != null && typeof entry.occurred_at !== 'string') ||
            (entry.timezone != null && typeof entry.timezone !== 'string'))) {
        throw new Error('The returned timeline is incomplete. Close this review and try again.');
      }
      setEvidenceAudit(manifest);
    } catch (error) {
      if (!current()) return;
      console.error('Error fetching assignment evidence audit:', error);
      setEvidenceError(error instanceof Error ? error.message : 'Unable to read assignment evidence audit.');
    } finally {
      if (current()) setEvidenceLoading(false);
    }
  }, [scopedSchoolId, schoolRequest]);

  // History navigation may change or remove a deep link without remounting this page.
  // Remove the previous review before the next link becomes visible.
  useLayoutEffect(() => {
    handledAttemptLinkRef.current = null;
    evidenceRequestId.current += 1;
    chatRequestId.current += 1;
    setShowChatModal(false);
    setSelectedChatMessages([]);
    setShowEvidenceModal(false);
    setEvidenceAudit(null);
    setEvidenceError(null);
    setReviewAssignment(null);
    setAttemptLinkStatus(null);
  }, [schoolScopeKey, requestedAttemptId, requestedPanel, directReview]);

  const linkMounted = useRef(false);
  useLayoutEffect(() => {
    linkMounted.current = true;
    return () => { linkMounted.current = false; evidenceRequestId.current += 1; };
  }, []);

  useEffect(() => {
    if (!canLoad || !requestedAttemptId || (!directReview && (schoolLoading || loadError))) return;
    const request = linkRequest.capture();
    const linkKey = request.key;
    if (handledAttemptLinkRef.current === linkKey) return;
    handledAttemptLinkRef.current = linkKey;
    const open = (assignment: Assignment) => {
      if (!linkRequest.isCurrent(request)) return;
      // The room may belong to a different school when this assignment uses a shared teaching case.
      if (!assignment.student_id || assignment.student?.id !== assignment.student_id ||
          assignment.room_id == null || assignment.room?.id !== assignment.room_id) {
        setAttemptLinkStatus({ kind: 'error', message: 'The linked attempt is not available to you in the current school scope.' });
        return;
      }
      setAttemptLinkStatus(null);
      if (requestedPanel === 'feedback') setReviewAssignment(assignment);
      else void handleViewEvidence(assignment);
    };
    const listed = !directReview && assignments.find((assignment) =>
      assignment.id === requestedAttemptId && (!scopedSchoolId || assignment.school_id === scopedSchoolId),
    );
    if (listed && requestedPanel === 'evidence') { open(listed); return; }
    // Saved feedback needs the complete row even if its summary was in the directory.
    setAttemptLinkStatus({ kind: 'info', message: 'Opening the linked attempt…' });
    void (async () => {
      try {
        const current = () => linkMounted.current && linkRequest.isCurrent(request);
        const load = (tags: boolean) => buildAssignmentByIdQuery(supabase as never, requestedAttemptId, scopedSchoolId, tags);
        const readRow = async () => {
          const includeTags = directReview && requestedPanel === 'feedback';
          const result = await load(includeTags);
          const failure = result.error as { code?: string; message?: string } | null;
          // Older deployments have no tag relation. Keep the same ID, school,
          // permissions and timeout when retrying without optional metadata.
          if (includeTags && current() && ['PGRST200', 'PGRST205', '42P01'].includes(failure?.code ?? '')
            && failure?.message?.includes('room_clinical_tags')) return load(false);
          return result;
        };
        const { data, error } = await withTimeout(readRow(), 'Linked assignment');
        if (!current()) return;
        const row = data as Assignment | null;
        if (error || !row?.room || !row.student || row.id !== requestedAttemptId ||
            (scopedSchoolId && row.school_id !== scopedSchoolId)) {
          setAttemptLinkStatus({ kind: 'error', message: 'The linked attempt is not available to you in the current school scope.' });
          return;
        }
        open(row);
      } catch {
        if (linkMounted.current && linkRequest.isCurrent(request)) {
          setAttemptLinkStatus({ kind: 'error', message: 'The linked attempt could not be loaded. Return to Analytics and try again.' });
        }
      }
    })();
    // Guarded by handledAttemptLinkRef so each deep link opens once, even when the list reloads.
  }, [assignments, canLoad, loadError, schoolLoading, requestedAttemptId, requestedPanel, scopedSchoolId, linkRequest, handleViewEvidence, directReview]);

  const clearAttemptLink = () => {
    if (!requestedAttemptId) return;
    const next = new URLSearchParams(searchParams);
    next.delete('attempt');
    next.delete('panel');
    setSearchParams(next, { replace: true });
  };

  const fetchAssignments = async (): Promise<void> => {
    const request = schoolRequest.capture();
    const seq = listLoadSeqRef.current;
    const data = await withTimeout(readAssignmentPages(scopedSchoolId,
      () => seq === listLoadSeqRef.current && schoolRequest.isCurrent(request)), 'assignment refresh', 30000);
    // A school switch started a newer load: drop this (older-scope) response.
    if (seq !== listLoadSeqRef.current) return;
    const loadedAssignments = data.filter(a => a.room !== null);
    if (!schoolRequest.isCurrent(request)) return;
    setAssignments(loadedAssignments);
  };

  const validateRoomOrdersConfig = (room: Room): boolean => {
    if (!room.orders_config) return false;
    const config = room.orders_config as { labs?: Array<{ name: string; type: string }> };
    return Array.isArray(config.labs) && config.labs.length > 0;
  };


  const validateAssignmentDates = (
    windowStart: string,
    windowEnd: string
  ): { valid: boolean; error?: string } => {
    const windowStartUTC = convertToUTC(windowStart, selectedTimezone);
    const windowEndUTC = convertToUTC(windowEnd, selectedTimezone);

    if (!windowStartUTC || !windowEndUTC) {
      return { valid: false, error: 'Please provide valid window start and end times.' };
    }

    const windowStartMs = windowStartUTC.getTime();
    const windowEndMs = windowEndUTC.getTime();

    // Check that window start is not in the past
    const now = new Date();
    if (windowStartMs < now.getTime()) {
      return { valid: false, error: 'Window start cannot be in the past.' };
    }

    // Check that window end is after window start
    if (windowEndMs <= windowStartMs) {
      return { valid: false, error: 'Window end must be after the window start.' };
    }

    // Ensure there's enough time for the window (at least 20 minutes for multiple cases)
    const minWindowDuration = FIRST_CASE_WINDOW_MINUTES * 60 * 1000; // 20 minutes in ms
    if (windowEndMs - windowStartMs < minWindowDuration) {
      return { valid: false, error: 'Window must be at least 20 minutes long (first case within 20 minutes of start).' };
    }

    return { valid: true };
  };

  // Slot padding: ensures minimum time between any two assignments
  const SLOT_PADDING_MINUTES = 20;
  const FIRST_CASE_WINDOW_MINUTES = 20;
  const minimumWindowMinutes = Math.max(FIRST_CASE_WINDOW_MINUTES, (selectedRooms.length - 1) * SLOT_PADDING_MINUTES);

  const moveSelectedRoom = (roomId: string, direction: 'up' | 'down') => {
    setSelectedRooms((prev) => {
      const currentIndex = prev.indexOf(roomId);
      if (currentIndex === -1) return prev;
      const nextIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const next = [...prev];
      [next[currentIndex], next[nextIndex]] = [next[nextIndex], next[currentIndex]];
      return next;
    });
  };

  const buildRandomGaps = (count: number, minGapMs: number, extraMs: number): number[] => {
    if (count <= 0) return [];
    if (extraMs <= 0) return Array.from({ length: count }, () => minGapMs);
    const weights = Array.from({ length: count }, () => Math.random());
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const extras = weights.map((weight) => Math.floor((weight / totalWeight) * extraMs));
    let remainder = extraMs - extras.reduce((sum, value) => sum + value, 0);
    for (let i = 0; i < extras.length && remainder > 0; i += 1) {
      extras[i] += 1;
      remainder -= 1;
    }
    return extras.map((extra) => minGapMs + extra);
  };

  const readBackCreatedAssignments = async (request: PendingAssignmentCreate, scope: RequestToken) => {
    // Keep both the request-size bound and exact pagination for lower PostgREST row caps.
    const versions = await readBackAssignmentVersions(async (ids) => {
      const data = await withTimeout(readCatalogPages<AssignmentVersionRow>((first, last) => {
        if (!canContinueCreate(scope)) throw new Error('School selection changed.');
        return supabase.from('student_room_assignments')
          .select('id, case_key_version', { count: 'exact' })
          .in('id', ids)
          .order('id')
          .range(first, last);
      }, 'Assignment verification is incomplete. Please retry.'), 'Checking assignments');
      return { data, error: null };
    }, request.assignments.map(row => row.id));
    const existingIds = new Set(versions.keys());
    return {
      existingIds,
      versions,
      missing: getMissingAssignmentRows(request.assignments, existingIds),
    };
  };

  const createError = (code: string, message: string) => {
    const error = new Error(message);
    (error as Error & { code?: string }).code = code;
    return error;
  };

  const confirmAssignmentCreate = async (request: PendingAssignmentCreate, scope: RequestToken) => {
    const beforeInsert = await readBackCreatedAssignments(request, scope);
    if (request.planVersion === PENDING_ASSIGNMENT_PLAN_VERSION && getMarVersionMismatches(request.assignments, beforeInsert.versions).length) {
      throw createError('ASSIGNMENT_MAR_VERSION_MISMATCH', 'A saved assignment has a different MAR version. Check it before resuming.');
    }
    if (beforeInsert.missing.length > 0) {
      // A request persisted by an older build carries no frozen MAR plan. Never replay it unversioned.
      if (request.planVersion !== PENDING_ASSIGNMENT_PLAN_VERSION) {
        throw createError('ASSIGNMENT_CREATE_LEGACY_REQUEST', `An earlier unconfirmed request from a previous version has ${beforeInsert.missing.length} assignment(s) that were not created. Discard it and create them again so they keep their MAR history.`);
      }
      // Automatic MAR source: one transactional, request-id idempotent RPC per assignment.
      for (const row of beforeInsert.missing.filter((assignment) => assignment.mar_source === 'automatic')) {
        if (!canContinueCreate(scope)) throw new Error('School selection changed.');
        const { error } = await withTimeout(assignmentRpc('create_assignment_with_mar_materialization', pendingMaterializationArgs(row)), 'Saving assignment history');
        // MAR_ASSIGNMENT_ALREADY_EXISTS: committed by an earlier attempt whose response was lost; verified by the read-back below.
        if (error && !/MAR_ASSIGNMENT_ALREADY_EXISTS/.test(error.message ?? '')) throw error;
      }
      // Manual packet (pinned case version -> frozen snapshot trigger) and no-MAR rows: direct inserts in batches of
      // <=100 rows so a large bulk (e.g. 1,020 rows) never sends one oversized request body. Every row carries its
      // pre-generated id, so if a later batch fails the retry reads back first and inserts only what is missing.
      const direct = beforeInsert.missing.filter((assignment) => assignment.mar_source !== 'automatic');
      for (let from = 0; from < direct.length; from += ASSIGNMENT_WRITE_CHUNK) {
        if (!canContinueCreate(scope)) throw new Error('School selection changed.');
        const { error } = await withTimeout(supabase.from('student_room_assignments')
          .insert(direct.slice(from, from + ASSIGNMENT_WRITE_CHUNK).map(pendingAssignmentInsert)), 'Saving assignments');
        if (error) throw error;
      }
    }
    const afterInsert = await readBackCreatedAssignments(request, scope);
    if (afterInsert.missing.length > 0) {
      throw createError('ASSIGNMENT_CREATE_UNCONFIRMED', 'Assignment creation returned without confirming every requested assignment. The request is retained for a safe retry.');
    }
    const mismatched = getMarVersionMismatches(request.assignments, afterInsert.versions);
    if (request.planVersion === PENDING_ASSIGNMENT_PLAN_VERSION && mismatched.length > 0) {
      throw createError('ASSIGNMENT_MAR_VERSION_MISMATCH', `Assignment ${mismatched[0].id} exists but is not pinned to its MAR version ${mismatched[0].case_key_version}. Nothing else was changed; inspect it before retrying.`);
    }
    const groups = ld05Groups(request.assignments);
    for (let i=0; i<groups.length; i+=100) {
      if (!canContinueCreate(scope)) throw new Error('School selection changed.');
      const chunk = groups.slice(i,i+100);
      const { data, error } = await withTimeout(assignmentRpc('ld05_link_vital_sequences', { p_groups: chunk }), 'Linking L&D observations');
      if (error || data !== chunk.length) {
        throw createError('ASSIGNMENT_CREATE_UNCONFIRMED', 'Assignments exist. L&D observation links were not confirmed. Retry the original request to recheck without duplicating cases.');
      }
    }
  };

  const finishConfirmedAssignmentCreate = async (request: PendingAssignmentCreate, scope: RequestToken) => {
    if (!canContinueCreate(scope)) return;
    clearPendingAssignmentCreate();
    const { requestId, assignments: { length } } = request;
    const roomCount = new Set(request.assignments.map(row => row.room_id)).size;
    const learnerCount = new Set(request.assignments.map(row => row.student_id)).size;
    setCreateStatus({ kind: 'success', code: 'ASSIGNMENT_CREATE_CONFIRMED', message: `Assignment creation confirmed (${length} assignment${length === 1 ? '' : 's'}). ${roomCount} case${roomCount === 1 ? '' : 's'} for ${learnerCount} student${learnerCount === 1 ? '' : 's'}. Each case opens at its scheduled time.`, requestId });
    setShowAssignModal(false);
    resetAssignmentDraft();
    try {
      await fetchAssignments();
    } catch (error) {
      console.error('Assignment created but list refresh failed:', error);
      if (canContinueCreate(scope)) {
        setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_CONFIRMED_REFRESH_FAILED', message: 'Assignment creation was confirmed, but the admin list could not be refreshed. Refresh the page to read it back; no second create was attempted.', requestId });
      }
    }
  };

  const handleAssign = async () => {
    if (createLock.current || schoolLoading || createInFlight) return;
    createLock.current = true;
    setCreateInFlight(true);
    try {
      await submitAssignments();
    } finally {
      createLock.current = false;
      setCreateInFlight(false);
    }
  };

  const submitAssignments = async () => {
    const scope = schoolRequest.capture();
    let activeRequestId = pendingAssignmentCreate?.requestId;
    const fail = (code: string, message: string) => {
      if (canContinueCreate(scope)) setCreateStatus({ kind: 'error', code, message, requestId: activeRequestId });
    };

    // An uncertain response owns its original rows. Read them back first;
    // never rebuild a request from editable form state or create duplicates.
    if (pendingAssignmentCreate) {
      const request = pendingAssignmentCreate;
      activeRequestId = request.requestId;
      setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_RETRYING', message: `Checking the original request before retrying ${request.assignments.length} assignment${request.assignments.length === 1 ? '' : 's'}…`, requestId: request.requestId });
      try {
        await confirmAssignmentCreate(request, scope);
        await finishConfirmedAssignmentCreate(request, scope);
      } catch (error) {
        console.error('Error retrying assignment creation:', error);
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'ASSIGNMENT_CREATE_RETRY_FAILED';
        fail(code, error instanceof Error ? error.message : 'The original creation request is still unconfirmed. Your draft is retained.');
      }
      return;
    }

    if (selectedRooms.length === 0 || !user || !windowStart || !windowEnd) {
      fail('ASSIGNMENT_INPUT_REQUIRED', 'Select at least one room and provide the window start and end times.');
      return;
    }

    // Validate that all selected rooms have orders configured
    const selectedRoomsData = assignableRooms.filter(r => selectedRooms.includes(r.id.toString()));
    if (selectedRoomsData.length !== selectedRooms.length) {
      fail('ROOM_NOT_FOUND', 'One or more selected rooms is no longer available. Refresh and try again.');
      return;
    }

    const invalidRooms = selectedRoomsData.filter(room => !validateRoomOrdersConfig(room));
    if (invalidRooms.length > 0) {
      fail('ROOM_ORDERS_NOT_READY', `The following rooms do not have orders configured: ${invalidRooms.map(r => `Room ${r.room_number}`).join(', ')}. Configure them before creating assignments.`);
      return;
    }

    // Validate date constraints
    const dateValidation = validateAssignmentDates(windowStart, windowEnd);
    if (!dateValidation.valid) {
      fail('ASSIGNMENT_WINDOW_INVALID', dateValidation.error ?? 'The assignment window is invalid.');
      return;
    }

    // Determine which students to assign
    let studentsToAssign: string[] = [];

    if (targetingMode === 'individual') {
      if (!assignableStudents.some((student) => student.id === selectedStudent)) {
        fail('STUDENT_REQUIRED', 'Select a student before creating the assignment.');
        return;
      }
      studentsToAssign = [selectedStudent];
    } else {
      // Bulk mode
      if (selectedBulkStudents.length === 0) {
        fail('STUDENTS_REQUIRED', 'Select at least one student before creating assignments.');
        return;
      }
      const visibleStudentIds = new Set(filteredBulkStudents.map(student => student.id));
      if (selectedBulkStudents.some(id => !visibleStudentIds.has(id))) {
        fail('STUDENTS_SCOPE_CHANGED', 'The student list changed. Select students from the current filters before creating assignments.');
        return;
      }
      studentsToAssign = selectedBulkStudents;
    }

    // School admins: own-school learners only. Every admin: only cases visible to the learner's school.
    for (const studentId of studentsToAssign) {
      const studentSchoolId = students.find((s) => s.id === studentId)?.school_id ?? null;
      for (const room of selectedRoomsData) {
        const refusal = checkClassAssignment({ superAdmin: isSuperAdmin(profile), adminSchoolId: profile?.school_id, studentSchoolId, room });
        if (refusal) {
          fail(refusal, refusal === 'ASSIGNMENT_CROSS_SCHOOL'
            ? 'You can only assign cases to students at your own school. Nothing was created.'
            : refusal === 'ROOM_NOT_VISIBLE_TO_SCHOOL'
              ? `Room ${room.room_number} is not available to the learner's school. Nothing was created.`
              : refusal === 'LEARNER_SCHOOL_REQUIRED'
                ? 'The learner has no school, so the case cannot be assigned. Nothing was created.'
                : 'Your account has no school, so assignments cannot be created. Nothing was created.');
          return;
        }
      }
    }

    try {
      // Convert window dates from selected timezone to UTC
      // TODO: Consider date-fns-tz for more robust timezone handling.
      const windowStartUTCDate = convertToUTC(windowStart, selectedTimezone);
      const windowEndUTCDate = convertToUTC(windowEnd, selectedTimezone);

      if (!windowStartUTCDate || !windowEndUTCDate) {
        fail('ASSIGNMENT_WINDOW_INVALID', 'Please provide valid window start and end times.');
        return;
      }

      const windowStartMs = windowStartUTCDate.getTime();
      const windowEndMs = windowEndUTCDate.getTime();
      const windowDuration = windowEndMs - windowStartMs;
      const windowDurationMinutes = windowDuration / (60 * 1000);

      // Check if window duration is sufficient for selected rooms with slot padding
      const totalSlotsNeeded = minimumWindowMinutes;
      if (windowDurationMinutes < totalSlotsNeeded) {
        fail('ASSIGNMENT_WINDOW_TOO_SHORT', `Choose at least ${totalSlotsNeeded} minutes for ${selectedRooms.length} rooms. The current window is ${windowDurationMinutes.toFixed(0)} minutes.`);
        return;
      }

      const windowStartUTC = windowStartUTCDate.toISOString();
      const windowEndUTC = windowEndUTCDate.toISOString();

      // Create N x M assignments (each student gets each room)
      // Resolve each room's MAR source ONCE, read-only, before any write. Every lookup for every room completes
      // before the first write; any lookup failure (incl. PGRST202) stops the whole run with nothing written.
      setCreateStatus({ kind: 'info', code: 'MAR_HISTORY_CHECKING', message: `Checking MAR history for ${selectedRoomsData.length} case${selectedRoomsData.length === 1 ? '' : 's'}…` });
      const marPlans = new Map<number, RoomMarPlan>();
      for (const room of selectedRoomsData) {
        if (!canContinueCreate(scope)) return;
        marPlans.set(room.id, await resolveRoomMarPlan(assignmentRpc, room));
      }
      if (!canContinueCreate(scope)) return;

      const assignments: PendingAssignmentCreate['assignments'] = [];
      const requestId = crypto.randomUUID();
      activeRequestId = requestId;

      for (const studentId of studentsToAssign) {
        const studentProfile = students.find((s) => s.id === studentId);
        const assignmentSchoolId = studentProfile?.school_id ?? scopedSchoolId;

        if (!assignmentSchoolId) {
          throw new Error(`Unable to determine school for student ${studentProfile?.full_name}`);
        }

        const minTotalGapMs = (selectedRooms.length - 1) * SLOT_PADDING_MINUTES * 60 * 1000;
        const earliestFirstCaseMs = windowStartMs;
        const latestFirstCaseMs = Math.min(
          windowStartMs + (FIRST_CASE_WINDOW_MINUTES * 60 * 1000),
          windowEndMs - minTotalGapMs
        );

        if (latestFirstCaseMs < earliestFirstCaseMs) {
          throw new Error('Window is too short to schedule all cases with required spacing.');
        }

        const firstCaseOffset = Math.floor(Math.random() * (latestFirstCaseMs - earliestFirstCaseMs + 1));
        const firstCaseMs = earliestFirstCaseMs + firstCaseOffset;
        const availableSpanMs = windowEndMs - firstCaseMs;
        const extraSpacingMs = Math.max(0, availableSpanMs - minTotalGapMs);
        const extraSpacingUsedMs = Math.floor(Math.random() * (extraSpacingMs + 1));
        const gapMs = buildRandomGaps(
          selectedRooms.length - 1,
          SLOT_PADDING_MINUTES * 60 * 1000,
          extraSpacingUsedMs,
        );
        const scheduledRooms = stageOrder(selectedRooms);

        let currentCaseMs = firstCaseMs;
        for (const [roomIndex, roomId] of scheduledRooms.entries()) {
          if (roomIndex > 0) {
            currentCaseMs += gapMs[roomIndex - 1];
          }
          const studentEffectiveDate = new Date(currentCaseMs);

          const numericRoomId = parseInt(roomId, 10);
          const marPlan = marPlans.get(numericRoomId);
          if (!marPlan) {
            throw Object.assign(new Error(`MAR_HISTORY_LOOKUP_FAILED: room ${roomId} has no checked MAR history. Nothing was created; your draft is retained.`), { code: 'MAR_HISTORY_LOOKUP_FAILED' });
          }
          assignments.push({
            id: crypto.randomUUID(),
            student_id: studentId,
            room_id: numericRoomId,
            assigned_by: user.id,
            status: 'assigned' as const,
            effective_date: studentEffectiveDate.toISOString(),
            window_start: windowStartUTC,
            window_end: windowEndUTC,
            school_id: assignmentSchoolId,
            mar_source: marPlan.source,
            case_key_version: marPlan.caseVersion,
            mar_request_id: marPlan.source === 'automatic' ? crypto.randomUUID() : null,
          });
        }
      }

      const request: PendingAssignmentCreate = { requestId, planVersion: PENDING_ASSIGNMENT_PLAN_VERSION, assignments };
      persistPendingAssignmentCreate(request);
      setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_PENDING', message: `Creating ${request.assignments.length} assignment${request.assignments.length === 1 ? '' : 's'}…`, requestId });
      await confirmAssignmentCreate(request, scope);
      await finishConfirmedAssignmentCreate(request, scope);
    } catch (error) {
      console.error('Error assigning case:', error);
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : 'ASSIGNMENT_CREATE_FAILED';
      fail(code, error instanceof Error ? error.message : 'Could not confirm the assignments. Retry the original request to check which cases were saved.');
    }
  };

  // These controls are for unstarted classroom schedules only. Never rely on a future
  // timestamp alone. The server must still authorize the change and return the matching row.
  const canReschedule = (a: Assignment) => canLoad && !schoolLoading && !loadError &&
    Boolean(a.school_id && a.effective_date && Date.parse(a.effective_date) > Date.now()) &&
    (!scopedSchoolId || a.school_id === scopedSchoolId) && a.is_sandbox === false &&
    a.status === 'assigned' && a.completed_at == null && a.case_started_at == null &&
    a.student_progress_note == null && a.feedback == null && a.feedback_generated_at == null &&
    a.grade == null && a.nurse_feedback == null && a.communication_score == null && a.mdm_score == null;

  const changeSchedule = async (a: Assignment, dates?: { window_start: string; window_end: string; effective_date: string }) => {
    if (mutationToken.current) return;
    if (!canReschedule(a) || !a.effective_date || !assignments.includes(a)) {
      setScheduleError('This assignment changed. Reload before editing.');
      return;
    }
    const token = schoolRequest.capture();
    const current = () => schoolRequest.isCurrent(token) && mutationToken.current === token;
    mutationToken.current = token;
    setSavingSchedule(true);
    setScheduleError('');
    try {
      const table = supabase.from('student_room_assignments');
      const action = dates ? table.update({ ...dates, updated_at: new Date().toISOString() }) : table.delete();
      let match = action.eq('id', a.id).eq('school_id', a.school_id).eq('student_id', a.student_id)
        .eq('room_id', a.room_id).eq('is_sandbox', false).eq('status', 'assigned')
        .eq('effective_date', a.effective_date).gt('effective_date', new Date().toISOString())
        .is('case_started_at', null).is('completed_at', null).is('grade', null)
        .is('student_progress_note', null).is('feedback', null).is('feedback_generated_at', null)
        .is('nurse_feedback', null).is('communication_score', null).is('mdm_score', null);
      for (const key of ['window_start', 'window_end', 'updated_at'] as const) {
        const value = a[key];
        match = value == null ? match.is(key, null) : match.eq(key, value);
      }
      const result = await withTimeout(
        match.select('id, school_id, student_id, room_id, effective_date, window_start, window_end').maybeSingle(),
        'Schedule change', 20000);
      if (!current()) return;
      const row = result.data;
      if (result.error || !row || row.id !== a.id || row.school_id !== a.school_id ||
        row.student_id !== a.student_id || row.room_id !== a.room_id ||
        (dates && (['window_start','window_end','effective_date'] as const).some(key =>
          Date.parse(row[key] ?? '') !== Date.parse(dates[key])))) {
        setScheduleError('Change not confirmed. Reload the assignment list before trying again.');
        return;
      }
      setEditingAssignment(null);
      setReloadToken(t => t + 1);
    } catch {
      if (current()) setScheduleError('Change not confirmed. Reload the assignment list to check the saved schedule.');
    } finally {
      if (current()) {
        mutationToken.current = null;
        setSavingSchedule(false);
      }
    }
  };

  const handleDelete = (a: Assignment) => {
    if (!canReschedule(a) || mutationToken.current) return;
    if (window.confirm(`Remove the scheduled assignment for ${a.student.full_name}, Room ${a.room.room_number}?`)) {
      void changeSchedule(a);
    }
  };

  const handleEdit = async () => {
    if (!editingAssignment || editingAssignment.schoolKey !== schoolScopeKey || mutationToken.current) return;
    const { original: a, window_start, window_end, release } = editingAssignment;
    // Retain seconds and milliseconds on untouched fields, even when editing only one bound.
    const resolveDate = (text: string, stored: string | null) =>
      stored && text === formatForDateTimeLocal(new Date(stored), selectedTimezone)
        ? stored : convertToUTC(text, selectedTimezone)?.toISOString();
    const start = resolveDate(window_start, a.window_start);
    const end = resolveDate(window_end, a.window_end);
    const at = resolveDate(release, a.effective_date);
    if (start === a.window_start && end === a.window_end && at === a.effective_date) {
      setScheduleError('');
      setEditingAssignment(null);
      return;
    }
    if (!start || !end || !at || Date.parse(end) - Date.parse(start) < 20 * 60000 ||
        Date.parse(at) < Date.parse(start) || Date.parse(at) > Date.parse(end) ||
        Date.parse(at) <= Date.now() || (start !== a.window_start && Date.parse(start) < Date.now())) {
      setScheduleError('Choose a future release within a window of at least 20 minutes.');
      return;
    }
    await changeSchedule(a, {window_start: start, window_end: end, effective_date: at});
  };

  const handleViewChat = async (assignment: Assignment) => {
    if (!canLoad || (scopedSchoolId && assignment.school_id !== scopedSchoolId)) return;
    const request = schoolRequest.capture();
    const seq = ++chatRequestId.current;
    const current = () => seq === chatRequestId.current && schoolRequest.isCurrent(request);
    evidenceRequestId.current += 1;
    setShowEvidenceModal(false);
    setSelectedAssignment(assignment);
    setSelectedChatMessages([]);
    setChatLoading(true);
    setChatError(null);
    setShowChatModal(true);
    try {
      const messages = await readCatalogPages<ChatMessage>(async (start, end) => {
        if (!current()) throw new Error('Review closed.');
        const result = await withTimeout(
          supabase.from('chat_messages').select('*', { count: 'exact' })
            .eq('assignment_id', assignment.id)
            .order('created_at', { ascending: true }).order('id', { ascending: true })
            .range(start, end), 'chat transcript'
        );
        if (result.data?.some(row => row.assignment_id !== assignment.id)) {
          throw new Error('Unable to verify the selected transcript.');
        }
        return result;
      }, 'The transcript changed while loading. Reopen it to retry.');
      if (current()) setSelectedChatMessages(messages);
    } catch (error) {
      if (current()) setChatError(error instanceof Error ? error.message : 'Unable to read persisted chat events for this attempt.');
    } finally {
      if (current()) setChatLoading(false);
    }
  };

  const handleRerunAssessment = async (assignmentId: string) => {
    if (!window.confirm('Rerun this assessment? Existing feedback and scores may change. Identical work can reuse the saved assessment.')) {
      return;
    }

    setRerunningAssessments(prev => new Set(prev).add(assignmentId));

    try {
      const { data, error } = await supabase.functions.invoke('rerun-assessments', {
        body: { assignment_ids: [assignmentId] },
      });
      if (error) throw error;

      if (!data?.success) {
        const reason = data?.refusal_codes?.[assignmentId];
        // Only show known, user-facing explanations. Keep internal service errors out of alerts.
        if (reason === 'missing_nurse_page') {
          alert('No first nurse page was recorded. Existing feedback and grades are unchanged.');
        } else if (reason === 'saved_scores_no_activity') {
          alert('No learner activity was recorded. The saved scores were kept.');
        } else {
          alert('The assessment could not be confirmed. Check the saved feedback before trying again.');
        }
      } else if (data.assignments_kept === 1) {
        alert('Existing feedback was kept. No new review was created.');
      } else if (data.assignments_reused === 1) {
        alert('Saved scores were reused. No new assessment was generated.');
      } else if (data.assignments_unscored === 1) {
        alert('Review saved without a score. Open the feedback for details.');
      } else if (data.assignments_queued === 0) {
        alert('No completed assignment was available to review.');
      } else if (data.assignments_queued === 1) {
        alert('Assessment updated.');
      } else {
        alert('The service did not confirm a new review. Check the saved feedback.');
      }
      await fetchAssignments();
    } catch {
      alert('Could not confirm the assessment. Refresh to check for saved feedback.');
    } finally {
      setRerunningAssessments(prev => {
        const newSet = new Set(prev);
        newSet.delete(assignmentId);
        return newSet;
      });
    }
  };

  const roomsById = new Map(rooms.map((room) => [room.id, room]));
  const getFeedbackSheetModel = (assignment: Assignment) => mapFeedbackSheet({
    ...assignment,
    student: assignment.student,
    room: assignment.room,
    clinicalTags: assignment.status === 'completed' ? roomClinicalTags(directReview ? assignment.room : roomsById.get(assignment.room_id) ?? {}) : [],
  } as unknown as FeedbackSheetAssignment);

  const handleDownloadFeedback = (assignment: Assignment) => {
    const model = getFeedbackSheetModel(assignment);
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>Feedback sheet</title><style>${feedbackSheetStyles}</style></head><body>${renderFeedbackSheetHtml(model)}</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `feedback-sheet-${assignment.id}.html`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const filteredStudents = assignableStudents.filter((student) => {
    const term = studentSearch.toLowerCase();
    return (
      student.full_name.toLowerCase().includes(term) ||
      (student.email?.toLowerCase().includes(term) ?? false)
    );
  });

  const canonicalSpecialtyNames = new Map<string, string>();
  const specialtyNamesById = new Map<string, string>();
  for (const { id, name } of specialties) {
    const key = specialtyKey(name);
    if (!key) continue;
    const canonical = canonicalSpecialtyNames.get(key) ?? name.trim();
    canonicalSpecialtyNames.set(key, canonical);
    specialtyNamesById.set(id, canonical);
  }
  const roomSpecialtyNames = (room: SpecialtyRef) => Array.from(new Set(
    specialtyIds(room)
      .map(id => specialtyNamesById.get(id))
      .filter((name): name is string => Boolean(name)),
  ));
  const specialtyLabel = (room: Room) => {
    const names = roomSpecialtyNames(room);
    if (specialtyIds(room).some(id => !specialtyNamesById.has(id))) names.push('Specialty unavailable');
    return names.join(', ') || 'Specialty not set';
  };
  const roomSpecialties = Array.from(new Set(assignableRooms.flatMap(roomSpecialtyNames)))
    .sort((first, second) => first.localeCompare(second));
  const availableClinicalTags = clinicalTagOptions(assignableRooms);
  const allClinicalTags = clinicalTagOptions(rooms);
  const activeClinicalTag = allClinicalTags.some((label) => clinicalTagKey(label) === filters.clinicalTag) ? filters.clinicalTag : '';
  const filteredAssignableRooms = assignableRooms.filter((room) =>
    (!roomSpecialty || roomSpecialtyNames(room).includes(roomSpecialty)) && hasClinicalTag(room, roomClinicalTag),
  );
  const configuredRooms = filteredAssignableRooms.filter(validateRoomOrdersConfig);
  const missingOrders = filteredAssignableRooms.length - configuredRooms.length;
  const addableRoomIds = configuredRooms
    .map(room => String(room.id))
    .filter(id => !selectedRooms.includes(id));
  const normalizedBulkSpecialty = specialtyKey(bulkTargetSpecialty);
  const studentSpecialtyOptions = new Map(canonicalSpecialtyNames);
  for (const { specialization_interest } of assignableStudents) {
    const key = specialtyKey(specialization_interest);
    if (key && specialization_interest && !studentSpecialtyOptions.has(key)) {
      studentSpecialtyOptions.set(key, specialization_interest.trim());
    }
  }
  const studentSpecialties = [...studentSpecialtyOptions.values()].sort((first, second) => first.localeCompare(second));
  const filteredBulkStudents = assignableStudents.filter(student =>
    (!bulkTargetSchoolId || student.school_id === bulkTargetSchoolId) &&
    (!normalizedBulkSpecialty || specialtyKey(student.specialization_interest) === normalizedBulkSpecialty),
  );
  const selectedBulkStudentIds = new Set(selectedBulkStudents);
  const recipientCount = targetingMode === 'individual'
    ? Number(Boolean(selectedStudent) && assignableStudents.some(student => student.id === selectedStudent))
    : selectedBulkStudents.length;
  const assignmentCount = recipientCount * selectedRooms.length;
  const missingInput = (() => {
    // Retries use the original saved request, independent of the current form.
    if (!showAssignModal || pendingAssignmentCreate || createInFlight) return '';
    if (!recipientCount) return targetingMode === 'individual'
      ? 'Select a student.' : 'Select at least one student.';
    if (!selectedRooms.length) return 'Select at least one case.';
    if (!windowStart || !windowEnd) return 'Enter the window start and end times.';
    return '';
  })();
  const assignmentLabel = assignmentCount === 0 ? 'Create assignments'
    : `Create ${assignmentCount} assignment${assignmentCount === 1 ? '' : 's'}` +
      (targetingMode === 'bulk' ? ` for ${recipientCount} student${recipientCount === 1 ? '' : 's'}` : '');


  const filteredAssignments = assignments.filter((assignment) => {
    if (filters.status && assignment.status !== filters.status) return false;
    if (!hasClinicalTag(roomsById.get(assignment.room_id) ?? {}, activeClinicalTag)) return false;
    if (filters.studentId && assignment.student_id !== filters.studentId) return false;
    if (filters.roomIds.length > 0 && !filters.roomIds.includes(assignment.room_id.toString())) return false;
    if (filters.specialtyName && !roomSpecialtyNames(assignment.room).includes(filters.specialtyName)) return false;
    if (filters.search) {
      const searchTerm = filters.search.toLowerCase();
      return (
        assignment.student.full_name.toLowerCase().includes(searchTerm) ||
        (assignment.student.email?.toLowerCase().includes(searchTerm) ?? false) ||
        assignment.room.room_number.toLowerCase().includes(searchTerm)
      );
    }
    return true;
  });

  const rowsPerPage = 50;
  const page = Math.min(listPage, Math.max(0, Math.ceil(filteredAssignments.length / rowsPerPage) - 1));
  const offset = page * rowsPerPage;
  const displayed = filteredAssignments.slice(offset, offset + rowsPerPage);

  // Presence is per assignment, while the server limits rows per message.
  // Only check visible rows. If a long thread fills the response, remove all
  // proven IDs and retry just the outstanding ones until the result is complete.
  const visibleIds = JSON.stringify(displayed.map(row => row.id));
  const feedbackRequestId = useRef(0);
  const [feedbackRead, setFeedbackRead] = useState<{ id: string; failed: boolean } | null>(null);
  useLayoutEffect(() => {
    setFeedbackRead(null);
    return () => { feedbackRequestId.current += 1; };
  }, [assignments, visibleIds, linkRequest, showChatModal, showEvidenceModal, showAssignModal]);

  // Only the selected row needs the full saved review. Never use the list projection
  // as a fallback for a failed read or let a late response open another learner's sheet.
  const readFeedback = async (listed: Assignment, action: 'review' | 'download') => {
    if (!canLoad || schoolLoading || loadError || !displayed.includes(listed) ||
        listed.status !== 'completed' || listed.is_sandbox !== false ||
        (scopedSchoolId && listed.school_id !== scopedSchoolId)) return;
    const scope = linkRequest.capture();
    const sequence = ++feedbackRequestId.current;
    const current = () => linkRequest.isCurrent(scope) && sequence === feedbackRequestId.current;
    setFeedbackRead({ id: listed.id, failed: false });
    try {
      const result = await withTimeout(
        buildAssignmentByIdQuery(supabase as never, listed.id, scopedSchoolId ?? listed.school_id),
        'Saved feedback',
      );
      if (!current()) return;
      const detail = result.data as Assignment | null;
      if (result.error || !detail || detail.id !== listed.id || detail.school_id !== listed.school_id ||
          detail.status !== 'completed' || detail.is_sandbox !== false ||
          !detail.student_id || detail.student_id !== listed.student_id || detail.student?.id !== listed.student_id ||
          detail.room_id == null || detail.room_id !== listed.room_id || detail.room?.id !== listed.room_id) {
        throw new Error('The selected assignment changed.');
      }
      if (action === 'download') handleDownloadFeedback(detail);
      else setReviewAssignment(detail);
      setFeedbackRead(null);
    } catch {
      if (current()) setFeedbackRead({ id: listed.id, failed: true });
    }
  };

  const chatKey = JSON.stringify([schoolScopeKey, visibleIds, chatRetry]);
  const chatEvidence = chatResult?.key === chatKey && chatResult.source === assignments
    ? chatResult : { status: 'loading' as const, ids: new Set<string>() };
  const retryChatEvidence = () => setChatRetry(n => n + 1);
  useEffect(() => {
    if (!canLoad || schoolLoading || loadError || visibleIds === '[]') return;
    let cancelled = false;
    const lookup = async () => {
      const remaining = new Set<string>(JSON.parse(visibleIds));
      const ids = new Set<string>();
      while (!cancelled && remaining.size) {
        const { data, error, count } = await withTimeout(
          supabase.from('chat_messages').select('assignment_id', { count: 'exact' })
            .in('assignment_id', Array.from(remaining)).range(0, 199),
          'chat evidence lookup'
        );
        if (cancelled) return;
        if (error || !data || count === null || !Number.isSafeInteger(count) ||
            count < data.length || (count > 0 && data.length === 0)) {
          throw new Error('Chat evidence lookup incomplete.');
        }
        const found = new Set(data.map(message => message.assignment_id));
        for (const id of found) {
          if (!id || !remaining.delete(id)) throw new Error('Unexpected assignment in chat lookup.');
          ids.add(id);
        }
        if (count === data.length) break;
      }
      if (!cancelled) setChatResult({ key: chatKey, source: assignments, status: 'loaded', ids });
    };
    void lookup().catch(() => {
      if (!cancelled) setChatResult({ key: chatKey, source: assignments, status: 'unavailable', ids: new Set() });
    });
    return () => { cancelled = true; };
  }, [canLoad, schoolLoading, loadError, assignments, chatKey, visibleIds]);

  const getRoomsForSpecialty = () => filters.specialtyName
    ? rooms.filter(room => roomSpecialtyNames(room).includes(filters.specialtyName))
    : rooms;

  const getStatusBadge = (status: string | null) => {
    if (!status) return <span>Status unavailable</span>;
    const badges = {
      assigned: 'bg-yellow-100 text-yellow-800',
      in_progress: 'bg-blue-100 text-blue-800',
      bedside: 'bg-green-100 text-green-800',
      completed: 'bg-green-100 text-green-800'
    };

    const label = status.replace('_', ' ').charAt(0).toUpperCase() + status.slice(1);

    return (
      <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${badges[status as keyof typeof badges]}`}>
        {label}
      </span>
    );
  };

  // Convert datetime-local input string to UTC Date using selected timezone
  function convertToUTC(localDateTime: string, timezone: string): Date | null {
    if (!localDateTime) return null;
    const [year, month, day, hour, minute] = localDateTime.split(/[-T:]/).map(Number);
    if ([year, month, day, hour, minute].some(Number.isNaN)) return null;

    const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute, 0));
    const offsetMs = getTimeZoneOffsetMs(utcGuess, timezone);
    let candidate = new Date(utcGuess.getTime() - offsetMs);
    // Offset changes on a daylight saving boundary can differ between the UTC guess
    // and the actual local time. Never silently move a non-existent wall time.
    for (let i = 0; i < 2; i += 1) {
      if (formatForDateTimeLocal(candidate, timezone) === localDateTime.slice(0, 16)) return candidate;
      candidate = new Date(utcGuess.getTime() - getTimeZoneOffsetMs(candidate, timezone));
    }
    return null;
  }

  // Convert UTC Date back to datetime-local string for selected timezone
  function formatForDateTimeLocal(utcDate: Date, timezone: string): string {
    const localString = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).format(utcDate);
    const [datePart, timePart] = localString.split(', ');
    const [month, day, year] = datePart.trim().split('/');
    const [hour, minute] = timePart.trim().split(':');
    return `${year}-${month}-${day}T${hour}:${minute}`;
  }

  function getTimeZoneOffsetMs(date: Date, timezone: string): number {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    }).formatToParts(date);

    const lookup = parts.reduce<Record<string, string>>((acc, part) => {
      if (part.type !== 'literal') {
        acc[part.type] = part.value;
      }
      return acc;
    }, {});

    const zonedTime = Date.UTC(
      Number(lookup.year),
      Number(lookup.month) - 1,
      Number(lookup.day),
      Number(lookup.hour),
      Number(lookup.minute),
      Number(lookup.second)
    );

    return zonedTime - date.getTime();
  }

  const formatDate = (date: string | null) => {
    if (!date) return 'Not set';
    const dateObj = new Date(date);
    return `${dateObj.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short'
    })} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`;
  };

  const windowStartUTCPreview = windowStart
    ? convertToUTC(windowStart, selectedTimezone)?.toISOString() ?? ''
    : '';
  const windowEndUTCPreview = windowEnd
    ? convertToUTC(windowEnd, selectedTimezone)?.toISOString() ?? ''
    : '';
  const editWindowEndUTCPreview = editingAssignment?.window_end
    ? convertToUTC(editingAssignment.window_end, selectedTimezone)?.toISOString() ?? ''
    : '';

  // Only a successful lookup may say "no chat"; a failed or pending lookup says so instead.
  const chatEvidenceLabel = (assignmentId: string, as: 'div' | 'span') => {
    const Tag = as;
    const block = as === 'span' ? 'block ' : '';
    if (chatEvidence.status === 'unavailable') return <Tag className={`${block}text-xs text-gray-500`}>Chat evidence unavailable</Tag>;
    if (chatEvidence.status === 'loading') return <Tag className={`${block}text-xs text-gray-400`}>Checking chat evidence…</Tag>;
    if (!chatEvidence.ids.has(assignmentId)) return <Tag className={`${block}text-xs text-amber-700`}>No persisted chat evidence</Tag>;
    return null;
  };

  if (!hasAdmin) {
    return <AdminLayout><div className="flex h-full items-center justify-center py-24"><Loader2 className="w-8 h-8 animate-spin text-blue-600" /></div></AdminLayout>;
  }

  if (missingSchool) {
    return <AdminLayout><div role="alert" className="p-6">
      <h2 className="font-semibold">Case Assignments could not be loaded</h2>
      <p>A school assignment is required to manage cases.</p>
    </div></AdminLayout>;
  }

  const reviewPanels = (
    <>
      {showEvidenceModal && selectedAssignment && (
        <EvidenceAuditModal
          assignment={selectedAssignment}
          audit={evidenceAudit}
          loading={evidenceLoading}
          error={evidenceError}
          closeButtonRef={evidenceCloseButtonRef}
          analyticsReturnPath={analyticsReturnPath}
          onClose={() => {
            evidenceRequestId.current += 1;
            setShowEvidenceModal(false);
            setEvidenceAudit(null);
            setEvidenceError(null);
            clearAttemptLink();
          }}
        />
      )}

      {reviewAssignment && (
        <div className="fixed inset-0 z-20 overflow-y-auto" role="presentation">
          <div className="fixed inset-0 bg-gray-500 bg-opacity-75" onClick={() => { setReviewAssignment(null); clearAttemptLink(); }} aria-hidden="true" />
          <div className="flex min-h-screen items-end justify-center px-4 pt-4 pb-20 text-center sm:block sm:p-0">
            <div role="dialog" aria-modal="true" aria-labelledby="review-feedback-title" className="relative inline-block w-full max-w-5xl transform overflow-hidden rounded-lg bg-white px-4 pt-5 pb-4 text-left align-bottom shadow-xl sm:my-8 sm:p-6 sm:align-middle">
              <div className="max-h-[75vh] overflow-y-auto">
                <h2 id="review-feedback-title" className="sr-only">Review feedback</h2>
                <FeedbackSheet model={getFeedbackSheetModel(reviewAssignment)} />
              </div>
              <div className="mt-5 flex justify-end gap-2">
                {analyticsReturnPath && <Link to={analyticsReturnPath} state={{ reviewedAttempt: reviewAssignment.id }} className="rounded-md border border-blue-200 bg-white px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">Back to Analytics</Link>}
                <button type="button" onClick={() => { setReviewAssignment(null); clearAttemptLink(); }} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Close</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );

  if (directReview && analyticsReturnPath && canLoad) {
    const failed = attemptLinkStatus?.kind === 'error';
    return (
      <AdminLayout>
        {!showEvidenceModal && !reviewAssignment && (
          <section className="mx-auto max-w-3xl space-y-4 px-6 py-12">
            <Link to={analyticsReturnPath} className="text-sm font-medium text-blue-700 hover:underline">← Back to Analytics</Link>
            <div role={failed ? 'alert' : 'status'} className="flex items-center gap-3 rounded-xl border bg-white p-5 text-slate-800">
              {!failed && <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin text-blue-600" />}
              {attemptLinkStatus?.message ?? 'Opening the linked attempt…'}
            </div>
          </section>
        )}
        {reviewPanels}
      </AdminLayout>
    );
  }

  if (schoolLoading) {
    return (
      <AdminLayout>
        <div role="status" className="flex h-full items-center justify-center gap-3 py-24">
          <Loader2 aria-hidden="true" className="w-8 h-8 animate-spin text-blue-600" />
          Loading case assignments…
        </div>
      </AdminLayout>
    );
  }

  if (loadError) {
    return (
      <AdminLayout>
        <div className="mx-auto max-w-3xl px-6 py-12">
          <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-6 text-sm text-red-800">
            <h2 className="font-semibold">Case Assignments could not be loaded</h2>
            <p className="mt-2">{loadError}</p>
            <p className="mt-2 text-red-700">Check the selected school scope and try again. No assignment data was changed.</p>
            <button
              type="button"
              onClick={() => setReloadToken((token) => token + 1)}
              className="mt-4 inline-flex items-center rounded-md border border-red-300 bg-white px-3 py-1.5 text-sm font-medium text-red-800 hover:bg-red-100"
            >
              Try again
            </button>
          </div>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-7xl mx-auto py-6 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="px-4 sm:px-0 mb-8 space-y-4 sm:space-y-0 sm:flex sm:items-center sm:justify-between">
          <div>
            {analyticsReturnPath && <Link to={analyticsReturnPath} className="mb-2 inline-block text-sm font-medium text-blue-700 hover:underline">← Back to Analytics</Link>}
            <h1 className="text-2xl font-bold text-gray-900">Case Assignments</h1>
            <p className="mt-1 text-sm text-gray-600">Manage and track assignments for your selected school.</p>
          </div>
          <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-4">
            <SchoolScopeSelector className="sm:w-56" label="School scope" />
            <button
              onClick={() => {
                if (!pendingAssignmentCreate) setCreateStatus(null);
                setShowAssignModal(true);
              }}
              className="inline-flex items-center px-4 py-2 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-blue-600 hover:bg-blue-700"
            >
              <Plus className="w-4 h-4 mr-2" />
              Assign Cases
            </button>
          </div>
        </div>

        {attemptLinkStatus && (
          <div role={attemptLinkStatus.kind === 'error' ? 'alert' : 'status'} className={`mb-6 rounded-md border px-4 py-3 text-sm ${attemptLinkStatus.kind === 'error' ? 'border-red-200 bg-red-50 text-red-800' : 'border-blue-200 bg-blue-50 text-blue-800'}`}>
            {attemptLinkStatus.message}
          </div>
        )}

        {createStatus && !showAssignModal && (
          <div
            role={createStatus.kind === 'error' ? 'alert' : 'status'}
            className={`mb-6 rounded-md border px-3 py-2 text-sm ${
              createStatus.kind === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : createStatus.kind === 'success'
                  ? 'border-green-200 bg-green-50 text-green-800'
                  : 'border-blue-200 bg-blue-50 text-blue-800'
            }`}
          >
            <div className="font-medium">{createStatus.message}</div>
            <div className="mt-1 text-xs opacity-80">
              Code: {createStatus.code}{createStatus.requestId ? ` · Request ${createStatus.requestId}` : ''}
            </div>
          </div>
        )}

        {/* Filters */}
        <div className="bg-white shadow rounded-lg mb-6">
          <div className="p-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3 xl:grid-cols-6">
              <div>
                <label className="block text-sm font-medium text-gray-700">Status</label>
                <select
                  value={filters.status}
                  onChange={(e) => setFilters({ ...filters, status: e.target.value })}
                  className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">All Status</option>
                  <option value="assigned">Assigned</option>
                  <option value="in_progress">In Progress</option>
                  <option value="bedside">Bedside</option>
                  <option value="completed">Completed</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700">Student</label>
                <select
                  value={filters.studentId}
                  onChange={(e) => setFilters({ ...filters, studentId: e.target.value })}
                  className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">All Students</option>
                  {students.map((student) => (
                    <option key={student.id} value={student.id}>
                      {student.full_name}
                      {student.email ? ` (${student.email})` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="list-room" className="block text-sm font-medium text-gray-700">Room</label>
                <div className="mt-1">
                  <select
                    id="list-room"
                    value=""
                    onChange={(e) => {
                      const roomId = e.target.value;
                      if (roomId && !filters.roomIds.includes(roomId)) {
                        setFilters({ ...filters, roomIds: [...filters.roomIds, roomId] });
                      }
                    }}
                    className="block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                  >
                    <option value="">Add room filter...</option>
                    {getRoomsForSpecialty()
                      .filter(room => !filters.roomIds.includes(room.id.toString()))
                      .map(room => (
                        <option key={room.id} value={room.id}>
                          Room {room.room_number}
                        </option>
                      ))}
                  </select>
                  {filters.roomIds.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {filters.roomIds.map(roomId => {
                        const room = rooms.find(r => r.id.toString() === roomId);
                        return room ? (
                          <span
                            key={roomId}
                            className="inline-flex items-center px-3 py-1 rounded-full text-sm font-medium bg-blue-100 text-blue-800"
                          >
                            Room {room.room_number}
                            <button
                              type="button"
                              onClick={() => setFilters({
                                ...filters,
                                roomIds: filters.roomIds.filter(id => id !== roomId)
                              })}
                              className="ml-2 inline-flex items-center"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        ) : null;
                      })}
                    </div>
                  )}
                </div>
              </div>
              <div>
                <label htmlFor="list-specialty" className="block text-sm font-medium text-gray-700">Specialty</label>
                <select
                  id="list-specialty"
                  value={filters.specialtyName}
                  onChange={(e) => setFilters({ ...filters, specialtyName: e.target.value, roomIds: [] })}
                  className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">All Specialties</option>
                  {[...canonicalSpecialtyNames.values()].sort((a, b) => a.localeCompare(b)).map(name => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              {allClinicalTags.length > 0 && (
                <ClinicalTopicFilter
                  options={allClinicalTags}
                  value={activeClinicalTag}
                  onChange={(clinicalTag) => setFilters((current) => ({ ...current, clinicalTag }))}
                />
              )}
              <div>
                <label className="block text-sm font-medium text-gray-700">Search</label>
                <div className="mt-1 relative rounded-md shadow-sm">
                  <input
                    type="text"
                    value={filters.search}
                    onChange={(e) => setFilters({ ...filters, search: e.target.value })}
                    className="block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    placeholder="Search by name, email, or room..."
                  />
                  <div className="absolute inset-y-0 right-0 pr-3 flex items-center pointer-events-none">
                    <Search className="h-4 w-4 text-gray-400" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {chatEvidence.status === 'unavailable' && assignments.length > 0 && (
          <div role="status" className="mb-4 flex flex-col gap-2 rounded-md border border-gray-300 bg-gray-50 p-3 text-sm text-gray-700 sm:flex-row sm:items-center sm:justify-between">
            <span>Chat evidence is unavailable right now. Assignments are still listed; chat status is unknown, not missing.</span>
            <button
              type="button"
              onClick={retryChatEvidence}
              className="inline-flex items-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-100"
            >
              Retry chat evidence
            </button>
          </div>
        )}

        <nav aria-label="Assignment pages" className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <span aria-live="polite" className="mr-auto text-gray-700">
            {filteredAssignments.length ? `${offset + 1}–${offset + displayed.length} of ${filteredAssignments.length} assignments` : 'No matching assignments'}
          </span>
          {filteredAssignments.length > rowsPerPage && <>
            <button type="button" className="rounded-md border bg-white px-3 py-2 disabled:opacity-50"
              disabled={!page} onClick={() => setListPage(page - 1)}>Previous page</button>
            <button type="button" className="rounded-md border bg-white px-3 py-2 disabled:opacity-50"
              disabled={offset + displayed.length >= filteredAssignments.length} onClick={() => setListPage(page + 1)}>Next page</button>
          </>}
        </nav>
        {/* Assignments List */}
        <div className="bg-white shadow rounded-lg">
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Student
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Room
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Status
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Window
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Progress
                  </th>
                  <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white divide-y divide-gray-200">
                {displayed.map((assignment) => (
                  <tr key={assignment.id}>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-gray-900">
                        {assignment.student.full_name}
                      </div>
                      <div className="text-sm text-gray-500">
                        {studentDetails(assignment.student)}
                      </div>
                      {assignment.student.email && (
                        <div className="text-sm text-gray-500">{assignment.student.email}</div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm text-gray-900">
                        Room {assignment.room.room_number}
                      </div>
                      <div className="text-sm text-gray-500">
                        {assignment.room.difficulty_level || 'No difficulty set'}
                      </div>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {getStatusBadge(assignment.status)}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500">
                      <div>{formatDate(assignment.window_start)}</div>
                      <div className="text-xs">to {formatDate(assignment.window_end)}</div>
                      {assignment.effective_date && assignment.status === 'assigned' && (
                        <div className="mt-1 text-xs font-medium">Release {formatDate(assignment.effective_date)}</div>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <AssignmentFeedback assignment={assignment} />
                      {feedbackRead?.id === assignment.id && (
                        feedbackRead.failed
                          ? <p role="alert" className="max-w-xs whitespace-normal text-sm text-red-700">Could not verify saved feedback. Try again.</p>
                          : <p role="status" className="text-sm text-gray-600">Loading saved feedback…</p>
                      )}
                      {chatEvidenceLabel(assignment.id, 'div')}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="ml-4 flex space-x-2">
                        {canReschedule(assignment) && (
                          <>
                            <button
                              disabled={savingSchedule}
                              onClick={() => {
                                // Format dates for the datetime-local input
                                const windowStart = assignment.window_start
                                  ? formatForDateTimeLocal(new Date(assignment.window_start), selectedTimezone)
                                  : '';
                                const windowEnd = assignment.window_end
                                  ? formatForDateTimeLocal(new Date(assignment.window_end), selectedTimezone)
                                  : '';

                                setScheduleError('');
                                setEditingAssignment({
                                  schoolKey: schoolScopeKey,
                                  original: assignment,
                                  release: formatForDateTimeLocal(new Date(assignment.effective_date!), selectedTimezone),
                                  id: assignment.id,
                                  window_start: windowStart,
                                  window_end: windowEnd
                                });
                              }}
                              className="inline-flex items-center px-3 py-2 border border-blue-300 shadow-sm text-sm leading-4 font-medium rounded-md text-blue-700 bg-white hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                            >
                              Edit
                            </button>
                            <button
                              disabled={savingSchedule}
                              onClick={() => handleDelete(assignment)}
                              className="inline-flex items-center px-3 py-2 border border-red-300 shadow-sm text-sm leading-4 font-medium rounded-md text-red-700 bg-white hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500"
                            >
                              Delete
                            </button>
                          </>
                        )}
                        {['completed', 'bedside'].includes(assignment.status ?? '') && (
                          <>
                            <button
                              onClick={() => handleViewChat(assignment)}
                              className="inline-flex items-center px-3 py-2 border border-green-300 shadow-sm text-sm leading-4 font-medium rounded-md text-green-700 bg-white hover:bg-green-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-green-500"
                            >
                              <MessageSquare className="w-4 h-4 mr-1" />
                              View Chat
                            </button>
                            <button
                              onClick={() => void handleViewEvidence(assignment)}
                              className="inline-flex items-center px-3 py-2 border border-slate-300 shadow-sm text-sm leading-4 font-medium rounded-md text-slate-700 bg-white hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-500"
                            >
                              View timeline / Export
                            </button>
                            {assignment.status === 'completed' && (
                              <button
                                onClick={() => handleRerunAssessment(assignment.id)}
                                disabled={rerunningAssessments.has(assignment.id)}
                                className="inline-flex items-center px-3 py-2 border border-orange-300 shadow-sm text-sm leading-4 font-medium rounded-md text-orange-700 bg-white hover:bg-orange-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-orange-500 disabled:opacity-50 disabled:cursor-not-allowed"
                              >
                                {rerunningAssessments.has(assignment.id) ? (
                                  <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                                ) : (
                                  <RefreshCw className="w-4 h-4 mr-1" />
                                )}
                                {rerunningAssessments.has(assignment.id) ? 'Rerunning...' : 'Rerun Assessment'}
                              </button>
                            )}
                            {assignment.status === 'completed' && (
                              <>
                                <button
                                  type="button"
                                  disabled={feedbackRead?.id === assignment.id && !feedbackRead.failed}
                                  onClick={() => void readFeedback(assignment, 'download')}
                                  className="inline-flex items-center px-3 py-2 border border-blue-300 shadow-sm text-sm leading-4 font-medium rounded-md text-blue-700 bg-white hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                                >
                                  <Download className="w-4 h-4 mr-1" />
                                  Download feedback sheet
                                </button>
                                <button
                                  type="button"
                                  disabled={feedbackRead?.id === assignment.id && !feedbackRead.failed}
                                  onClick={() => void readFeedback(assignment, 'review')}
                                  className="inline-flex items-center px-3 py-2 border border-slate-300 shadow-sm text-sm leading-4 font-medium rounded-md text-slate-700 bg-white hover:bg-slate-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-slate-500"
                                >
                                  <Eye className="w-4 h-4 mr-1" />
                                  Review feedback
                                </button>
                              </>
                            )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Assignment Modal */}
      {showAssignModal && (
        <div className="fixed z-10 inset-0 overflow-y-auto">
          <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"></div>
            <div role="dialog" aria-modal="true" aria-labelledby="assign-cases-heading" className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-4xl sm:w-full sm:p-6">
              <div>
                <h3 id="assign-cases-heading" className="text-lg font-medium text-gray-900 mb-4">Assign Cases</h3>
                {createStatus && (
                  <div
                    role={createStatus.kind === 'error' ? 'alert' : 'status'}
                    className={`mb-4 rounded-md border px-3 py-2 text-sm ${
                      createStatus.kind === 'error'
                        ? 'border-red-200 bg-red-50 text-red-800'
                        : createStatus.kind === 'success'
                          ? 'border-green-200 bg-green-50 text-green-800'
                          : 'border-blue-200 bg-blue-50 text-blue-800'
                    }`}
                  >
                    <div className="font-medium">{createStatus.message}</div>
                    <div className="mt-1 text-xs opacity-80">Code: {createStatus.code}{createStatus.requestId ? ` · Request ${createStatus.requestId}` : ''}</div>
                    {createStatus.kind === 'error' && pendingAssignmentCreate && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                        <span>The original request is retained. Retry checks what was delivered before inserting anything.</span>
                        <button
                          type="button"
                          className="font-medium underline"
                          onClick={() => {
                            clearPendingAssignmentCreate();
                            setCreateStatus(null);
                            resetAssignmentDraft();
                          }}
                        >
                          Discard and start a new assignment
                        </button>
                      </div>
                    )}
                  </div>
                )}
                <div className="space-y-4">
                  {/* Targeting Mode Selection */}
                  <div>
                    <label className="block text-sm font-medium text-gray-700">Targeting Mode</label>
                    <div className="mt-2 flex gap-4">
                      <label className="inline-flex items-center">
                        <input
                          type="radio"
                          value="individual"
                          checked={targetingMode === 'individual'}
                          onChange={(e) => {
                            setTargetingMode(e.target.value as 'individual' | 'bulk');
                            setSelectedBulkStudents([]);
                          }}
                          className="form-radio h-4 w-4 text-blue-600 focus:ring-blue-500"
                        />
                        <span className="ml-2 text-sm text-gray-700">Individual Student</span>
                      </label>
                      <label className="inline-flex items-center">
                        <input
                          type="radio"
                          value="bulk"
                          checked={targetingMode === 'bulk'}
                          onChange={(e) => {
                            setTargetingMode(e.target.value as 'individual' | 'bulk');
                            setSelectedStudent('');
                          }}
                          className="form-radio h-4 w-4 text-blue-600 focus:ring-blue-500"
                        />
                        <span className="ml-2 text-sm text-gray-700">Bulk by School/Specialty</span>
                      </label>
                    </div>
                  </div>

                  {/* Room Selection */}
                  <div>
                    <h4 className="text-sm font-medium text-gray-700">Select Rooms ({selectedRooms.length} selected)</h4>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <div className="min-w-40 flex-1">
                        <label htmlFor="assign-room-specialty" className="block text-sm text-gray-700">Filter cases by specialty</label>
                        <select
                          id="assign-room-specialty"
                          value={roomSpecialty}
                          onChange={event => setRoomSpecialty(event.target.value)}
                          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        >
                          <option value="">All specialties</option>
                          {roomSpecialties.map(specialty => <option key={specialty} value={specialty}>{specialty}</option>)}
                        </select>
                      </div>
                      {availableClinicalTags.length > 0 && (
                        <ClinicalTopicFilter options={availableClinicalTags} value={roomClinicalTag} onChange={setRoomClinicalTag} />
                      )}
                      <button
                        type="button"
                        disabled={addableRoomIds.length === 0}
                        onClick={() => setSelectedRooms(current => Array.from(new Set([...current, ...addableRoomIds])))}
                        className="min-h-10 rounded-md border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50"
                      >
                        {roomSpecialty || roomClinicalTag ? 'Select all matching cases' : 'Select all cases'}
                      </button>
                      <button
                        type="button"
                        disabled={!selectedRooms.length}
                        onClick={() => setSelectedRooms([])}
                        className="min-h-10 rounded-md px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                      >
                        Clear cases
                      </button>
                    </div>
                    <div className="mt-2 grid gap-4 md:grid-cols-2">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Available Rooms</p>
                        {missingOrders > 0 && (
                          <p role="status" className="mt-1 text-xs text-amber-800">
                            {missingOrders === 1 ? '1 case needs orders' : `${missingOrders} cases need orders`} before assignment.
                            {' '}Bulk selection skips {missingOrders === 1 ? 'this case' : 'these cases'}.
                          </p>
                        )}
                        <div className="mt-2 max-h-56 overflow-y-auto border border-gray-200 rounded-md">
                          {classEligibility.status === 'loading' && (
                            <div className="px-4 py-3 text-sm text-gray-500" role="status">Loading eligible cases…</div>
                          )}
                          {classEligibility.status === 'unavailable' && (
                            <div className="px-4 py-3 text-sm text-red-700" role="alert">
                              Eligible cases could not be loaded, so no case can be assigned right now.
                              <button type="button" onClick={() => void loadClassEligibility()} className="ml-2 underline">Retry eligible cases</button>
                            </div>
                          )}
                          {classEligibility.status !== 'unavailable' && classEligibility.status !== 'loading' && filteredAssignableRooms.length === 0 && (
                            <p className="px-4 py-3 text-sm text-gray-600">No cases match these filters.</p>
                          )}
                          {filteredAssignableRooms.map(room => {
                            const roomId = room.id.toString();
                            const hasOrdersConfig = validateRoomOrdersConfig(room);
                            const tags = formatClinicalTags(roomClinicalTags(room));
                            const isSelected = selectedRooms.includes(roomId);
                            return (
                              <button
                                key={room.id}
                                type="button"
                                disabled={!hasOrdersConfig || isSelected}
                                onClick={() => setSelectedRooms(current => current.includes(roomId) ? current : [...current, roomId])}
                                className={`w-full text-left px-4 py-2 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${
                                  isSelected ? 'bg-blue-50 text-blue-900' : 'text-gray-900'
                                } ${!hasOrdersConfig ? 'opacity-50 cursor-not-allowed' : ''}`}
                              >
                                <div className="font-medium">Room {room.room_number}</div>
                                <div className="text-sm text-gray-500">
                                  {specialtyLabel(room)}
                                  {room.difficulty_level && ` • ${room.difficulty_level}`}
                                  {!hasOrdersConfig && ' • No orders configured'}
                                </div>
                                {tags && (
                                  <p className="mt-1 text-xs text-teal-800">{tags}</p>
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Scheduled Order</p>
                        <div className="mt-2 min-h-[6rem] max-h-56 overflow-y-auto border border-gray-200 rounded-md">
                          {selectedRooms.length === 0 ? (
                            <div className="px-4 py-3 text-sm text-gray-500">Select rooms to build the schedule order.</div>
                          ) : (
                            selectedRooms.map((roomId, index) => {
                              const room = rooms.find((r) => r.id.toString() === roomId);
                              return (
                                <div key={roomId} className="flex items-center justify-between px-4 py-2 border-b last:border-b-0">
                                  <div>
                                    <div className="font-medium text-gray-900">#{index + 1} • Room {room?.room_number ?? roomId}</div>
                                    <div className="text-xs text-gray-500">
                                      {room ? specialtyLabel(room) : 'Case unavailable'}
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      aria-label={`Move room ${room?.room_number ?? roomId} up`}
                                      onClick={() => moveSelectedRoom(roomId, 'up')}
                                      disabled={index === 0}
                                      className="inline-flex items-center rounded-md border border-gray-200 p-1 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                                    >
                                      <ArrowUp className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Move room ${room?.room_number ?? roomId} down`}
                                      onClick={() => moveSelectedRoom(roomId, 'down')}
                                      disabled={index === selectedRooms.length - 1}
                                      className="inline-flex items-center rounded-md border border-gray-200 p-1 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                                    >
                                      <ArrowDown className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      aria-label={`Remove room ${room?.room_number ?? roomId}`}
                                      onClick={() => setSelectedRooms(selectedRooms.filter(id => id !== roomId))}
                                      className="inline-flex items-center rounded-md border border-gray-200 p-1 text-red-600 hover:bg-red-50"
                                    >
                                      <X className="h-4 w-4" />
                                    </button>
                                  </div>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    </div>
                    {selectedRooms.length > 0 && (
                      <p className="mt-2 text-sm text-gray-600">
                        {selectedRooms.length} room{selectedRooms.length !== 1 ? 's' : ''} selected. Each student will be assigned in the order shown.
                      </p>
                    )}
                  </div>

                  {/* Individual Student Selection */}
                  {targetingMode === 'individual' ? (
                    <div>
                      <label className="block text-sm font-medium text-gray-700">Search Students</label>
                      <p className="mt-1 text-xs text-gray-500">
                        Showing students created within the last {ASSIGNABLE_STUDENT_LOOKBACK_MONTHS} months
                        (since {assignableStudentCutoff.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}).
                      </p>
                      <div className="mt-1">
                        <input
                          type="text"
                          value={studentSearch}
                          onChange={(e) => setStudentSearch(e.target.value)}
                          placeholder="Type to search students..."
                          className="block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        />
                      </div>
                      <div className="mt-2 max-h-48 overflow-y-auto border border-gray-200 rounded-md">
                          {filteredStudents.map(student => (
                          <button
                            key={student.id}
                            type="button"
                            onClick={() => setSelectedStudent(student.id)}
                            className={`w-full text-left px-4 py-2 hover:bg-gray-50 focus:outline-none ${
                              selectedStudent === student.id ? 'bg-blue-50' : ''
                            }`}
                          >
                            <div className="font-medium text-gray-900">{student.full_name}</div>
                            <div className="text-sm text-gray-500">
                              {studentDetails(student)}
                            </div>
                          </button>
                        ))}
                        {filteredStudents.length === 0 && (
                          <div className="px-4 py-2 text-sm text-gray-500">
                            No students found
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    /* Bulk Student Selection */
                    <div className="space-y-4">
                      {/* School Filter */}
                      <div>
                        <label htmlFor="assign-student-school" className="block text-sm font-medium text-gray-700">Filter by School</label>
                        <select
                          id="assign-student-school"
                          value={scopedSchoolId || bulkTargetSchoolId}
                          disabled={Boolean(scopedSchoolId)}
                          onChange={(e) => {
                            setBulkTargetSchoolId(e.target.value);
                            setSelectedBulkStudents([]);
                          }}
                          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        >
                          {!scopedSchoolId && <option value="">All Schools</option>}
                          {schools.map(school => (
                            <option key={school.id} value={school.id}>
                              {getSchoolDisplayName({ name: school.name, display_name: school.display_name ?? null })}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Specialty Filter */}
                      <div>
                        <label htmlFor="assign-student-specialty" className="block text-sm font-medium text-gray-700">Filter by Specialty Interest</label>
                        <select
                          id="assign-student-specialty"
                          value={bulkTargetSpecialty}
                          onChange={(e) => {
                            setBulkTargetSpecialty(e.target.value);
                            setSelectedBulkStudents([]);
                          }}
                          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        >
                          <option value="">All Specialties</option>
                          {studentSpecialties.map(specialty => (
                            <option key={specialty} value={specialty}>
                              {specialty}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Student List */}
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-medium text-gray-700">
                            Select Students ({selectedBulkStudents.length} selected)
                          </h4>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={filteredBulkStudents.length === 0 || filteredBulkStudents.every(student => selectedBulkStudentIds.has(student.id))}
                              onClick={() => setSelectedBulkStudents(filteredBulkStudents.map(student => student.id))}
                              className="min-h-10 rounded-md border border-blue-300 px-3 py-1.5 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50"
                            >
                              Select all students
                            </button>
                            <button
                              type="button"
                              disabled={!selectedBulkStudents.length}
                              onClick={() => setSelectedBulkStudents([])}
                              className="min-h-10 rounded-md px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                            >
                              Clear students
                            </button>
                          </div>
                        </div>
                        <p className="mt-1 text-xs text-gray-500">
                          Showing students created within the last {ASSIGNABLE_STUDENT_LOOKBACK_MONTHS} months
                          (since {assignableStudentCutoff.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}).
                        </p>
                        <div className="mt-2 max-h-48 overflow-y-auto border border-gray-200 rounded-md">
                          {filteredBulkStudents.map(student => (
                              <label
                                key={student.id}
                                className={`flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer ${
                                  selectedBulkStudentIds.has(student.id) ? 'bg-blue-50' : ''
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedBulkStudentIds.has(student.id)}
                                  onChange={(e) => {
                                    if (e.target.checked) {
                                      setSelectedBulkStudents([...selectedBulkStudents, student.id]);
                                    } else {
                                      setSelectedBulkStudents(selectedBulkStudents.filter(id => id !== student.id));
                                    }
                                  }}
                                  className="form-checkbox h-4 w-4 text-blue-600 focus:ring-blue-500"
                                />
                                <div className="ml-3 flex-1">
                                  <div className="font-medium text-gray-900">{student.full_name}</div>
                                  <div className="text-sm text-gray-500">
                                    {studentDetails(student, schools.find(s => s.id === student.school_id)?.name)}
                                  </div>
                                </div>
                              </label>
                            ))}
                          {filteredBulkStudents.length === 0 && (
                            <div className="px-4 py-2 text-sm text-gray-500">
                              No students match the selected filters
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Timezone Selection */}
                  <div>
                    <label htmlFor="assign-window-timezone" className="block text-sm font-medium text-gray-700">Timezone</label>
                    <select
                      id="assign-window-timezone"
                      value={selectedTimezone}
                      onChange={(e) => setSelectedTimezone(e.target.value)}
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    >
                      <option value="America/Denver">Mountain Time (Denver)</option>
                      <option value="America/Phoenix">Arizona Time (Phoenix - No DST)</option>
                      <option value="America/Chicago">Central Time (Chicago)</option>
                      <option value="America/New_York">Eastern Time (New York)</option>
                      <option value="America/Los_Angeles">Pacific Time (Los Angeles)</option>
                      <option value="UTC">UTC</option>
                    </select>
                    <p className="mt-1 text-sm text-gray-500">
                      Select the timezone for the window start/end times you enter above.
                    </p>
                  </div>

                  {/* Window Start */}
                  <div>
                    <label htmlFor="assign-window-start" className="block text-sm font-medium text-gray-700">Window Start <span aria-hidden="true" className="text-red-500">*</span></label>
                    <input
                      id="assign-window-start"
                      type="datetime-local"
                      value={windowStart}
                      onChange={(e) => setWindowStart(e.target.value)}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The earliest time cases can become active. Each student will be randomly assigned a time within the window.
                    </p>
                    {windowStartUTCPreview && (
                      <p className="mt-2 text-sm text-blue-600">
                        <strong>Note:</strong> This will be saved as UTC: {windowStartUTCPreview}
                      </p>
                    )}
                  </div>

                  {/* Window End */}
                  <div>
                    <label htmlFor="assign-window-end" className="block text-sm font-medium text-gray-700">Window End <span aria-hidden="true" className="text-red-500">*</span></label>
                    <input
                      id="assign-window-end"
                      type="datetime-local"
                      value={windowEnd}
                      onChange={(e) => setWindowEnd(e.target.value)}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      Minimum window length is {minimumWindowMinutes} minutes{selectedRooms.length > 0 && ` for ${selectedRooms.length} room${selectedRooms.length === 1 ? '' : 's'}`}.
                      {' '}The first case starts within {FIRST_CASE_WINDOW_MINUTES} minutes. Cases start at least {SLOT_PADDING_MINUTES} minutes apart.
                    </p>
                    {['39','40','41'].every(id => selectedRooms.includes(id)) &&
                      <p className="mt-1 text-sm text-teal-800">L&amp;D 05 will run in A → B → C order. Completed stages share their recorded vitals automatically within this assignment group.</p>}
                    {windowEndUTCPreview && (
                      <p className="mt-2 text-sm text-blue-600">
                        <strong>Note:</strong> This will be saved as UTC: {windowEndUTCPreview}
                      </p>
                    )}
                  </div>
                </div>
              </div>
              {missingInput && (
                <p id="assignment-next-step" role="status" className="mt-4 text-sm text-slate-700">
                  {missingInput}
                </p>
              )}
              <div className="mt-5 sm:mt-6 sm:grid sm:grid-cols-2 sm:gap-3 sm:grid-flow-row-dense">
                <button
                  type="button"
                  onClick={handleAssign}
                  disabled={createInFlight || Boolean(missingInput)}
                  aria-describedby={missingInput ? 'assignment-next-step' : undefined}
                  className="w-full inline-flex justify-center rounded-md border border-transparent shadow-sm px-4 py-2 bg-blue-600 text-base font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:col-start-2 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600 disabled:shadow-none"
                >
                  {createInFlight ? 'Creating…' : pendingAssignmentCreate ? 'Retry original assignment request' : assignmentLabel}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAssignModal(false);
                    resetAssignmentDraft();
                  }}
                  className="mt-3 w-full inline-flex justify-center rounded-md border border-gray-300 shadow-sm px-4 py-2 bg-white text-base font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:mt-0 sm:col-start-1"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {!editingAssignment && scheduleError && <div className="p-3 text-red-700" role="alert">
        {scheduleError} <button onClick={() => { setScheduleError(''); setReloadToken(t => t + 1); }}>Reload assignments</button>
      </div>}
      {/* Edit Assignment Modal */}
      {editingAssignment && editingAssignment.schoolKey === schoolScopeKey && (
        <div className="fixed z-10 inset-0 overflow-y-auto">
          <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"></div>
            <div className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-lg sm:w-full sm:p-6">
              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Edit Assignment</h3>
                <p>{editingAssignment.original.student.full_name} · Room {editingAssignment.original.room.room_number} · {selectedTimezone}</p>
                {scheduleError && <p role="alert" className="py-2 text-red-700">{scheduleError}</p>}
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700">Window Start <span className="text-red-500">*</span></label>
                    <input
                      type="datetime-local"
                      disabled={savingSchedule} value={editingAssignment.window_start}
                      onChange={(e) => setEditingAssignment({
                        ...editingAssignment,
                        window_start: e.target.value
                      })}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The existing release time is preserved unless you change it.
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700">Window End <span className="text-red-500">*</span></label>
                    <input
                      type="datetime-local"
                      disabled={savingSchedule} value={editingAssignment.window_end}
                      onChange={(e) => setEditingAssignment({
                        ...editingAssignment,
                        window_end: e.target.value
                      })}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The release must fall inside the window. Allow at least 20 minutes for the window.
                    </p>
                    <label className="mt-3 block text-sm font-medium text-gray-700">
                      Scheduled release
                      <input type="datetime-local" value={editingAssignment.release} disabled={savingSchedule}
                        onChange={e => setEditingAssignment({ ...editingAssignment, release: e.target.value })}
                        className="mt-1 block w-full rounded border p-2" />
                    </label>
                    {editWindowEndUTCPreview && (
                      <p className="mt-2 text-sm text-blue-600">
                        <strong>Note:</strong> This will be saved as UTC: {editWindowEndUTCPreview}
                      </p>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-5 sm:mt-6 sm:grid sm:grid-cols-2 sm:gap-3 sm:grid-flow-row-dense">
                <button
                  type="button"
                  disabled={savingSchedule} onClick={handleEdit}
                  className="w-full inline-flex justify-center rounded-md border border-transparent shadow-sm px-4 py-2 bg-blue-600 text-base font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:col-start-2 sm:text-sm"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  disabled={savingSchedule} onClick={() => {setEditingAssignment(null);setScheduleError('');}}
                  className="mt-3 w-full inline-flex justify-center rounded-md border border-gray-300 shadow-sm px-4 py-2 bg-white text-base font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:mt-0 sm:col-start-1 sm:text-sm"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Chat Modal */}
      {showChatModal && selectedAssignment && (
        <div className="fixed z-10 inset-0 overflow-y-auto">
          <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"></div>
            <div className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-4xl sm:w-full sm:p-6">
              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">
                  Chat History - {selectedAssignment.student.full_name} in Room {selectedAssignment.room.room_number}
                </h3>
                <div className="space-y-4 max-h-[60vh] overflow-y-auto">
                  {chatLoading && <p className="rounded-md bg-gray-50 p-4 text-sm text-gray-600">Loading persisted chat events…</p>}
                  {!chatLoading && chatError && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">Chat history could not be read: {chatError}</p>}
                  {!chatLoading && !chatError && selectedChatMessages.length === 0 && <p className="rounded-md border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">No chat events were persisted for this attempt. This is different from an empty loading state; check the assignment event log before interpreting feedback.</p>}
                  {!chatLoading && selectedChatMessages.map((message) => (
                    <div
                      key={message.id}
                      className={`flex ${message.role === 'student' ? 'justify-end' : 'justify-start'}`}
                    >
                      <div
                        className={`max-w-[80%] p-4 rounded-lg ${
                          message.role === 'student'
                            ? 'bg-blue-500 text-white'
                            : 'bg-gray-100 text-gray-900'
                        }`}
                      >
                        <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-xs font-medium">
                            {message.role === 'student' ? 'Student' : 'Nurse Althea'}
                          </span>
                          <span className="text-xs opacity-75">
                            {new Date(message.created_at).toLocaleString()}
                          </span>
                        </div>
                        <p className="text-sm whitespace-pre-wrap">{message.content}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="mt-5 sm:mt-6">
                <button
                  type="button"
                  onClick={() => {
                    chatRequestId.current += 1;
                    setShowChatModal(false);
                    setSelectedChatMessages([]);
                    setSelectedAssignment(null);
                  }}
                  className="w-full inline-flex justify-center rounded-md border border-gray-300 shadow-sm px-4 py-2 bg-white text-base font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {reviewPanels}
    </AdminLayout>
  );
}

function EvidenceAuditModal({
  assignment,
  audit,
  loading,
  error,
  closeButtonRef,
  analyticsReturnPath,
  onClose,
}: {
  assignment: Assignment;
  audit: EvidenceAudit | null;
  loading: boolean;
  error: string | null;
  closeButtonRef: React.RefObject<HTMLButtonElement>;
  analyticsReturnPath: string | null;
  onClose: () => void;
}) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    closeButtonRef.current?.focus();
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [closeButtonRef, onClose]);

  const close = <button ref={closeButtonRef} type="button" onClick={onClose} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500">Close</button>;

  return (
    <div className="fixed inset-0 z-20 overflow-y-auto" role="presentation">
      <div className="fixed inset-0 bg-gray-500 bg-opacity-75" onClick={onClose} aria-hidden="true" />
      <div className="flex min-h-screen items-end justify-center px-4 pt-4 pb-20 text-center sm:block sm:p-0">
        <div role="dialog" aria-modal="true" aria-labelledby="evidence-audit-title" className="relative inline-block w-full max-w-5xl transform overflow-hidden rounded-lg bg-white px-4 pt-5 pb-4 text-left align-bottom shadow-xl sm:my-8 sm:p-6 sm:align-middle">
          <h2 id="evidence-audit-title" className="text-lg font-semibold text-gray-900">Assignment timeline — {assignment.student.full_name}, Room {assignment.room?.room_number}</h2>
          <p className="mt-1 text-sm text-gray-500">Chronological record of captured case activity. Press Escape to close.</p>
          <div className="mt-4 max-h-[70vh] space-y-5 overflow-y-auto pr-1">
            {loading && <p className="rounded-md bg-gray-50 p-4 text-sm text-gray-600">Loading read-only evidence…</p>}
            {!loading && error && <p role="alert" className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-700">Evidence audit could not be read: {error}</p>}
            {!loading && !error && audit && (
              <>
                <section className="rounded-md border border-gray-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-medium text-gray-900">Case activity</h3>
                    <div className="flex flex-wrap gap-2 print:hidden">
                      <button type="button" onClick={() => downloadText(`assignment-timeline-${audit.assignment_id}.csv`, manifestToCsv(audit), 'text/csv;charset=utf-8')} className="rounded border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50">Export timeline</button>
                    </div>
                  </div>
                  {audit.gaps.length > 0 && <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900"><p className="font-medium">Capture notes</p><ul className="mt-1 list-disc pl-5">{audit.gaps.map((gap) => <li key={gap}>{gap}</li>)}</ul></div>}
                  {audit.events.length === 0 ? <p className="mt-2 text-sm text-amber-700">No case activity was captured.</p> : <div className="mt-2 space-y-2">{audit.events.map((event) => <div key={event.event_id} className={`rounded border p-3 text-sm ${event.ordering_ambiguous ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-gray-50'}`}><div className="font-medium text-gray-900">{eventLabel(event)}</div><div className="text-xs text-gray-500">{formatEvidenceTime(event)}{event.ordering_ambiguous ? ' · Events share an uncertain order' : ''}</div><div className="mt-1 text-xs text-gray-500">{[event.actor?.role ? `By ${event.actor.role}` : null, event.channel ? `via ${event.channel}` : null].filter(Boolean).join(' · ')}</div><div className="mt-2 whitespace-pre-wrap text-gray-700">{eventContent(event) || 'No details recorded'}</div></div>)}</div>}
                </section>
              </>
            )}
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            {analyticsReturnPath && <Link to={analyticsReturnPath} state={{ reviewedAttempt: assignment.id }} className="rounded-md border border-blue-200 bg-white px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">Back to Analytics</Link>}
            {close}
          </div>
        </div>
      </div>
    </div>
  );
}

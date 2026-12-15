import React, { useState, useEffect, useRef } from 'react';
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
import { getSchoolDisplayName } from '../hooks/useSchools';
import { classifyFeedbackScore } from '../lib/feedbackScore';
import { withTimeout } from '../lib/asyncTimeout';
import { buildAssignmentByIdQuery, buildAssignmentListQuery } from '../lib/assignmentQueries';
import { safeAnalyticsReturnPath } from '../lib/analyticsScope';
import { downloadText, eventContent, eventLabel, manifestToCsv, type AssignmentEventManifest } from '../lib/assignmentEventManifest';
import {
  PENDING_ASSIGNMENT_PLAN_VERSION,
  getMarVersionMismatches,
  getMissingAssignmentRows,
  pendingAssignmentInsert,
  pendingMaterializationArgs,
  resolveRoomMarPlan,
  readBackAssignmentVersions,
  ASSIGNMENT_READBACK_CHUNK,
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

type Assignment = Database['public']['Tables']['student_room_assignments']['Row'] & {
  student: {
    id: string;
    full_name: string;
    study_year: number;
    email: string | null;
    school_id: string | null;
    specialization_interest: string | null;
  };
  room: {
    id: number;
    room_number: string;
    specialty_id: string | null;
    difficulty_level: string | null;
    school_id: string;
  } | null;
};

type Room = Database['public']['Tables']['rooms']['Row'];
type Profile = Database['public']['Tables']['profiles']['Row'];
type ChatMessage = Database['public']['Tables']['chat_messages']['Row'];
type Specialty = Database['public']['Tables']['specialties']['Row'];
type School = Database['public']['Tables']['schools']['Row'];

type AssignmentCreateStatus = {
  kind: 'error' | 'success' | 'info';
  code: string;
  message: string;
  requestId?: string;
};

type EvidenceAudit = AssignmentEventManifest;

export default function AssignmentManager() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, profile, activeSchoolId } = useAuthStore();
  const hasAdmin = hasAdminAccess(profile);
  const superAdmin = isSuperAdmin(profile);
  const scopedSchoolId = superAdmin ? activeSchoolId : profile?.school_id ?? null;
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [students, setStudents] = useState<Profile[]>([]);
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
    specialtyId: '',
    search: ''
  });
  const [showAssignModal, setShowAssignModal] = useState(false);
  const [targetingMode, setTargetingMode] = useState<'individual' | 'bulk'>('individual');
  const [selectedStudent, setSelectedStudent] = useState<string>('');
  const [studentSearch, setStudentSearch] = useState('');
  const [selectedRooms, setSelectedRooms] = useState<string[]>([]);
  const [windowStart, setWindowStart] = useState<string>('');
  const [windowEnd, setWindowEnd] = useState<string>('');
  const [selectedTimezone, setSelectedTimezone] = useState<string>(Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Denver');
  const [bulkTargetSchoolId, setBulkTargetSchoolId] = useState<string>('');
  const [bulkTargetSpecialty, setBulkTargetSpecialty] = useState<string>('');
  const [selectedBulkStudents, setSelectedBulkStudents] = useState<string[]>([]);
  const [createStatus, setCreateStatus] = useState<AssignmentCreateStatus | null>(null);
  const [pendingAssignmentCreate, setPendingAssignmentCreate] = useState<PendingAssignmentCreate | null>(null);
  const [createInFlight, setCreateInFlight] = useState(false);
  // Synchronous re-entry guard for Create. React state lags a render, so a second click (or Enter on the focused
  // button) during the MAR lookup would otherwise start a second run and duplicate every row.
  const createLockRef = useRef(false);
  const [editingAssignment, setEditingAssignment] = useState<{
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
  const [chatEvidence, setChatEvidence] = useState<{ status: 'loading' | 'loaded' | 'unavailable'; ids: Set<string> }>({ status: 'loaded', ids: new Set() });
  // Monotonic list-load token: responses from an older load (e.g. before a school switch) are discarded.
  const listLoadSeqRef = useRef(0);
  const chatEvidenceSeqRef = useRef(0);
  const [reloadToken, setReloadToken] = useState(0);
  const [rerunningAssessments, setRerunningAssessments] = useState<Set<string>>(new Set());
  const assignableStudents = students.filter((student) => isAssignableStudentProfile(student));
  const assignableStudentCutoff = getAssignableStudentCutoffDate();
  const requestedStudentId = searchParams.get('studentId');
  // Deep link from educator Analytics: open the authorized admin review for this exact attempt.
  const requestedAttemptId = searchParams.get('attempt');
  const requestedPanel: 'feedback' | 'evidence' = searchParams.get('panel') === 'feedback' ? 'feedback' : 'evidence';
  const analyticsReturnPath = safeAnalyticsReturnPath(searchParams.get('returnTo'));
  const [attemptLinkStatus, setAttemptLinkStatus] = useState<{ kind: 'info' | 'error'; message: string } | null>(null);
  const handledAttemptLinkRef = useRef<string | null>(null);
  const pendingAssignmentStorageKey = user
    ? `assignment-create-pending:${user.id}:${scopedSchoolId ?? 'all-schools'}`
    : null;

  useEffect(() => {
    if (!pendingAssignmentStorageKey || pendingAssignmentCreate) return;
    try {
      const raw = window.localStorage.getItem(pendingAssignmentStorageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw) as PendingAssignmentCreate;
      if (typeof parsed.requestId === 'string' && Array.isArray(parsed.assignments) && parsed.assignments.length > 0) {
        setPendingAssignmentCreate(parsed);
        setCreateStatus({
          kind: 'info',
          code: 'ASSIGNMENT_CREATE_RECOVERED',
          message: 'An earlier assignment request was not confirmed. Retry it to read back the original request before creating anything new.',
          requestId: parsed.requestId,
        });
      }
    } catch (error) {
      console.error('Unable to recover pending assignment creation:', error);
      window.localStorage.removeItem(pendingAssignmentStorageKey);
    }
  }, [pendingAssignmentStorageKey, pendingAssignmentCreate]);

  const persistPendingAssignmentCreate = (request: PendingAssignmentCreate) => {
    setPendingAssignmentCreate(request);
    if (!pendingAssignmentStorageKey) return;
    try {
      window.localStorage.setItem(pendingAssignmentStorageKey, JSON.stringify(request));
    } catch (error) {
      console.error('Unable to persist pending assignment creation:', error);
    }
  };

  const clearPendingAssignmentCreate = () => {
    setPendingAssignmentCreate(null);
    if (!pendingAssignmentStorageKey) return;
    try {
      window.localStorage.removeItem(pendingAssignmentStorageKey);
    } catch (error) {
      console.error('Unable to clear pending assignment creation:', error);
    }
  };

  const fetchPersistedChatAssignmentIds = async (assignmentIds: string[]) => {
    const result = new Set<string>();
    // Keep the `in` filter bounded. All-school admin views can contain thousands
    // of assignments, and a 1,000-ID URL can exceed the REST gateway envelope.
    const pageSize = 200;
    for (let from = 0; from < assignmentIds.length; from += pageSize) {
      const { data, error } = await withTimeout(
        supabase
          .from('chat_messages')
          .select('assignment_id')
          .in('assignment_id', assignmentIds.slice(from, from + pageSize))
          .range(0, pageSize - 1),
        'chat evidence lookup'
      );
      if (error) throw error;
      (data ?? []).forEach((message) => result.add(message.assignment_id));
    }
    return result;
  };

  // Secondary lookup. Never throws and never clears the assignment rows; on failure the evidence is 'unavailable'.
  // Eligible-case list for the picker. Never fails the assignment list; on failure the picker offers nothing.
  const loadClassEligibility = async () => {
    const seq = ++classEligibilitySeqRef.current;
    setClassEligibility({ status: 'loading' });
    const result = await loadClassAssignableRoomIds(supabase as unknown as Parameters<typeof loadClassAssignableRoomIds>[0], scopedSchoolId);
    if (seq === classEligibilitySeqRef.current) setClassEligibility(result);
  };

  const loadChatEvidence = async (assignmentIds: string[], listSeq: number) => {
    const chatSeq = ++chatEvidenceSeqRef.current;
    const current = () => listSeq === listLoadSeqRef.current && chatSeq === chatEvidenceSeqRef.current;
    if (assignmentIds.length === 0) {
      setChatEvidence({ status: 'loaded', ids: new Set() });
      return;
    }
    setChatEvidence({ status: 'loading', ids: new Set() });
    try {
      const ids = await fetchPersistedChatAssignmentIds(assignmentIds);
      if (current()) setChatEvidence({ status: 'loaded', ids });
    } catch (error) {
      console.error('Chat evidence lookup failed; assignments remain listed:', error);
      if (current()) setChatEvidence({ status: 'unavailable', ids: new Set() });
    }
  };

  const retryChatEvidence = () => {
    void loadChatEvidence(assignments.map((assignment) => assignment.id), listLoadSeqRef.current);
  };

  const getOverallScore = (feedback: Database['public']['Tables']['student_room_assignments']['Row']['nurse_feedback']) => {
    if (feedback && typeof feedback === 'object' && !Array.isArray(feedback) && 'overall_score' in feedback) {
      return feedback.overall_score;
    }
    return undefined;
  };

  useEffect(() => {
    if (!hasAdmin) return;
    const seq = ++listLoadSeqRef.current;
    const isCurrent = () => seq === listLoadSeqRef.current;
    const loadData = async () => {
      setLoading(true);
      setLoadError(null);
      classEligibilitySeqRef.current += 1;
      setClassEligibility({ status: 'loading' });
      // Never show rows from a previous school scope while the new scope loads (or if it fails).
      setAssignments([]);
      setChatEvidence({ status: 'loaded', ids: new Set() });
      try {
        // Scope check: a school admin must be bound to a school; never fall back to an unscoped list.
        if (!superAdmin && !scopedSchoolId) {
          throw new Error('Your account is not linked to a school, so no assignments can be shown.');
        }
        const assignmentsQuery = buildAssignmentListQuery(supabase, scopedSchoolId);

        let studentsQuery = supabase
          .from('profiles')
          .select('id, full_name, study_year, email, role, school_id, specialization_interest, created_at')
          .eq('role', 'student')
          .order('full_name');

        let roomsQuery = supabase
          .from('rooms')
          .select('*')
          .order('room_number');

        let specialtiesQuery = supabase
          .from('specialties')
          .select('*')
          .order('name');

        if (scopedSchoolId) {
          studentsQuery = studentsQuery.eq('school_id', scopedSchoolId);
          roomsQuery = roomsQuery.or(`school_id.eq.${scopedSchoolId},available_school_ids.cs.{${scopedSchoolId}},available_school_ids.cs.{}`);
          specialtiesQuery = specialtiesQuery.or(`school_id.eq.${scopedSchoolId},school_id.is.null`);
        }

        const [
          assignmentsResult,
          studentsResult,
          roomsResult,
          specialtiesResult,
          schoolsResult,
        ] = await withTimeout(Promise.all([
          assignmentsQuery,
          studentsQuery,
          roomsQuery,
          specialtiesQuery,
          supabase.from('schools').select('*').order('name'),
        ]), 'case assignments data load', 30000);

        if (assignmentsResult.error) throw assignmentsResult.error;
        if (studentsResult.error) throw studentsResult.error;
        if (roomsResult.error) throw roomsResult.error;
        if (specialtiesResult.error) throw specialtiesResult.error;
        if (schoolsResult.error) throw schoolsResult.error;

        if (!isCurrent()) return;
        const loadedAssignments = ((assignmentsResult.data ?? []) as Assignment[]).filter(a => a.room !== null);
        setAssignments(loadedAssignments);
        setStudents(studentsResult.data || []);
        setRooms(roomsResult.data || []);
        setSpecialties(specialtiesResult.data || []);
        setSchools(schoolsResult.data || []);
        setLoading(false);
        void loadClassEligibility();
        // Chat evidence loads after the rows are shown; its failure cannot fail the list.
        void loadChatEvidence(loadedAssignments.map((assignment) => assignment.id), seq);
      } catch (error) {
        if (!isCurrent()) return;
        console.error('Error fetching data:', error);
        // Fail closed: primary assignment or scope failures show no rows at all.
        setAssignments([]);
        setLoadError(error instanceof Error ? error.message : 'Unable to load case assignments.');
        setLoading(false);
      }
    };

    void loadData();
    // reloadToken drives the explicit "Try again" after a fail-closed load error. loadChatEvidence only touches refs,
    // state setters and the client, and its result is guarded by the load token, so it is not a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasAdmin, superAdmin, scopedSchoolId, reloadToken]);

  useEffect(() => {
    if (loading || !requestedStudentId || showAssignModal || pendingAssignmentCreate) return;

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
  }, [assignableStudents, loading, pendingAssignmentCreate, requestedStudentId, setSearchParams, showAssignModal]);

  useEffect(() => {
    if (loading || loadError || !requestedAttemptId) return;
    const linkKey = `${scopedSchoolId ?? 'all'}:${requestedAttemptId}:${requestedPanel}`;
    if (handledAttemptLinkRef.current === linkKey) return;
    handledAttemptLinkRef.current = linkKey;
    const open = (assignment: Assignment) => {
      setAttemptLinkStatus(null);
      if (requestedPanel === 'feedback') handleReviewFeedback(assignment);
      else void handleViewEvidence(assignment);
    };
    const listed = assignments.find((assignment) => assignment.id === requestedAttemptId);
    if (listed) { open(listed); return; }
    // Not in the default list (e.g. a test/sandbox attempt). Read it by id with the same school scope; RLS still decides.
    setAttemptLinkStatus({ kind: 'info', message: 'Opening the linked attempt…' });
    void (async () => {
      const { data, error } = await buildAssignmentByIdQuery(supabase as never, requestedAttemptId, scopedSchoolId);
      if (error || !data || !(data as Assignment).room) {
        setAttemptLinkStatus({ kind: 'error', message: 'The linked attempt is not available to you in the current school scope.' });
        return;
      }
      open(data as Assignment);
    })();
    // Guarded by handledAttemptLinkRef so each deep link opens once, even when the list reloads.
  }, [assignments, loadError, loading, requestedAttemptId, requestedPanel, scopedSchoolId]);

  const clearAttemptLink = () => {
    if (!requestedAttemptId) return;
    const next = new URLSearchParams(searchParams);
    next.delete('attempt');
    next.delete('panel');
    setSearchParams(next, { replace: true });
  };

  const fetchAssignments = async () => {
    const seq = listLoadSeqRef.current;
    const query = buildAssignmentListQuery(supabase, scopedSchoolId);

    const { data, error } = await query;

    if (error) throw error;
    // A school switch started a newer load: drop this (older-scope) response.
    if (seq !== listLoadSeqRef.current) return;
    const loadedAssignments = ((data ?? []) as Assignment[]).filter(a => a.room !== null);
    setAssignments(loadedAssignments);
    void loadChatEvidence(loadedAssignments.map((assignment) => assignment.id), seq);
  };

  const validateRoomOrdersConfig = (room: Room): boolean => {
    if (!room.orders_config) return false;
    const config = room.orders_config as { labs?: Array<{ name: string; type: string }> };
    return config.labs && config.labs.length > 0;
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
    const minWindowDuration = 20 * 60 * 1000; // 20 minutes in ms
    if (windowEndMs - windowStartMs < minWindowDuration) {
      return { valid: false, error: 'Window must be at least 20 minutes long (first case within 20 minutes of start).' };
    }

    return { valid: true };
  };

  // Slot padding: ensures minimum time between any two assignments
  const SLOT_PADDING_MINUTES = 20;
  const FIRST_CASE_WINDOW_MINUTES = 20;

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

  const readBackCreatedAssignments = async (request: PendingAssignmentCreate) => {
    // Chunks of <=100 ids: a bulk request (e.g. 17 learners x 60 cases = 1,020 rows) must never be read back in one
    // response that an API row cap (PostgREST db-max-rows) could silently truncate.
    const versions = await readBackAssignmentVersions(async (ids) => {
      const { data, error } = await supabase
        .from('student_room_assignments')
        .select('id, case_key_version')
        .in('id', ids)
        .limit(ASSIGNMENT_READBACK_CHUNK);
      return { data: (data ?? null) as AssignmentVersionRow[] | null, error };
    }, request.assignments.map((assignment) => assignment.id));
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

  const confirmAssignmentCreate = async (request: PendingAssignmentCreate) => {
    const beforeInsert = await readBackCreatedAssignments(request);
    if (beforeInsert.missing.length > 0) {
      // A request persisted by an older build carries no frozen MAR plan. Never replay it unversioned.
      if (request.planVersion !== PENDING_ASSIGNMENT_PLAN_VERSION) {
        throw createError('ASSIGNMENT_CREATE_LEGACY_REQUEST', `An earlier unconfirmed request from a previous version has ${beforeInsert.missing.length} assignment(s) that were not created. Discard it and create them again so they keep their MAR history.`);
      }
      // Automatic MAR source: one transactional, request-id idempotent RPC per assignment.
      for (const row of beforeInsert.missing.filter((assignment) => assignment.mar_source === 'automatic')) {
        const { error } = await assignmentRpc('create_assignment_with_mar_materialization', pendingMaterializationArgs(row));
        // MAR_ASSIGNMENT_ALREADY_EXISTS: committed by an earlier attempt whose response was lost; verified by the read-back below.
        if (error && !/MAR_ASSIGNMENT_ALREADY_EXISTS/.test(error.message ?? '')) throw error;
      }
      // Manual packet (pinned case version -> frozen snapshot trigger) and no-MAR rows: direct inserts in batches of
      // <=100 rows so a large bulk (e.g. 1,020 rows) never sends one oversized request body. Every row carries its
      // pre-generated id, so if a later batch fails the retry reads back first and inserts only what is missing.
      const direct = beforeInsert.missing.filter((assignment) => assignment.mar_source !== 'automatic');
      for (let from = 0; from < direct.length; from += ASSIGNMENT_WRITE_CHUNK) {
        const { error } = await supabase
          .from('student_room_assignments')
          .insert(direct.slice(from, from + ASSIGNMENT_WRITE_CHUNK).map(pendingAssignmentInsert));
        if (error) throw error;
      }
    }

    const afterInsert = await readBackCreatedAssignments(request);
    if (afterInsert.missing.length > 0) {
      throw createError('ASSIGNMENT_CREATE_UNCONFIRMED', 'Assignment creation returned without confirming every requested assignment. The request is retained for a safe retry.');
    }
    const mismatched = getMarVersionMismatches(request.assignments, afterInsert.versions);
    if (mismatched.length > 0) {
      throw createError('ASSIGNMENT_MAR_VERSION_MISMATCH', `Assignment ${mismatched[0].id} exists but is not pinned to its MAR version ${mismatched[0].case_key_version}. Nothing else was changed; inspect it before retrying.`);
    }
  };

  const resetAssignmentDraft = () => {
    setSelectedStudent('');
    setStudentSearch('');
    setSelectedRooms([]);
    setWindowStart('');
    setWindowEnd('');
    setTargetingMode('individual');
    setBulkTargetSchoolId('');
    setBulkTargetSpecialty('');
    setSelectedBulkStudents([]);
  };

  const handleAssign = async () => {
    // Lock synchronously BEFORE the first MAR lookup; released only when the run completes or fails.
    if (createLockRef.current) return;
    createLockRef.current = true;
    setCreateInFlight(true);
    try {
      await runAssign();
    } finally {
      createLockRef.current = false;
      setCreateInFlight(false);
    }
  };

  const runAssign = async () => {
    let activeRequestId = pendingAssignmentCreate?.requestId;
    const fail = (code: string, message: string) => {
      setCreateStatus({ kind: 'error', code, message, requestId: activeRequestId });
    };

    // An uncertain response owns its original rows. Read them back first;
    // never rebuild a request from editable form state or create duplicates.
    if (pendingAssignmentCreate) {
      const request = pendingAssignmentCreate;
      activeRequestId = request.requestId;
      setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_RETRYING', message: `Checking the original request before retrying ${request.assignments.length} assignment${request.assignments.length === 1 ? '' : 's'}…`, requestId: request.requestId });
      try {
        await confirmAssignmentCreate(request);
        setCreateStatus({ kind: 'success', code: 'ASSIGNMENT_CREATE_CONFIRMED', message: `Assignment creation confirmed (${request.assignments.length} assignment${request.assignments.length === 1 ? '' : 's'}). The student can now open the case when it becomes active.`, requestId: request.requestId });
        clearPendingAssignmentCreate();
        setShowAssignModal(false);
        resetAssignmentDraft();
        try {
          await fetchAssignments();
        } catch (refreshError) {
          console.error('Assignment created but list refresh failed:', refreshError);
          setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_CONFIRMED_REFRESH_FAILED', message: 'Assignment creation was confirmed, but the admin list could not be refreshed. Refresh the page to read it back; no second create was attempted.', requestId: request.requestId });
        }
      } catch (error) {
        console.error('Error retrying assignment creation:', error);
        const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code ? error.code : 'ASSIGNMENT_CREATE_RETRY_FAILED';
        setCreateStatus({ kind: 'error', code, message: error instanceof Error ? error.message : 'The original creation request is still unconfirmed. Your draft is retained.', requestId: request.requestId });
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
      if (!selectedStudent) {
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
      const totalSlotsNeeded = (selectedRooms.length * SLOT_PADDING_MINUTES) - SLOT_PADDING_MINUTES;
      if (windowDurationMinutes < totalSlotsNeeded) {
        fail('ASSIGNMENT_WINDOW_TOO_SHORT', `With ${selectedRooms.length} room(s), the window needs at least ${totalSlotsNeeded} minutes; current window is ${windowDurationMinutes.toFixed(0)} minutes.`);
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
        marPlans.set(room.id, await resolveRoomMarPlan(assignmentRpc, room));
      }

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
        const scheduledRooms = [...selectedRooms];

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
      await confirmAssignmentCreate(request);

      setCreateStatus({ kind: 'success', code: 'ASSIGNMENT_CREATE_CONFIRMED', message: `Assignment creation confirmed (${request.assignments.length} assignment${request.assignments.length === 1 ? '' : 's'}). The student can now open the case when it becomes active.`, requestId });
      clearPendingAssignmentCreate();
      setShowAssignModal(false);
      resetAssignmentDraft();
      try {
        await fetchAssignments();
      } catch (refreshError) {
        console.error('Assignment created but list refresh failed:', refreshError);
        setCreateStatus({ kind: 'info', code: 'ASSIGNMENT_CREATE_CONFIRMED_REFRESH_FAILED', message: 'Assignment creation was confirmed, but the admin list could not be refreshed. Refresh the page to read it back; no second create was attempted.', requestId });
      }
    } catch (error) {
      console.error('Error assigning case:', error);
      const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code ? error.code : 'ASSIGNMENT_CREATE_FAILED';
      setCreateStatus({ kind: 'error', code, message: error instanceof Error ? error.message : 'Assignment creation failed; no confirmation was received. Your draft is retained.', requestId: activeRequestId });
    }
  };

  const handleDelete = async (assignmentId: string) => {
    if (!window.confirm('Are you sure you want to delete this assignment?')) {
      return;
    }

    try {
      const { error } = await supabase
        .from('student_room_assignments')
        .delete()
        .eq('id', assignmentId);

      if (error) throw error;
      await fetchAssignments();
    } catch (error) {
      console.error('Error deleting assignment:', error);
      alert('Error deleting assignment. Please try again.');
    }
  };

  const handleEdit = async () => {
    if (!editingAssignment) return;

    // Validate date constraints
    const dateValidation = validateAssignmentDates(
      editingAssignment.window_start,
      editingAssignment.window_end
    );
    if (!dateValidation.valid) {
      alert(dateValidation.error);
      return;
    }

    try {
      const windowStartUTCDate = convertToUTC(editingAssignment.window_start, selectedTimezone);
      const windowEndUTCDate = convertToUTC(editingAssignment.window_end, selectedTimezone);

      if (!windowStartUTCDate || !windowEndUTCDate) {
        alert('Please provide valid window start and end times.');
        return;
      }

      // Re-calculate the effective_date based on the new window
      const windowStartMs = windowStartUTCDate.getTime();
      const windowEndMs = windowEndUTCDate.getTime();
      const windowDuration = windowEndMs - windowStartMs;
      const randomOffset = Math.floor(Math.random() * windowDuration);
      const newEffectiveDate = new Date(windowStartMs + randomOffset).toISOString();

      const updateData: Record<string, string | null> = {
        window_start: windowStartUTCDate.toISOString(),
        window_end: windowEndUTCDate.toISOString(),
        effective_date: newEffectiveDate,
        updated_at: new Date().toISOString()
      };

      const { error } = await supabase
        .from('student_room_assignments')
        .update(updateData)
        .eq('id', editingAssignment.id);

      if (error) throw error;
      setEditingAssignment(null);
      await fetchAssignments();
    } catch (error) {
      console.error('Error updating assignment:', error);
      alert('Error updating assignment. Please try again.');
    }
  };

  const fetchChatMessages = async (assignmentId: string) => {
    setChatLoading(true);
    setChatError(null);
    try {
      const { data, error } = await supabase
        .from('chat_messages')
        .select('*')
        .eq('assignment_id', assignmentId)
        .order('created_at', { ascending: true });

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error('Error fetching chat messages:', error);
      setChatError(error instanceof Error ? error.message : 'Unable to read persisted chat events for this attempt.');
      return [];
    } finally {
      setChatLoading(false);
    }
  };

  const handleViewChat = async (assignment: Assignment) => {
    setSelectedAssignment(assignment);
    const messages = await fetchChatMessages(assignment.id);
    setSelectedChatMessages(messages);
    setShowChatModal(true);
  };

  const handleViewEvidence = async (assignment: Assignment) => {
    setSelectedAssignment(assignment);
    setShowEvidenceModal(true);
    setEvidenceAudit(null);
    setEvidenceError(null);
    setEvidenceLoading(true);
    try {
      const { data: manifest, error: manifestError } = await (supabase as any).rpc('get_assignment_event_manifest', { p_assignment_id: assignment.id });
      if (manifestError) throw manifestError;
      if (!manifest || !Array.isArray(manifest.events)) throw new Error('The assignment history manifest was not returned by the server.');
      setEvidenceAudit(manifest);
    } catch (error) {
      console.error('Error fetching assignment evidence audit:', error);
      setEvidenceError(error instanceof Error ? error.message : 'Unable to read assignment evidence audit.');
    } finally {
      setEvidenceLoading(false);
    }
  };

  const handleRerunAssessment = async (assignmentId: string) => {
    if (!window.confirm('Are you sure you want to rerun the assessment for this submission? This will regenerate the feedback and scores.')) {
      return;
    }

    setRerunningAssessments(prev => new Set(prev).add(assignmentId));

    try {
      console.log('Rerunning assessment for assignment:', assignmentId);
      
      const { data, error } = await supabase.functions.invoke('rerun-assessments', {
        body: { 
          assignment_ids: [assignmentId]
        }
      });

      if (error) {
        console.error('Error rerunning assessment:', error);
        throw error;
      }

      console.log('Assessment rerun response:', data);

      if (data?.success) {
        // Show success message
        alert(`Assessment rerun completed successfully. ${data.message}`);
        
        // Refresh assignments to show updated status
        await fetchAssignments();
      } else {
        throw new Error(data?.error || 'Failed to rerun assessment');
      }
    } catch (error) {
      console.error('Error rerunning assessment:', error);
      alert(`Error rerunning assessment: ${error instanceof Error ? error.message : 'Unknown error'}`);
    } finally {
      setRerunningAssessments(prev => {
        const newSet = new Set(prev);
        newSet.delete(assignmentId);
        return newSet;
      });
    }
  };

  const getFeedbackSheetModel = (assignment: Assignment) => mapFeedbackSheet({
    ...assignment,
    student: assignment.student,
    room: assignment.room,
  } as unknown as FeedbackSheetAssignment);

  const handleReviewFeedback = (assignment: Assignment) => {
    setReviewAssignment(assignment);
  };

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

  const filteredAssignments = assignments.filter((assignment) => {
    if (filters.status && assignment.status !== filters.status) return false;
    if (filters.studentId && assignment.student_id !== filters.studentId) return false;
    if (filters.roomIds.length > 0 && !filters.roomIds.includes(assignment.room_id.toString())) return false;
    if (filters.specialtyId) {
      // Check if the room's specialty_id or specialty_ids matches the filter
      const roomSpecialtyIds = [assignment.room.specialty_id, ...(assignment.room.specialty_ids || [])].filter(Boolean);
      if (!roomSpecialtyIds.includes(filters.specialtyId)) return false;
    }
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

  const getRoomsForSpecialty = () => {
    if (!filters.specialtyId) {
      return rooms;
    }
    return rooms.filter(room => {
      const roomSpecialtyIds = [room.specialty_id, ...(room.specialty_ids || [])].filter(Boolean);
      return roomSpecialtyIds.includes(filters.specialtyId);
    });
  };

  const getStatusBadge = (status: string) => {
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
    return new Date(utcGuess.getTime() - offsetMs);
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
      hour12: false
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
      hour12: false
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

  if (loading) {
    return (
      <AdminLayout>
        <div className="flex h-full items-center justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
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
            <div className="grid grid-cols-1 gap-4 md:grid-cols-5">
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
                <label className="block text-sm font-medium text-gray-700">Room</label>
                <div className="mt-1">
                  <select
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
                <label className="block text-sm font-medium text-gray-700">Specialty</label>
                <select
                  value={filters.specialtyId}
                  onChange={(e) => setFilters({ ...filters, specialtyId: e.target.value, roomIds: [] })}
                  className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                >
                  <option value="">All Specialties</option>
                  {specialties.map(specialty => (
                    <option key={specialty.id} value={specialty.id}>
                      {specialty.name}
                    </option>
                  ))}
                </select>
              </div>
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
                {filteredAssignments.map((assignment) => (
                  <tr key={assignment.id}>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="text-sm font-medium text-gray-900">
                        {assignment.student.full_name}
                      </div>
                      <div className="text-sm text-gray-500">
                        Year {assignment.student.study_year}
                        {assignment.student.specialization_interest && ` • ${assignment.student.specialization_interest}`}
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
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      {assignment.nurse_feedback ? (
                        <div className="text-sm">
                          <div className="font-medium text-gray-900">
                            {(() => {
                              const score = classifyFeedbackScore(getOverallScore(assignment.nurse_feedback), 'legacy');
                              if (score.kind === 'legacy') {
                                return (
                                <>
                                  <div>{score.displayText}</div>
                                  <div className="mt-1 text-xs font-normal text-gray-500">{score.explanation}</div>
                                </>
                                );
                              }
                              const canonicalScores = [
                                typeof assignment.communication_score === 'number' ? `Communication: ${assignment.communication_score}/5` : null,
                                typeof assignment.mdm_score === 'number' ? `MDM: ${assignment.mdm_score}/5` : null,
                              ].filter((value): value is string => value !== null);
                              return canonicalScores.length > 0 ? canonicalScores.join(' · ') : score.displayText;
                            })()}
                          </div>
                          <div className="text-gray-500">
                            Feedback provided
                          </div>
                          {chatEvidenceLabel(assignment.id, 'div')}
                        </div>
                      ) : (
                        <span className="text-sm text-gray-500">
                          No feedback yet
                          {chatEvidenceLabel(assignment.id, 'span')}
                        </span>
                      )}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap">
                      <div className="ml-4 flex space-x-2">
                        {new Date(assignment.effective_date || '') > new Date() && (
                          <>
                            <button
                              onClick={() => {
                                // Format dates for the datetime-local input
                                const windowStart = assignment.window_start
                                  ? formatForDateTimeLocal(new Date(assignment.window_start), selectedTimezone)
                                  : '';
                                const windowEnd = assignment.window_end
                                  ? formatForDateTimeLocal(new Date(assignment.window_end), selectedTimezone)
                                  : '';

                                setEditingAssignment({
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
                              onClick={() => handleDelete(assignment.id)}
                              className="inline-flex items-center px-3 py-2 border border-red-300 shadow-sm text-sm leading-4 font-medium rounded-md text-red-700 bg-white hover:bg-red-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-red-500"
                            >
                              Delete
                            </button>
                          </>
                        )}
                        {['completed', 'bedside'].includes(assignment.status) && (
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
                                  onClick={() => handleDownloadFeedback(assignment)}
                                  className="inline-flex items-center px-3 py-2 border border-blue-300 shadow-sm text-sm leading-4 font-medium rounded-md text-blue-700 bg-white hover:bg-blue-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
                                >
                                  <Download className="w-4 h-4 mr-1" />
                                  Download feedback sheet
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleReviewFeedback(assignment)}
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
            <div className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-2xl sm:w-full sm:p-6">
              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Assign Case</h3>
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
                    <label className="block text-sm font-medium text-gray-700">Select Rooms ({selectedRooms.length} selected)</label>
                    <div className="mt-2 grid gap-4 md:grid-cols-2">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">Available Rooms</p>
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
                          {assignableRooms.map(room => {
                            const roomId = room.id.toString();
                            const hasOrdersConfig = validateRoomOrdersConfig(room);
                            const isSelected = selectedRooms.includes(roomId);
                            return (
                              <button
                                key={room.id}
                                type="button"
                                disabled={!hasOrdersConfig || isSelected}
                                onClick={() => setSelectedRooms([...selectedRooms, roomId])}
                                className={`w-full text-left px-4 py-2 hover:bg-gray-50 focus:outline-none ${
                                  isSelected ? 'bg-blue-50 text-blue-900' : 'text-gray-900'
                                } ${!hasOrdersConfig ? 'opacity-50 cursor-not-allowed' : ''}`}
                              >
                                <div className="font-medium">Room {room.room_number}</div>
                                <div className="text-sm text-gray-500">
                                  {room.difficulty_level || 'No difficulty set'}
                                  {!hasOrdersConfig && ' • No orders configured'}
                                </div>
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
                                    <div className="text-xs text-gray-500">{room?.difficulty_level || 'No difficulty set'}</div>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => moveSelectedRoom(roomId, 'up')}
                                      disabled={index === 0}
                                      className="inline-flex items-center rounded-md border border-gray-200 p-1 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                                    >
                                      <ArrowUp className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => moveSelectedRoom(roomId, 'down')}
                                      disabled={index === selectedRooms.length - 1}
                                      className="inline-flex items-center rounded-md border border-gray-200 p-1 text-gray-600 hover:bg-gray-50 disabled:opacity-50"
                                    >
                                      <ArrowDown className="h-4 w-4" />
                                    </button>
                                    <button
                                      type="button"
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
                              Year {student.study_year}
                              {student.specialization_interest && ` • ${student.specialization_interest}`}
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
                        <label className="block text-sm font-medium text-gray-700">Filter by School</label>
                        <select
                          value={bulkTargetSchoolId}
                          onChange={(e) => {
                            setBulkTargetSchoolId(e.target.value);
                            setSelectedBulkStudents([]);
                          }}
                          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        >
                          <option value="">All Schools</option>
                          {schools.map(school => (
                            <option key={school.id} value={school.id}>
                              {getSchoolDisplayName(school)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Specialty Filter */}
                      <div>
                        <label className="block text-sm font-medium text-gray-700">Filter by Specialty Interest</label>
                        <select
                          value={bulkTargetSpecialty}
                          onChange={(e) => {
                            setBulkTargetSpecialty(e.target.value);
                            setSelectedBulkStudents([]);
                          }}
                          className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                        >
                          <option value="">All Specialties</option>
                          {specialties.map(specialty => (
                            <option key={specialty.id} value={specialty.name}>
                              {specialty.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Student List */}
                      <div>
                        <label className="block text-sm font-medium text-gray-700">
                          Select Students ({selectedBulkStudents.length} selected)
                        </label>
                        <p className="mt-1 text-xs text-gray-500">
                          Showing students created within the last {ASSIGNABLE_STUDENT_LOOKBACK_MONTHS} months
                          (since {assignableStudentCutoff.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}).
                        </p>
                        <div className="mt-2 max-h-48 overflow-y-auto border border-gray-200 rounded-md">
                          {assignableStudents
                            .filter(student => {
                              if (bulkTargetSchoolId && student.school_id !== bulkTargetSchoolId) return false;
                              if (bulkTargetSpecialty && student.specialization_interest !== bulkTargetSpecialty) return false;
                              return true;
                            })
                            .map(student => (
                              <label
                                key={student.id}
                                className={`flex items-center px-4 py-2 hover:bg-gray-50 cursor-pointer ${
                                  selectedBulkStudents.includes(student.id) ? 'bg-blue-50' : ''
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={selectedBulkStudents.includes(student.id)}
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
                                    Year {student.study_year}
                                    {student.specialization_interest && ` • ${student.specialization_interest}`}
                                    {student.school_id && ` • ${schools.find(s => s.id === student.school_id)?.name || student.school_id}`}
                                  </div>
                                </div>
                              </label>
                            ))}
                          {assignableStudents.filter(student => {
                            if (bulkTargetSchoolId && student.school_id !== bulkTargetSchoolId) return false;
                            if (bulkTargetSpecialty && student.specialization_interest !== bulkTargetSpecialty) return false;
                            return true;
                          }).length === 0 && (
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
                    <label className="block text-sm font-medium text-gray-700">Timezone</label>
                    <select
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
                    <label className="block text-sm font-medium text-gray-700">Window Start <span className="text-red-500">*</span></label>
                    <input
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
                    <label className="block text-sm font-medium text-gray-700">Window End <span className="text-red-500">*</span></label>
                    <input
                      type="datetime-local"
                      value={windowEnd}
                      onChange={(e) => setWindowEnd(e.target.value)}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The latest time cases can become active. Minimum window length is {selectedRooms.length * 20} minutes for {selectedRooms.length} room{selectedRooms.length !== 1 ? 's' : ''} (first case within 20 min + 20 min spacing).
                    </p>
                    {windowEndUTCPreview && (
                      <p className="mt-2 text-sm text-blue-600">
                        <strong>Note:</strong> This will be saved as UTC: {windowEndUTCPreview}
                      </p>
                    )}
                  </div>
                </div>
              </div>
              <div className="mt-5 sm:mt-6 sm:grid sm:grid-cols-2 sm:gap-3 sm:grid-flow-row-dense">
                <button
                  type="button"
                  onClick={handleAssign}
                  disabled={createInFlight}
                  className="w-full inline-flex justify-center rounded-md border border-transparent shadow-sm px-4 py-2 bg-blue-600 text-base font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:col-start-2"
                >
                  {createInFlight ? 'Creating…' : (() => {
                    const studentCount = targetingMode === 'individual' ? 1 : selectedBulkStudents.length;
                    const totalAssignments = studentCount * selectedRooms.length;
                    return targetingMode === 'individual'
                      ? `Create ${totalAssignments} assignment${totalAssignments !== 1 ? 's' : ''}`
                      : `Create ${totalAssignments} assignment${totalAssignments !== 1 ? 's' : ''} for ${studentCount} student${studentCount !== 1 ? 's' : ''}`;
                  })()}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowAssignModal(false);
                    setSelectedStudent('');
                    setStudentSearch('');
                    setSelectedRooms([]);
                    setWindowStart('');
                    setWindowEnd('');
                    setTargetingMode('individual');
                    setBulkTargetSchoolId('');
                    setBulkTargetSpecialty('');
                    setSelectedBulkStudents([]);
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

      {/* Edit Assignment Modal */}
      {editingAssignment && (
        <div className="fixed z-10 inset-0 overflow-y-auto">
          <div className="flex items-end justify-center min-h-screen pt-4 px-4 pb-20 text-center sm:block sm:p-0">
            <div className="fixed inset-0 bg-gray-500 bg-opacity-75 transition-opacity"></div>
            <div className="inline-block align-bottom bg-white rounded-lg px-4 pt-5 pb-4 text-left overflow-hidden shadow-xl transform transition-all sm:my-8 sm:align-middle sm:max-w-lg sm:w-full sm:p-6">
              <div>
                <h3 className="text-lg font-medium text-gray-900 mb-4">Edit Assignment</h3>
                <div className="space-y-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700">Window Start <span className="text-red-500">*</span></label>
                    <input
                      type="datetime-local"
                      value={editingAssignment.window_start}
                      onChange={(e) => setEditingAssignment({
                        ...editingAssignment,
                        window_start: e.target.value
                      })}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The earliest time cases can become active. A new activation time will be randomly selected within the window.
                    </p>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700">Window End <span className="text-red-500">*</span></label>
                    <input
                      type="datetime-local"
                      value={editingAssignment.window_end}
                      onChange={(e) => setEditingAssignment({
                        ...editingAssignment,
                        window_end: e.target.value
                      })}
                      required
                      className="mt-1 block w-full rounded-md border-gray-300 shadow-sm focus:border-blue-500 focus:ring-blue-500"
                    />
                    <p className="mt-1 text-sm text-gray-500">
                      The latest time cases can become active. Minimum window is 20 minutes (first case within 20 min of window start).
                    </p>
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
                  onClick={handleEdit}
                  className="w-full inline-flex justify-center rounded-md border border-transparent shadow-sm px-4 py-2 bg-blue-600 text-base font-medium text-white hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 sm:col-start-2 sm:text-sm"
                >
                  Save Changes
                </button>
                <button
                  type="button"
                  onClick={() => setEditingAssignment(null)}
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
                        <div className="flex items-center mb-1">
                          <span className="text-xs font-medium">
                            {message.role === 'student' ? 'Student' : 'Nurse'}
                          </span>
                          <span className="text-xs ml-2 opacity-75">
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

      {showEvidenceModal && selectedAssignment && (
        <EvidenceAuditModal
          assignment={selectedAssignment}
          audit={evidenceAudit}
          loading={evidenceLoading}
          error={evidenceError}
          closeButtonRef={evidenceCloseButtonRef}
          onClose={() => {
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
                {analyticsReturnPath && <Link to={analyticsReturnPath} className="rounded-md border border-blue-200 bg-white px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50">Back to Analytics</Link>}
                <button type="button" onClick={() => { setReviewAssignment(null); clearAttemptLink(); }} className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">Close</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}

function EvidenceAuditModal({
  assignment,
  audit,
  loading,
  error,
  closeButtonRef,
  onClose,
}: {
  assignment: Assignment;
  audit: EvidenceAudit | null;
  loading: boolean;
  error: string | null;
  closeButtonRef: React.RefObject<HTMLButtonElement>;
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
                  {audit.events.length === 0 ? <p className="mt-2 text-sm text-amber-700">No case activity was captured.</p> : <div className="mt-2 space-y-2">{audit.events.map((event) => <div key={event.event_id} className={`rounded border p-3 text-sm ${event.ordering_ambiguous ? 'border-amber-200 bg-amber-50' : 'border-gray-100 bg-gray-50'}`}><div className="font-medium text-gray-900">{eventLabel(event)}</div><div className="text-xs text-gray-500">{event.occurred_at ? new Date(event.occurred_at).toLocaleString() : 'Time not recorded'}{event.timezone ? ` · ${event.timezone}` : ''}{event.ordering_ambiguous ? ' · Events share an uncertain order' : ''}</div><div className="mt-1 text-xs text-gray-500">{[event.actor?.role ? `By ${event.actor.role}` : null, event.channel ? `via ${event.channel}` : null].filter(Boolean).join(' · ')}</div><div className="mt-2 whitespace-pre-wrap text-gray-700">{eventContent(event) || 'No details recorded'}</div></div>)}</div>}
                </section>
              </>
            )}
          </div>
          <div className="mt-5 flex justify-end">{close}</div>
        </div>
      </div>
    </div>
  );
}

import { useState, useCallback, useEffect, useRef } from 'react';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Loader2, Edit, ChevronDown, ChevronUp, Trash2, Archive, RotateCcw, AlertTriangle } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import RoomEditor from '../components/RoomEditor';
import type { Database } from '../lib/database.types';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { canEditCaseContent, hasAdminAccess, isSuperAdmin } from '../lib/roles';
import { CaseReadOnlyNotice, ReadOnlyBadge } from '../components/admin/CaseReadOnlyNotice';
import { getRoomDisplayName, fetchSpecialtiesForRoom } from '../lib/roomHelpers';
import { getLearnerProgramLabel, type LearnerProgram } from '../lib/programTracks';
import { withTimeout } from '../lib/asyncTimeout';
import { describeCodeStatusConflict, resolveNewPatientCodeStatus, roomCaseTexts } from '../features/emr/lib/codeStatus';
import { clinicalTagKey, clinicalTagOptions, hasClinicalTag, roomClinicalTags, type ClinicalRoomTagRelation } from '../lib/clinicalRoomTags';
import { ClinicalTags } from '../components/ClinicalTags';
import ClinicalTopicFilter from '../components/admin/ClinicalTopicFilter';
import RoomClinicalTagsEditor from '../components/admin/RoomClinicalTagsEditor';

type Room = Database['public']['Tables']['rooms']['Row'] & ClinicalRoomTagRelation & {
  learner_program?: LearnerProgram | null;
  patients?: Database['public']['Tables']['patients']['Row'][] | null;
  patient?: Database['public']['Tables']['patients']['Row'] | null;
  specialties?: Database['public']['Tables']['specialties']['Row'][];
};

type RoomLifecycleAction = 'delete' | 'archive' | 'restore';

// The generated Supabase types do not yet include this migration's RPC.
const roomLifecycleClient = supabase as unknown as {
  rpc(
    name: 'manage_room_lifecycle',
    args: { p_room_id: number; p_action: RoomLifecycleAction },
  ): PromiseLike<{ data: string | null; error: unknown }>;
};

const lifecycleSuccess = {
  delete: 'deleted',
  archive: 'archived',
  restore: 'restored',
} as const;

const lifecycleFailure: Partial<Record<string, string>> = {
  not_found: 'This room no longer exists.',
  has_history: 'This room has learner activity (assignments, attempts, or feedback). Archive it to keep that history.',
  has_dependents: 'Other rooms, case blueprints, or shared chart records depend on this room. Archive it instead.',
  protected_practice_room: 'This room is used by a Learning Library practice launch.',
  // Returned only by the first lifecycle migration, before 20261209160000 is applied.
  active_assignments: 'This room has an open assignment (assigned, in progress, or bedside). Complete or remove it before archiving.',
};

const pluralize = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

// Open = anything not completed (assigned, in progress, bedside, or no status).
const countOpenAssignments = async (roomId: number): Promise<number | null> => {
  const { count, error } = await supabase
    .from('student_room_assignments')
    .select('id', { count: 'exact', head: true })
    .eq('room_id', roomId)
    .or('status.is.null,status.neq.completed');
  if (error) {
    console.error('Could not count open assignments', error);
    return null;
  }
  return count ?? 0;
};

const archiveConfirmation = (roomLabel: string, openAssignments: number | null) => {
  const openLine = openAssignments === null
    ? 'Could not count its open assignments.'
    : openAssignments === 0
      ? 'It has no open assignments.'
      : `It has ${pluralize(openAssignments, 'open assignment')} (assigned, in progress, or bedside). They will keep working and will not be closed.`;
  return `Archive ${roomLabel}? ${openLine} The room will stop accepting new assignments and test sessions. Its chart and existing assignments will be kept.`;
};

export default function RoomManagement() {
  const { user, profile, activeSchoolId } = useAuthStore();
  if (profile?.role === 'school_admin' && !profile.school_id) {
    return (
      <AdminLayout>
        <p role="alert" className="m-6 rounded-lg bg-red-50 p-4 text-red-800">
          Your account needs a school before you can view rooms.
        </p>
      </AdminLayout>
    );
  }

  // A change of school or viewer must discard the prior room list and editor.
  const scope = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id;
  return <RoomDirectory key={JSON.stringify([user?.id, profile?.role, scope])} />;
}

function RoomDirectory() {
  const { user, profile, activeSchoolId } = useAuthStore();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [isEditing, setIsEditing] = useState(false);
  const [selectedRoom, setSelectedRoom] = useState<Room | undefined>();
  const [expandedRooms, setExpandedRooms] = useState<Set<number>>(new Set());
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [patientOptions, setPatientOptions] = useState<Database['public']['Tables']['patients']['Row'][]>([]);
  const [selectedProgram, setSelectedProgram] = useState<LearnerProgram>('medical');
  const [tagsAvailable, setTagsAvailable] = useState(false);
  const [selectedClinicalTag, setSelectedClinicalTag] = useState('');
  const fetchRequestId = useRef(0);
  const lifecycleInFlight = useRef(false);
  const [isChangingLifecycle, setIsChangingLifecycle] = useState(false);
  const [lifecycleFeedback, setLifecycleFeedback] = useState<{ isError: boolean; message: string } | null>(null);
  const hasAdmin = hasAdminAccess(profile);
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  // Only Super Admin may change case content; everyone else views (and assigns from Assignments).
  const canEdit = canEditCaseContent(profile);

  const fetchRooms = useCallback(async (schoolId: string | null = scopedSchoolId) => {
    const requestId = ++fetchRequestId.current;
    setLoading(true);
    setLoadError(null);
    setRooms([]);
    setTagsAvailable(false);
    try {
      const loadDirectory = (includeTags: boolean) => {
        const directory = supabase.from('rooms');
        const builder = includeTags
          ? directory.select('*, patients:patients!patients_room_id_fkey (*), patient:patient_id (*), room_clinical_tags (labels)')
          : directory.select('*, patients:patients!patients_room_id_fkey (*), patient:patient_id (*)');
        let query = builder.order('room_number');
        if (schoolId) {
          query = query.or(`school_id.eq.${schoolId},available_school_ids.cs.{${schoolId}},available_school_ids.eq.{}`);
        }
        return withTimeout(query, 'rooms data load', 30000);
      };
      const initial = await loadDirectory(true);
      if (requestId !== fetchRequestId.current) return;
      // Optional metadata may not be deployed yet. Keep the *same* scope when falling back.
      const unavailable = !!initial.error && ['PGRST200', 'PGRST205', '42P01'].includes(initial.error.code)
        && initial.error.message.includes('room_clinical_tags');
      const { data, error } = unavailable ? await loadDirectory(false) : initial;
      if (requestId !== fetchRequestId.current) return;
      if (error) throw error;
      setTagsAvailable(!unavailable);

      // Fetch specialties for each room
      const roomsWithSpecialties = await withTimeout(Promise.all(
        (data || []).map(async (room) => ({
          ...room,
          specialties: await fetchSpecialtiesForRoom(room),
        }))
      ), 'room specialty load', 30000);

      if (requestId === fetchRequestId.current) setRooms(roomsWithSpecialties);
    } catch (error) {
      console.error('Error fetching rooms:', error);
      if (requestId === fetchRequestId.current) {
        setLoadError(error instanceof Error ? error.message : 'Unable to load rooms.');
      }
    } finally {
      if (requestId === fetchRequestId.current) setLoading(false);
    }
  }, [scopedSchoolId]);

  useEffect(() => {
    if (!user || !hasAdmin) {
      navigate('/dashboard');
      return;
    }

    setSelectedRoom(undefined);
    setIsEditing(false);
    setSelectedClinicalTag('');
    void fetchRooms(scopedSchoolId);
  }, [user, hasAdmin, navigate, scopedSchoolId, canEdit, fetchRooms]);

  const handleEditRoom = (room: Room) => {
    if (!canEdit) return;
    setSelectedRoom(room);
    setIsEditing(true);
  };

  const handleCreateRoom = () => {
    if (!canEdit) return;
    setSelectedRoom(undefined);
    setIsEditing(true);
  };

  const resolveRoomPatient = (room: Room) => room.patient ?? room.patients?.[0] ?? null;
  const programRooms = rooms.filter((room) => (room.learner_program === 'nursing' ? 'nursing' : 'medical') === selectedProgram);
  const clinicalTags = clinicalTagOptions(programRooms);
  const activeClinicalTag = tagsAvailable && clinicalTags.some((label) => clinicalTagKey(label) === selectedClinicalTag) ? selectedClinicalTag : '';
  const visibleRooms = programRooms.filter((room) => hasClinicalTag(room, activeClinicalTag));

  const saveClinicalTags = async (roomId: number, labels: string[], previous: string[]) => {
    if (!isSuperAdmin(profile)) throw new Error('Only Super Admin can change clinical tags.');
    const { data, error } = await withTimeout(supabase.rpc('save_room_clinical_tags', {
      p_room_id: roomId,
      p_labels: labels,
      p_expected_labels: previous,
    }), 'Saving clinical tags', 15000).catch(() => {
      throw new Error('Could not confirm the save. Your draft is here. Retry or reopen the room to check.');
    });
    if (error) throw new Error(error.message);
    if (!Array.isArray(data) || data.length !== labels.length || data.some((label, index) => label !== labels[index])) throw new Error('Could not verify the saved clinical tags. Reopen the room to check them.');
    const saved = data;
    setRooms((current) => current.map((room) => room.id === roomId
      ? { ...room, room_clinical_tags: { labels: saved } }
      : room));
    return saved;
  };

  const handleSave = () => {
    setIsEditing(false);
    fetchRooms();
  };

  const handleRoomPatch = (patch: Partial<Room>) => {
    if (!selectedRoom) return;
    setSelectedRoom((current) => current ? { ...current, ...patch } : current);
    setRooms((current) => current.map((item) => item.id === selectedRoom.id ? { ...item, ...patch } : item));
  };

  const handleRoomLifecycle = async (room: Room, action: RoomLifecycleAction) => {
    if (!isSuperAdmin(profile) || lifecycleInFlight.current) return;
    const roomLabel = `Room ${room.room_number}`;

    lifecycleInFlight.current = true;
    setIsChangingLifecycle(true);
    setLifecycleFeedback(null);
    try {
      const confirmation = action === 'archive'
        ? archiveConfirmation(roomLabel, await countOpenAssignments(room.id))
        : action === 'delete'
          ? `Permanently delete ${roomLabel}? Its room-only chart content (room notes, orders, labs, vitals, imaging, and MAR) will be deleted. The patient and the patient-level chart are kept. Rooms with learner activity can only be archived.`
          : `Restore ${roomLabel} to active lists?`;
      if (!window.confirm(confirmation)) return;

      const { data, error } = await roomLifecycleClient.rpc('manage_room_lifecycle', {
        p_room_id: room.id,
        p_action: action,
      });
      if (error) throw error;

      const expected = lifecycleSuccess[action];
      if (data === 'not_found') setRooms((current) => current.filter((item) => item.id !== room.id));
      if (data !== expected) {
        setLifecycleFeedback({ isError: true, message: lifecycleFailure[data ?? ''] ?? `Could not ${action} ${roomLabel}.` });
        return;
      }

      setRooms((current) => action === 'delete'
        ? current.filter((item) => item.id !== room.id)
        : current.map((item) => item.id === room.id ? { ...item, is_active: action === 'restore' } : item));
      setLifecycleFeedback({ isError: false, message: `${roomLabel} was ${expected}.` });
    } catch (error) {
      console.error('Room lifecycle action failed', error);
      setLifecycleFeedback({ isError: true, message: `Could not ${action} ${roomLabel}.` });
    } finally {
      lifecycleInFlight.current = false;
      setIsChangingLifecycle(false);
    }
  };

  const toggleRoomExpanded = (roomId: number) => {
    const newExpanded = new Set(expandedRooms);
    if (newExpanded.has(roomId)) {
      newExpanded.delete(roomId);
    } else {
      newExpanded.add(roomId);
    }
    setExpandedRooms(newExpanded);
  };

  const createPatientForRoom = async (room: Room, name?: string) => {
    if (!canEdit) return;
    const [firstName, ...rest] = (name || `Sim Patient ${room.room_number}`).trim().split(' ');
    const lastName = rest.join(' ') || 'Patient';
    const mrn = `ROOM-${room.room_number}-${Date.now()}`;
    // New simulated patient: Full Code unless the room's case text explicitly says otherwise (then left for review).
    const codeStatusDecision = resolveNewPatientCodeStatus({ caseTexts: roomCaseTexts(room) });

    const payload = {
      room_id: room.id,
      school_id: room.school_id,
      mrn,
      first_name: firstName || 'Patient',
      last_name: lastName,
      date_of_birth: '1990-01-01',
      gender: 'Other',
      admission_date: new Date().toISOString().slice(0, 10),
      service: room.objective || null,
      attending_physician: null,
      code_status: codeStatusDecision.codeStatus,
    };

    const { data, error } = await supabase.from('patients').insert([payload]).select().maybeSingle();
    if (error || !data) {
      console.error('Failed to create patient', error);
      alert('Failed to create patient for this room.');
    } else {
      await supabase.from('rooms').update({ patient_id: data.id }).eq('id', room.id);
      await fetchRooms();
      if (codeStatusDecision.reason === 'conflict') alert(describeCodeStatusConflict(codeStatusDecision.conflicts));
    }
  };

  useEffect(() => {
    const fetchPatients = async () => {
      if (!scopedSchoolId || !canEdit) {
        setPatientOptions([]);
        return;
      }
      try {
        const { data, error } = await supabase
          .from('patients')
          .select('*')
          .eq('school_id', scopedSchoolId)
          .is('deleted_at', null)
          .order('last_name')
          .order('first_name');
        if (error) throw error;
        setPatientOptions(data || []);
      } catch (err) {
        console.error('Failed to load selectable patients', err);
      }
    };
    void fetchPatients();
  }, [scopedSchoolId, canEdit]);

  const linkExistingPatient = async (room: Room, patientId: string) => {
    if (!canEdit || !patientId || !scopedSchoolId) return;
    const { error: patientError } = await supabase
      .from('patients')
      .update({ room_id: room.id })
      .eq('id', patientId)
      .eq('school_id', scopedSchoolId);
    const { error: roomError } = await supabase.from('rooms').update({ patient_id: patientId }).eq('id', room.id);
    if (patientError || roomError) {
      console.error('Failed to link patient', patientError || roomError);
      alert('Failed to link patient. Please verify the patient ID.');
    } else {
      await fetchRooms();
      setSelectedPatientId('');
    }
  };

  if (!hasAdmin) {
    return (
      <AdminLayout>
        <div className="flex h-full items-center justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      </AdminLayout>
    );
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
            <h2 className="font-semibold">Rooms could not be loaded</h2>
            <p className="mt-2">{loadError}</p>
            <p className="mt-2 text-red-700">Check the selected school scope and try again. No room data was changed.</p>
          </div>
        </div>
      </AdminLayout>
    );
  }

  if (isEditing && canEdit) {
    return (
      <AdminLayout>
        <div className="max-w-4xl mx-auto py-6 sm:px-6 lg:px-8">
          <div className="px-4 sm:px-0 mb-6">
            <h2 className="text-2xl font-bold text-gray-900">
              {selectedRoom ? 'Edit Room' : 'Create New Room'}
            </h2>
          </div>
          {selectedRoom && tagsAvailable && isSuperAdmin(profile) && (
            <RoomClinicalTagsEditor
              key={selectedRoom.id}
              labels={roomClinicalTags(selectedRoom)}
              suggestions={clinicalTagOptions(rooms)}
              onSave={(labels, previous) => saveClinicalTags(selectedRoom.id, labels, previous)}
            />
          )}
          <div className="bg-white shadow rounded-lg p-6">
            <RoomEditor
              room={selectedRoom}
              onSave={handleSave}
              onCancel={() => setIsEditing(false)}
              onRoomPatch={handleRoomPatch}
            />
          </div>
        </div>
      </AdminLayout>
    );
  }

  return (
    <AdminLayout>
      <div className="max-w-7xl mx-auto py-6 sm:px-6 lg:px-8">
        <div className="px-4 sm:px-0">
          <div className="sm:flex sm:items-center">
            <div className="sm:flex-auto">
              <h2 className="text-2xl font-bold text-gray-900">Patient Rooms</h2>
              <p className="mt-2 text-sm text-gray-700">
                A list of all patient rooms in the system. Click on a room to view more details.
              </p>
              {!canEdit && <CaseReadOnlyNotice className="mt-3" />}
            </div>
            <div className="mt-4 flex flex-col gap-3 sm:mt-0 sm:ml-16 sm:flex-row sm:items-center sm:gap-4">
              <SchoolScopeSelector className="sm:w-56" label="School scope" />
              {canEdit && (
              <button
                type="button"
                onClick={handleCreateRoom}
                className="inline-flex items-center justify-center rounded-md border border-transparent bg-blue-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2 sm:w-auto"
              >
                <Plus className="h-4 w-4 mr-2" />
                New Room
              </button>
              )}
            </div>
          </div>
        </div>

        {lifecycleFeedback && (
          <p
            role={lifecycleFeedback.isError ? 'alert' : 'status'}
            className={`mt-4 rounded-md px-4 py-2 text-sm ${lifecycleFeedback.isError ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800'}`}
          >
            {lifecycleFeedback.message}
          </p>
        )}

        <div className="mt-8 flex flex-col">
          <div className="mb-4 grid gap-3 md:grid-cols-2" role="tablist" aria-label="Room programs">
            {(['medical', 'nursing'] as const).map((program) => {
              const count = rooms.filter((room) => (room.learner_program === 'nursing' ? 'nursing' : 'medical') === program).length;
              const active = selectedProgram === program;
              return (
                <button
                  key={program}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSelectedProgram(program)}
                  className={`rounded-lg border p-4 text-left transition ${active ? 'border-blue-500 bg-blue-50 ring-1 ring-blue-500' : 'border-gray-200 bg-white hover:border-gray-300'}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-gray-900">{getLearnerProgramLabel(program)} Rooms</span>
                    <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700">{count}</span>
                  </div>
                  <p className="mt-1 text-sm text-gray-600">
                    {program === 'nursing' ? 'Separate track; no nursing cases have been authored yet.' : 'Current physician cases remain here unchanged.'}
                  </p>
                </button>
              );
            })}
          </div>
          {(!tagsAvailable || clinicalTags.length > 0) && (
            <div className="mb-4 w-full max-w-xs px-4 sm:px-0">
              {tagsAvailable ? (
                <ClinicalTopicFilter options={clinicalTags} value={activeClinicalTag} onChange={setSelectedClinicalTag} />
              ) : <p className="text-sm text-slate-600">Clinical tags are unavailable. Reload to check again.</p>}
            </div>
          )}
          <div className="-my-2 -mx-4 overflow-x-auto sm:-mx-6 lg:-mx-8">
            <div className="inline-block min-w-full py-2 align-middle md:px-6 lg:px-8">
              <div className="overflow-hidden shadow ring-1 ring-black ring-opacity-5 md:rounded-lg">
                <div className="bg-white">
                  <ul role="list" className="divide-y divide-gray-200">
                    {visibleRooms.map((room) => {
                      const linkedPatient = resolveRoomPatient(room);
                      return (
                        <li key={room.id} className="p-4">
                        <div className="w-full">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center">
                              <button
                                onClick={() => toggleRoomExpanded(room.id)}
                                className="mr-2 text-gray-400 hover:text-gray-600"
                              >
                                {expandedRooms.has(room.id) ? (
                                  <ChevronUp className="h-5 w-5" />
                                ) : (
                                  <ChevronDown className="h-5 w-5" />
                                )}
                              </button>
                              <div>
                                <h3 className="text-sm font-medium text-gray-900">
                                  Room {room.room_number}
                                </h3>
                          <div className="flex items-center space-x-2 mt-1">
                            <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-indigo-100 text-indigo-800">
                              {getLearnerProgramLabel(room.learner_program)}
                            </span>
                      {room.specialties && room.specialties.length > 0 && (
                        room.specialties.map((specialty) => (
                          <span key={specialty.id} className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-800">
                            {specialty.name}
                          </span>
                        ))
                      )}
                      {room.difficulty_level && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-800">
                          {room.difficulty_level}
                        </span>
                      )}
                      {room.is_active === false && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800">
                          Inactive
                        </span>
                      )}
                      {linkedPatient && (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800">
                          {linkedPatient.first_name} {linkedPatient.last_name}
                        </span>
                      )}
                                </div>
                                {tagsAvailable && <ClinicalTags labels={roomClinicalTags(room)} className="mt-2" />}
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              {room.patient_id && isSuperAdmin(profile) && (
                                <Link
                                  to={`/emr?roomId=${room.id}&tab=notes`}
                                  aria-label={`Open chart for room ${room.room_number}`}
                                  className="rounded-md px-2 py-1 text-sm font-medium text-blue-700 hover:bg-blue-50"
                                >
                                  Open chart
                                </Link>
                              )}
                              {canEdit ? (
                              <button
                                onClick={() => handleEditRoom(room)}
                                className="text-blue-600 hover:text-blue-900"
                                title="Edit room"
                              >
                                <Edit className="h-5 w-5" />
                              </button>
                              ) : (
                                <ReadOnlyBadge shared={!scopedSchoolId || room.school_id !== scopedSchoolId} />
                              )}
                              {isSuperAdmin(profile) && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleRoomLifecycle(room, room.is_active === false ? 'restore' : 'archive')}
                                    className="text-gray-600 hover:text-gray-900 disabled:opacity-50"
                                    title={room.is_active === false ? 'Restore room' : 'Archive room'}
                                    aria-label={`${room.is_active === false ? 'Restore' : 'Archive'} room ${room.room_number}`}
                                    disabled={isChangingLifecycle}
                                  >
                                    {room.is_active === false ? <RotateCcw className="h-5 w-5" /> : <Archive className="h-5 w-5" />}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleRoomLifecycle(room, 'delete')}
                                    className="text-red-600 hover:text-red-800 disabled:opacity-50"
                                    title="Delete room"
                                    aria-label={`Delete room ${room.room_number}`}
                                    disabled={isChangingLifecycle}
                                  >
                                    <Trash2 className="h-5 w-5" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>

                          {expandedRooms.has(room.id) && (
                            <div className="mt-4 pl-7 space-y-4">
                              <div>
                                <div className="flex items-center gap-2">
                                  <h4 className="text-xs font-medium text-gray-500 uppercase">Role</h4>
                                  {(!room.role || room.role.trim() === '') && (
                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-amber-100 text-amber-800">
                                      <AlertTriangle className="h-3 w-3" />
                                      No name set
                                    </span>
                                  )}
                                </div>
                                <p className="mt-1 text-sm text-gray-900">{getRoomDisplayName(room)}</p>
                              </div>
                              <div>
                                <h4 className="text-xs font-medium text-gray-500 uppercase">Objective</h4>
                                <p className="mt-1 text-sm text-gray-900">{room.objective}</p>
                              </div>
                          <div>
                            <h4 className="text-xs font-medium text-gray-500 uppercase">Context</h4>
                            <p className="mt-1 text-sm text-gray-900">{room.context}</p>
                          </div>
                          <div>
                            <h4 className="text-xs font-medium text-gray-500 uppercase">Style</h4>
                            <p className="mt-1 text-sm text-gray-900">{room.style}</p>
                          </div>
                          <div className="space-y-1">
                            <h4 className="text-xs font-medium text-gray-500 uppercase">EMR Patient</h4>
                            <div className="flex flex-wrap items-center gap-3">
                              {linkedPatient ? (
                                <span className="text-sm text-gray-900">
                                  {linkedPatient.first_name} {linkedPatient.last_name} (MRN: {linkedPatient.mrn})
                                </span>
                              ) : (
                                <span className="text-sm text-gray-500">No patient linked</span>
                              )}
                            </div>
                            {canEdit && (
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  const name = window.prompt('Patient name for this room?') || undefined;
                                  void createPatientForRoom(room, name);
                                }}
                                className="inline-flex items-center rounded-md border border-transparent bg-green-600 px-3 py-1.5 text-xs font-medium text-white shadow-sm hover:bg-green-700"
                              >
                                {linkedPatient ? 'Create new patient' : 'Create patient'}
                              </button>
                              <select
                                value={selectedPatientId}
                                onChange={(e) => setSelectedPatientId(e.target.value)}
                                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-700 shadow-sm"
                              >
                                <option value="">Link existing patient…</option>
                                {patientOptions.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.mrn} — {p.last_name}, {p.first_name}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                disabled={!selectedPatientId}
                                onClick={() => void linkExistingPatient(room, selectedPatientId)}
                                className="rounded-md border border-blue-600 px-3 py-1.5 text-xs font-medium text-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                Link selected patient
                              </button>
                            </div>
                            )}
                          </div>
                          {room.expected_diagnosis && (
                            <div>
                              <h4 className="text-xs font-medium text-gray-500 uppercase">Expected Diagnosis</h4>
                              <p className="mt-1 text-sm text-gray-900">{room.expected_diagnosis}</p>
                            </div>
                              )}
                              {room.expected_treatment && room.expected_treatment.length > 0 && (
                                <div>
                                  <h4 className="text-xs font-medium text-gray-500 uppercase">Expected Treatment Steps</h4>
                                  <ul className="mt-1 list-disc list-inside space-y-1">
                                    {room.expected_treatment.map((step, index) => (
                                      <li key={index} className="text-sm text-gray-900">{step}</li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </li>
                    );
                    })}
                    {visibleRooms.length === 0 && (
                      <li className="p-8 text-center">
                        <p className="font-medium text-gray-900">No {selectedProgram === 'nursing' ? 'nursing' : 'medical'} cases yet</p>
                        <p className="mt-1 text-sm text-gray-500">
                          {selectedProgram === 'nursing' ? 'Nurse Student Rooms is intentionally empty until a nursing case is authored.' : 'No rooms are available in this school scope.'}
                        </p>
                      </li>
                    )}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}

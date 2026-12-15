import React, { useState, useEffect } from 'react';
import { supabase } from '../lib/supabase';
import { Pencil, Trash2, Plus, Loader2 } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import RoomEditor from '../components/RoomEditor';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import type { Database } from '../lib/database.types';
import { useAuthStore } from '../stores/authStore';
import { canEditCaseContent, hasAdminAccess, isSuperAdmin } from '../lib/roles';
import { CaseReadOnlyNotice, ReadOnlyBadge } from '../components/admin/CaseReadOnlyNotice';
import { useNavigate } from 'react-router-dom';

type Room = Database['public']['Tables']['rooms']['Row'];

export default function AdminPage() {
  const { user, profile, activeSchoolId } = useAuthStore();
  const navigate = useNavigate();
  const [rooms, setRooms] = useState<Room[]>([]);
  const [loading, setLoading] = useState(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [isAdding, setIsAdding] = useState(false);
  const hasAdmin = hasAdminAccess(profile);
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  // Only Super Admin may change case content; other admins view only.
  const canEdit = canEditCaseContent(profile);

  useEffect(() => {
    if (!user || !hasAdmin) {
      navigate('/dashboard');
      return;
    }

    fetchRooms();
  }, [user, hasAdmin, navigate, scopedSchoolId]);

  const fetchRooms = async () => {
    setRoomsError(null);
    setLoading(true);
    try {
      let query = supabase
        .from('rooms')
        .select('*')
        .order('room_number');

      if (scopedSchoolId) {
        // Filter to show rooms where:
        // 1. school_id matches scoped school, OR
        // 2. available_school_ids contains scoped school, OR
        // 3. available_school_ids is empty array (all schools)
        query = query.or(`school_id.eq.${scopedSchoolId},available_school_ids.cs.{${scopedSchoolId}},available_school_ids.cs.{}`);
      }

      const { data, error } = await query;

      if (error) throw error;
      setRooms(data || []);
    } catch (error) {
      console.error('Error fetching rooms:', error);
      setRoomsError(error instanceof Error ? error.message : 'Unable to load rooms. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number, roomNumber: string) => {
    if (!canEdit) return;
    if (!confirm(`Are you sure you want to delete room ${roomNumber}? This will remove assignments and unlink any patient.`)) return;

    try {
      const { error: assignmentError } = await supabase
        .from('student_room_assignments')
        .delete()
        .eq('room_id', id);
      if (assignmentError) throw assignmentError;
      await supabase.from('patients').update({ room_id: null }).eq('room_id', id);
      await supabase.from('rooms').update({ patient_id: null }).eq('id', id);
      const { error } = await supabase
        .from('rooms')
        .delete()
        .eq('id', id);

      if (error) throw error;
      await fetchRooms();
    } catch (error) {
      console.error('Error deleting room:', error);
    }
  };

  const handleSave = async () => {
    setEditingRoom(null);
    setIsAdding(false);
    await fetchRooms();
  };

  if (!hasAdmin) {
    return (
      <AdminLayout>
        <div className="flex h-full items-center justify-center py-24">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        </div>

        {roomsError && (
          <div role="alert" className="mb-6 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {roomsError}
          </div>
        )}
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

  return (
    <AdminLayout>
      <div className="container mx-auto px-4 py-8">
        <div className="flex justify-between items-center mb-6">
          <h1 className="text-2xl font-bold">Room Management</h1>
          <div className="flex items-center gap-4">
            <SchoolScopeSelector className="w-56" label="School scope" />
            {canEdit && (
            <button
              onClick={() => setIsAdding(true)}
              className="px-4 py-2 text-white bg-blue-600 rounded-md hover:bg-blue-700 flex items-center"
            >
              <Plus className="w-5 h-5 mr-1" />
              Add Room
            </button>
            )}
          </div>
        </div>

        {!canEdit && <CaseReadOnlyNotice className="mb-6" />}

        {isAdding && canEdit && (
          <div className="mb-8 bg-white shadow rounded-lg p-6">
            <h2 className="text-xl font-semibold mb-4">Create New Room</h2>
            <RoomEditor
              onSave={handleSave}
              onCancel={() => setIsAdding(false)}
            />
          </div>
        )}

        <div className="space-y-6">
          {rooms.length === 0 && !roomsError && (
            <div className="rounded-lg border border-dashed border-gray-300 bg-gray-50 px-6 py-10 text-center text-sm text-gray-600">
              No rooms are available for the selected school scope.
            </div>
          )}
          {rooms.map((room) => (
            <div key={room.id} className="bg-white rounded-lg shadow p-6">
              {canEdit && editingRoom?.id === room.id ? (
                <div>
                  <h2 className="text-xl font-semibold mb-4">Edit Room {room.room_number}</h2>
                  <RoomEditor
                    room={editingRoom}
                    onSave={handleSave}
                    onCancel={() => setEditingRoom(null)}
                  />
                </div>
              ) : (
                <div>
                  <div className="flex justify-between items-start mb-4">
                    <h2 className="text-xl font-semibold">Room {room.room_number}</h2>
                    {canEdit ? (
                    <div className="flex space-x-2">
                      <button
                        onClick={() => setEditingRoom(room)}
                        title="Edit room"
                        className="p-2 text-gray-600 hover:text-blue-600"
                      >
                        <Pencil className="w-5 h-5" />
                      </button>
                      <button
                        onClick={() => handleDelete(room.id, room.room_number)}
                        className="p-2 text-gray-600 hover:text-red-600"
                        title="Delete room"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </div>
                    ) : (
                      <ReadOnlyBadge shared={!scopedSchoolId || room.school_id !== scopedSchoolId} />
                    )}
                  </div>
                  <div className="space-y-4">
                    <div>
                      <h3 className="text-sm font-medium text-gray-500">Role</h3>
                      <p className="mt-1 text-sm text-gray-900">{room.role}</p>
                    </div>
                    <div>
                      <h3 className="text-sm font-medium text-gray-500">Objective</h3>
                      <p className="mt-1 text-sm text-gray-900">{room.objective}</p>
                    </div>
                    <div>
                      <h3 className="text-sm font-medium text-gray-500">Context</h3>
                      <p className="mt-1 text-sm text-gray-900">{room.context}</p>
                    </div>
                    <div>
                      <h3 className="text-sm font-medium text-gray-500">Style</h3>
                      <p className="mt-1 text-sm text-gray-900">{room.style}</p>
                    </div>
                    {room.pdf_url && (
                      <div>
                        <h3 className="text-sm font-medium text-gray-500">PDF Document</h3>
                        <a
                          href={room.pdf_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 text-sm text-blue-600 hover:text-blue-800"
                        >
                          View PDF
                        </a>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    </AdminLayout>
  );
}

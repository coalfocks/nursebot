/** Released learner stage/attempt selection only. Never creates an attempt. */
export interface LearnerStageAttempt {
  id: string;
  room_id: number;
  student_id?: string;
  school_id?: string | null;
  status: string | null;
  is_sandbox?: boolean | null;
  created_at?: string | null;
  effective_date?: string | null;
}
export interface LearnerStageOptions {
  sandboxOnly?: boolean;
  schoolId?: string | null;
  pinnedAssignmentId?: string | null;
  now?: number;
}
export function releasedStageAttempts<T extends LearnerStageAttempt>(rows: T[], options: LearnerStageOptions = {}): T[] {
  const now = options.now ?? Date.now();
  const isReleased = (row: T) => {
    if (!row.effective_date) return true; // Matches My Cases: NULL is released now.
    const at = Date.parse(row.effective_date);
    return Number.isFinite(at) && at <= now;
  };
  const eligible = rows.filter(row => {
    if (!['assigned', 'in_progress', 'bedside', 'completed'].includes(row.status ?? '')) return false;
    if (options.sandboxOnly && row.is_sandbox !== true) return false;
    if (options.schoolId && row.school_id !== options.schoolId) return false;
    return true;
  }).sort((a, b) => (Date.parse(b.created_at ?? '') || 0) - (Date.parse(a.created_at ?? '') || 0) || b.id.localeCompare(a.id));
  const released = eligible.filter(isReleased);
  const byRoom = new Map<number, T>();
  for (const row of options.sandboxOnly ? eligible : released) if (!byRoom.has(row.room_id)) byRoom.set(row.room_id, row);
  for (const [room, row] of byRoom) if (!isReleased(row)) byRoom.delete(room);
  // An explicit historical/completed link is pinned; otherwise use the latest
  // sandbox attempt exactly like Test Rooms, NOT an older MAR-versioned one.
  const pinned = released.find(row => row.id === options.pinnedAssignmentId);
  if (pinned) byRoom.set(pinned.room_id, pinned);
  return [...byRoom.values()];
}

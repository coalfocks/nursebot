import type { PendingAssignmentRow } from './assignmentCreation';

// Keep the original time slots and all unrelated cases exactly where they were.
const ids = ['39','40','41'];
export function stageOrder(rooms: string[]) {
  if (!ids.every(id => rooms.includes(id))) return [...rooms];
  let next = 0;
  return rooms.map(id => ids.includes(id) ? ids[next++] : id);
}

// Only assignments created together in this request may form a sequence.
export function ld05Groups(rows: Pick<PendingAssignmentRow,'id'|'student_id'|'school_id'|'room_id'>[]) {
  const groups = new Map<string, Map<number,string>>();
  for (const row of rows) {
    if (!ids.includes(String(row.room_id))) continue;
    const key = JSON.stringify([row.student_id,row.school_id]);
    const group = groups.get(key) ?? new Map<number,string>();
    group.set(row.room_id,group.has(row.room_id) ? '' : row.id);
    groups.set(key,group);
  }
  return Array.from(groups.values()).flatMap(group => {
    const a=group.get(39), b=group.get(40), c=group.get(41);
    return a && b && c ? [{a,b,c}] : [];
  });
}

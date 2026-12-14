import { supabase } from './supabase';

/**
 * Admin > Patients list rows, as returned by the server-side RPC
 * public.admin_list_school_patients (school scope is derived from the caller's
 * profile on the server; a school admin cannot widen it by passing another id).
 */
export type AdminPatientAccess = 'owned' | 'shared' | 'all';

export interface AdminPatientRow {
  id: string;
  first_name: string;
  last_name: string;
  mrn: string;
  date_of_birth: string | null;
  gender: string;
  allergies: string[] | null;
  school_id: string | null;
  access: AdminPatientAccess;
  editable: boolean;
  default_all_schools: boolean;
  room_labels: string[];
}

export const ADMIN_PATIENTS_RPC = 'admin_list_school_patients';

type RpcResult = { data: unknown; error: { message?: string; code?: string } | null };
type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult> };

const ACCESS = new Set<AdminPatientAccess>(['owned', 'shared', 'all']);

export class AdminPatientsError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
    this.name = 'AdminPatientsError';
  }
}

const normalizeRow = (raw: unknown): AdminPatientRow => {
  const r = (raw ?? {}) as Record<string, unknown>;
  const access = ACCESS.has(r.access as AdminPatientAccess) ? (r.access as AdminPatientAccess) : 'shared';
  const labels = Array.isArray(r.room_labels) ? r.room_labels.filter((l): l is string => typeof l === 'string') : [];
  return {
    id: String(r.id ?? ''),
    first_name: String(r.first_name ?? ''),
    last_name: String(r.last_name ?? ''),
    mrn: String(r.mrn ?? ''),
    date_of_birth: typeof r.date_of_birth === 'string' ? r.date_of_birth : null,
    gender: String(r.gender ?? ''),
    allergies: Array.isArray(r.allergies) ? (r.allergies as string[]) : null,
    school_id: typeof r.school_id === 'string' ? r.school_id : null,
    access,
    // Fail closed: a shared row is never editable even if a malformed payload says so.
    editable: access !== 'shared' && r.editable === true,
    default_all_schools: r.default_all_schools === true,
    room_labels: labels,
  };
};

export async function fetchAdminPatients(schoolId: string | null, client: RpcClient = supabase as unknown as RpcClient) {
  const { data, error } = await client.rpc(ADMIN_PATIENTS_RPC, { p_school_id: schoolId });
  if (error) throw new AdminPatientsError(error.message ?? 'Failed to load patients.', error.code ?? null);
  if (!Array.isArray(data)) throw new AdminPatientsError('Unexpected patients response.', null);
  return data.map(normalizeRow);
}

const STAGE = /^(.*\S)\s+([A-Z])$/;

/**
 * Formats a chart's room labels so stage rooms sharing one chart stay together:
 * ["L&D 04 A", "L&D 04 B", "L&D 04 C", "101"] -> ["101", "L&D 04 A/B/C"].
 */
export function formatRoomLabels(labels: readonly string[]): string[] {
  const groups = new Map<string, string[]>();
  const order: string[] = [];
  const sorted = Array.from(new Set(labels.map((l) => l.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  for (const label of sorted) {
    const m = label.match(STAGE);
    const key = m ? m[1] : label;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    if (m) groups.get(key)!.push(m[2]);
  }
  return order.map((key) => {
    const stages = groups.get(key)!;
    return stages.length ? `${key} ${stages.join('/')}` : key;
  });
}

export const SHARED_READ_ONLY_TOOLTIP =
  'Shared default case from a room available to this school. Read-only here: edit it from the owning school.';

export function sharingBadge(row: Pick<AdminPatientRow, 'access' | 'default_all_schools'>): string | null {
  if (row.access !== 'shared') return null;
  return row.default_all_schools ? 'Default · All schools' : 'Shared room';
}

/** Monotonic request sequencing: only the latest request may update state. */
export function createRequestSequencer() {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (token: number) => token === current,
    invalidate: () => {
      current += 1;
    },
  };
}

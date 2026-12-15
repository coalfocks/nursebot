import { useCallback, useEffect, useMemo, useRef } from 'react';
import { isSchoolAdmin, isStudent, isSuperAdmin, isTestUser } from '../../../lib/roles';
import type { Profile } from '../../../lib/roles';
import type { MedicalOrder } from './types';

/**
 * The single order write decision for the EMR Orders tab (manual buttons/forms AND automatic actions such as
 * stale-lab recovery, lab generation and imaging generation).
 *
 * Allowed:
 *  - Super Admin authoring case-level orders (baseline view, no learner attempt), as before.
 *  - A learner or test user on their OWN, verified, ACTIVE attempt (assignment status assigned/in_progress/bedside,
 *    read back with student_id = the signed-in user; see EmrDashboard's attempt resolution).
 * Refused:
 *  - school admins (owning school or not): they review and grade, they never change orders;
 *  - a chart opened read-only;
 *  - an attempt that is missing, still loading, unverified or ambiguous;
 *  - a completed (or otherwise not writable) attempt.
 *
 * Client-side only. The server-side gaps are listed in the PR body (orders/labs RLS is not role-scoped yet).
 */
export type OrderAttemptState = 'none' | 'unresolved' | 'active' | 'read_only';

export type OrderReadOnlyReason = 'school_admin' | 'read_only_view' | 'attempt_unresolved' | 'attempt_read_only' | 'role';

export type OrderWriteAccess =
  | { allowed: true; mode: 'author' | 'attempt'; assignmentId: string | null; patientId: string; roomId: number | null }
  | { allowed: false; reason: OrderReadOnlyReason; assignmentId: string | null; patientId: string; roomId: number | null };

export const ORDER_READ_ONLY_MESSAGES: Record<OrderReadOnlyReason, string> = {
  school_admin:
    'Orders are read-only for school admins. You can review this chart and grade the assignment, but you cannot place, complete, discontinue or retry orders.',
  read_only_view: 'Orders are read-only in this view.',
  attempt_unresolved: 'Orders are read-only until your assignment for this chart is confirmed.',
  attempt_read_only: 'Orders are read-only because this assignment is completed.',
  role: 'Orders are read-only for your account.',
};

export const WRITABLE_ATTEMPT_STATUSES: ReadonlySet<string> = new Set(['assigned', 'in_progress', 'bedside']);

/** Attempt state from EmrDashboard's verified assignment read (status is only set for the signed-in owner's attempt). */
export function resolveOrderAttemptState(input: {
  assignmentId: string | null | undefined;
  statusKey: string | null | undefined;
  status: string | null | undefined;
}): OrderAttemptState {
  if (!input.assignmentId) return 'none';
  if (input.statusKey !== input.assignmentId || !input.status) return 'unresolved';
  return WRITABLE_ATTEMPT_STATUSES.has(input.status) ? 'active' : 'read_only';
}

export function decideOrderWriteAccess(input: {
  profile: Profile | null | undefined;
  forceBaseline: boolean;
  assignmentId: string | null | undefined;
  attempt: OrderAttemptState;
  patientId: string;
  roomId: number | null | undefined;
  readOnlyView?: boolean;
}): OrderWriteAccess {
  const base = { assignmentId: input.assignmentId ?? null, patientId: input.patientId, roomId: input.roomId ?? null };
  const deny = (reason: OrderReadOnlyReason): OrderWriteAccess => ({ allowed: false, reason, ...base });
  if (isSchoolAdmin(input.profile)) return deny('school_admin');
  if (input.readOnlyView) return deny('read_only_view');
  if (isSuperAdmin(input.profile)) {
    return input.forceBaseline && !input.assignmentId ? { allowed: true, mode: 'author', ...base } : deny('read_only_view');
  }
  if (isStudent(input.profile) || isTestUser(input.profile)) {
    if (input.forceBaseline) return deny('read_only_view');
    if (input.attempt === 'active' && input.assignmentId) return { allowed: true, mode: 'attempt', ...base };
    return deny(input.attempt === 'read_only' ? 'attempt_read_only' : 'attempt_unresolved');
  }
  return deny('role');
}

export type OrderWriteRefusal = OrderReadOnlyReason | 'wrong_patient' | 'wrong_attempt' | 'wrong_stage' | 'stale';

type OrderTarget = Pick<MedicalOrder, 'patientId' | 'assignmentId' | 'roomId'>;

/**
 * May this access write THIS order row (status change, retry, lab/imaging generation for it, or insert of a new one)?
 * An attempt writer only touches rows of its own attempt and stage; an author only touches case-level rows.
 */
export function checkOrderWriteTarget(access: OrderWriteAccess, order: OrderTarget): OrderWriteRefusal | null {
  if (!access.allowed) return access.reason;
  if (order.patientId !== access.patientId) return 'wrong_patient';
  if (access.mode === 'attempt') {
    if ((order.assignmentId ?? null) !== access.assignmentId) return 'wrong_attempt';
    if (order.roomId != null && order.roomId !== access.roomId) return 'wrong_stage';
    return null;
  }
  return order.assignmentId ? 'wrong_attempt' : null;
}

export const ORDER_WRITE_REFUSED: unique symbol = Symbol('ORDER_WRITE_REFUSED');

export type OrderWriteToken = { key: string; generation: number };

/**
 * Ties every order write (manual or automatic) to the identity it started under: account, role, school, patient,
 * stage, attempt and the access decision. A write runs only while that identity is still current and the decision
 * still allows it; after a chart/attempt/account switch, a decision change or unmount, in-flight work (retries,
 * lab generation steps, imaging generation) is dropped before its next network call.
 */
export function useOrderWriteGate(access: OrderWriteAccess, identity: ReadonlyArray<string | number | null | undefined>) {
  const key = JSON.stringify([...identity, access.allowed, access.allowed ? access.mode : access.reason]);
  const state = useRef({ key, generation: 0, access, disposed: false });
  if (state.current.key !== key) {
    state.current.key = key;
    state.current.generation += 1;
  }
  state.current.access = access; // during render: a late response before effects run already sees the new identity
  useEffect(() => {
    const current = state.current;
    current.disposed = false;
    return () => {
      current.disposed = true;
      current.generation += 1;
    };
  }, []);

  const isCurrent = useCallback(
    (token: OrderWriteToken) =>
      !state.current.disposed && state.current.access.allowed && token.key === state.current.key && token.generation === state.current.generation,
    [],
  );
  /** Start a write for `order` (an existing row, or a new one to insert). Refused = no token, nothing is sent. */
  const begin = useCallback((order: OrderTarget): { token: OrderWriteToken } | { refused: OrderWriteRefusal } => {
    const refusal = state.current.disposed ? 'stale' : checkOrderWriteTarget(state.current.access, order);
    if (refusal) return { refused: refusal };
    return { token: { key: state.current.key, generation: state.current.generation } };
  }, []);
  /** Run one network write under `token`; returns ORDER_WRITE_REFUSED (without calling `fn`) if the identity moved on. */
  const write = useCallback(
    async <T>(token: OrderWriteToken, fn: () => Promise<T>): Promise<T | typeof ORDER_WRITE_REFUSED> =>
      isCurrent(token) ? fn() : ORDER_WRITE_REFUSED,
    [isCurrent],
  );
  return useMemo(() => ({ begin, write, isCurrent }), [begin, write, isCurrent]);
}

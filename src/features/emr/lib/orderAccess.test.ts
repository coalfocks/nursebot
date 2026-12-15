import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import {
  ORDER_WRITE_REFUSED,
  checkOrderWriteTarget,
  decideOrderWriteAccess,
  resolveOrderAttemptState,
  useOrderWriteGate,
} from './orderAccess';
import type { OrderAttemptState, OrderWriteAccess } from './orderAccess';

// Synthetic roles only.
const p = (role: string, school_id: string | null = 'syn-school-a') => ({ id: `syn-${role}`, role, school_id }) as never;
const decide = (role: string, over: { forceBaseline?: boolean; assignmentId?: string; attempt?: OrderAttemptState; readOnlyView?: boolean } = {}) =>
  decideOrderWriteAccess({ profile: p(role), forceBaseline: role === 'super_admin', attempt: 'none' as OrderAttemptState, assignmentId: undefined as string | undefined, patientId: 'pt', roomId: 201, ...over });

describe('decideOrderWriteAccess', () => {
  it('school admins never write, with or without an attempt, owning school or not', () => {
    for (const attempt of ['none', 'unresolved', 'active', 'read_only'] as const) {
      expect(decideOrderWriteAccess({ profile: p('school_admin', 'a'), forceBaseline: false, assignmentId: 'asg', attempt, patientId: 'pt', roomId: 201 })).toMatchObject({ allowed: false, reason: 'school_admin' });
      expect(decideOrderWriteAccess({ profile: p('school_admin', 'b'), forceBaseline: false, assignmentId: undefined, attempt, patientId: 'pt', roomId: 201 })).toMatchObject({ allowed: false, reason: 'school_admin' });
    }
  });
  it('Super Admin authors case-level orders only (baseline, no attempt)', () => {
    expect(decide('super_admin')).toMatchObject({ allowed: true, mode: 'author', assignmentId: null });
    expect(decide('super_admin', { assignmentId: 'asg' })).toMatchObject({ allowed: false });
    expect(decide('super_admin', { readOnlyView: true })).toMatchObject({ allowed: false, reason: 'read_only_view' });
  });
  it.each(['student', 'test_user'])('%s writes only on a verified ACTIVE attempt', (role) => {
    expect(decide(role, { assignmentId: 'asg', attempt: 'active' })).toMatchObject({ allowed: true, mode: 'attempt', assignmentId: 'asg' });
    expect(decide(role, { assignmentId: 'asg', attempt: 'read_only' })).toMatchObject({ allowed: false, reason: 'attempt_read_only' });
    expect(decide(role, { assignmentId: 'asg', attempt: 'unresolved' })).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
    expect(decide(role, { attempt: 'active' })).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
    expect(decide(role, { assignmentId: 'asg', attempt: 'active', readOnlyView: true })).toMatchObject({ allowed: false });
  });
  it('unknown / missing role is refused', () => {
    expect(decideOrderWriteAccess({ profile: null, forceBaseline: false, assignmentId: 'asg', attempt: 'active', patientId: 'pt', roomId: 1 })).toMatchObject({ allowed: false, reason: 'role' });
  });
});

describe('resolveOrderAttemptState', () => {
  it('requires the status read for THIS attempt', () => {
    expect(resolveOrderAttemptState({ assignmentId: undefined, statusKey: null, status: null })).toBe('none');
    expect(resolveOrderAttemptState({ assignmentId: 'a', statusKey: null, status: null })).toBe('unresolved');
    expect(resolveOrderAttemptState({ assignmentId: 'a', statusKey: 'other', status: 'in_progress' })).toBe('unresolved');
    expect(resolveOrderAttemptState({ assignmentId: 'a', statusKey: 'a', status: null })).toBe('unresolved');
    expect(resolveOrderAttemptState({ assignmentId: 'a', statusKey: 'a', status: 'in_progress' })).toBe('active');
    expect(resolveOrderAttemptState({ assignmentId: 'a', statusKey: 'a', status: 'completed' })).toBe('read_only');
  });
});

describe('checkOrderWriteTarget', () => {
  const learner = decide('student', { assignmentId: 'asg', attempt: 'active' });
  const author = decide('super_admin');
  it('attempt writer: own attempt + patient + stage only', () => {
    expect(checkOrderWriteTarget(learner, { patientId: 'pt', assignmentId: 'asg', roomId: 201 })).toBeNull();
    expect(checkOrderWriteTarget(learner, { patientId: 'pt', assignmentId: 'other', roomId: 201 })).toBe('wrong_attempt');
    expect(checkOrderWriteTarget(learner, { patientId: 'pt', assignmentId: null, roomId: null })).toBe('wrong_attempt');
    expect(checkOrderWriteTarget(learner, { patientId: 'other', assignmentId: 'asg', roomId: 201 })).toBe('wrong_patient');
    expect(checkOrderWriteTarget(learner, { patientId: 'pt', assignmentId: 'asg', roomId: 205 })).toBe('wrong_stage');
  });
  it('author: case-level rows only', () => {
    expect(checkOrderWriteTarget(author, { patientId: 'pt', assignmentId: null, roomId: null })).toBeNull();
    expect(checkOrderWriteTarget(author, { patientId: 'pt', assignmentId: 'asg', roomId: 201 })).toBe('wrong_attempt');
  });
  it('refused access refuses every row', () => {
    expect(checkOrderWriteTarget(decide('school_admin'), { patientId: 'pt', assignmentId: null, roomId: null })).toBe('school_admin');
  });
});

describe('useOrderWriteGate (forced calls)', () => {
  const run = (access: OrderWriteAccess, id: Array<string | number>) => renderHook(({ a, i }) => useOrderWriteGate(a, i), { initialProps: { a: access, i: id } });

  it('school admin: begin() refuses and nothing is sent', async () => {
    const { result } = run(decide('school_admin'), ['acct', 'pt']);
    expect(result.current.begin({ patientId: 'pt', assignmentId: null, roomId: null })).toEqual({ refused: 'school_admin' });
    const fn = vi.fn(async () => 'sent');
    expect(await result.current.write({ key: 'forged', generation: 0 }, fn)).toBe(ORDER_WRITE_REFUSED);
    expect(fn).not.toHaveBeenCalled();
  });

  it('a token from the previous identity (account/patient/stage/attempt) or decision is refused; unmount refuses', async () => {
    const learner = decide('student', { assignmentId: 'asg', attempt: 'active' });
    const view = run(learner, ['acct', 'pt', 201, 'asg']);
    const started = view.result.current.begin({ patientId: 'pt', assignmentId: 'asg', roomId: 201 });
    if (!('token' in started)) throw new Error('expected token');
    const fn = vi.fn(async () => 'sent');
    expect(await view.result.current.write(started.token, fn)).toBe('sent');
    view.rerender({ a: { ...learner, assignmentId: 'asg-2' }, i: ['acct', 'pt', 201, 'asg-2'] });
    expect(await view.result.current.write(started.token, fn)).toBe(ORDER_WRITE_REFUSED);
    view.rerender({ a: learner, i: ['acct', 'pt', 201, 'asg'] }); // A -> B -> A: still a new identity
    expect(await view.result.current.write(started.token, fn)).toBe(ORDER_WRITE_REFUSED);
    const again = view.result.current.begin({ patientId: 'pt', assignmentId: 'asg', roomId: 201 });
    if (!('token' in again)) throw new Error('expected token');
    view.rerender({ a: decide('student', { assignmentId: 'asg', attempt: 'read_only' }), i: ['acct', 'pt', 201, 'asg'] });
    expect(await view.result.current.write(again.token, fn)).toBe(ORDER_WRITE_REFUSED);
    view.unmount();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

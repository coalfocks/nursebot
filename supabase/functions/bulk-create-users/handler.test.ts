import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createBulkUserHandler } from './handler';

const school = { id: 'school-1', name: 'Test Medical School', display_name: 'Test SOM', slug: 'test-med', enabled_programs: ['medical'] };
const actor = { role: 'school_admin', school_id: school.id };
const resolveActor = vi.fn();
const loadSchools = vi.fn();
const create = vi.fn();
const handler = createBulkUserHandler({ resolveActor, loadSchools, create });

const student = {
  school: 'Test SOM', name: 'Fictional Learner', email: 'learner@example.test',
  password: 'SyntheticOnly', specialty: 'Obgyn',
};

function request(users: unknown[], token?: string, extra: Record<string, unknown> = {}) {
  return new Request('https://example.test/functions/v1/bulk-create-users', {
    method: 'POST',
    ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
    body: JSON.stringify({ users, schoolId: school.id, ...extra }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  resolveActor.mockResolvedValue(actor);
  loadSchools.mockResolvedValue([school]);
  create.mockResolvedValue({ success: true });
});

describe('student intake authorization and reconciliation', () => {
  it('checks caller role before looking up any school or asking to create users', async () => {
    expect((await handler(request([student]))).status).toBe(401);
    resolveActor.mockResolvedValueOnce({ role: 'student', school_id: school.id });
    expect((await handler(request([student], 'mock-student-token'))).status).toBe(403);
    expect(loadSchools).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects a school outside the educator’s scope and rejects mixed-school rows before creating anything', async () => {
    expect((await handler(request([student], 'mock-admin-token', { schoolId: 'other' }))).status).toBe(403);
    expect((await handler(request([student, { ...student, school: 'Another School' }], 'mock-admin-token'))).status).toBe(400);
    expect(create).not.toHaveBeenCalled();
  });

  it('uses the selected school and normalizes the specialty with Medical as the default', async () => {
    const response = await handler(request([student], 'mock-admin-token'));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ summary: { success: 1, failed: 0 } });
    expect(create).toHaveBeenCalledExactlyOnceWith({ ...student, school: school.name, specialty: 'OB/GYN' }, school, 'medical');
  });

  it('keeps same-school CSV requests from an older frontend usable', async () => {
    const response = await handler(request([{ ...student, specialty: ' EM ' }], 'mock-admin-token', { schoolId: undefined }));
    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledExactlyOnceWith({ ...student, school: school.name, specialty: 'Emergency Medicine' }, school, 'medical');
  });

  it('reports a duplicate address in one import as skipped without doing a second create', async () => {
    const response = await handler(request([student, { ...student, email: 'LEARNER@example.test' }], 'mock-admin-token'));
    expect(response.status).toBe(200);
    expect(create).toHaveBeenCalledTimes(1);
    expect(await response.json()).toMatchObject({ summary: { total: 2, success: 1, skipped: 1, failed: 0 } });
  });
});

it('rejects inconsistent programs and disabled programs before creating students', async () => {
  for (const extra of [{ learner_program: 'nursing' }, { learner_program: 'other' }]) {
    const response = await handler(request([student, { ...student, ...extra }], 'mock-admin'));
    expect(response.status).toBe(400);
  }
  expect((await handler(request([student], 'mock-admin', { learnerProgram: 'nursing' }))).status).toBe(400);
  expect(create).not.toHaveBeenCalled();
});

it('validates the complete batch and enforces the student account fields', async () => {
  const invalid = await handler(request([student, { ...student, specialty: 'IM2' }], 'mock-admin'));
  expect(invalid.status).toBe(400);
  expect(create).not.toHaveBeenCalled();
  resolveActor.mockResolvedValue({ role: 'super_admin', school_id: null });
  const response = await handler(request([{ ...student, role: 'super_admin', school_id: 'other', specialty: 'Obstetrics & Gynecology' }], 'mock-super'));
  expect(response.status).toBe(200);
  expect(create).toHaveBeenCalledExactlyOnceWith({ ...student, school: school.name, specialty: 'OB/GYN' }, school, 'medical');
  expect(JSON.stringify(await response.json())).not.toContain(student.password);
});

it('returns the validated school and program with every batch receipt', async()=>{
  const result=await (await handler(request([student],'test'))).json();
  expect(result).toMatchObject({schoolId:school.id,learnerProgram:'medical',results:[{email:student.email,success:true}]});
});

it('does not create either student when conflicting rows reuse the same address', async()=>{
  const response=await handler(request([student,{...student, name:'Another Learner',email:student.email.toUpperCase()}],'test'));
  expect(create).not.toHaveBeenCalled();
  expect(response.status).toBe(400);
});

it('does not repeat a failed row on a duplicate in the same import',async()=>{
  create.mockResolvedValue({success:false,error:'Unconfirmed'});
  const result=await (await handler(request([student,student],'test'))).json();
  expect(create).toHaveBeenCalledTimes(1);
  expect(result.summary.failed).toBe(2);
});

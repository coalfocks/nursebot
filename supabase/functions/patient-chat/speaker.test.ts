import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { from, generate } = vi.hoisted(() => ({ from: vi.fn(), generate: vi.fn() }));
vi.mock('https://esm.sh/@supabase/supabase-js@2.45.4', () => ({
  createClient: () => ({ from, auth: { getUser: async () => ({ data: { user: { id: 'learner' } } }) } }),
}));
vi.mock('https://deno.land/x/openai@v4.68.1/mod.ts', () => ({
  OpenAI: class { chat = { completions: { create: generate } }; },
}));

type Handler = (request: Request) => Promise<Response>;
type Row = Record<string, unknown>;
let handle: Handler;
const mixed = 'Give the caregiver a separate reply beginning “Caregiver:”.';
const patientOnly = 'Answer as the patient.';
const send = () => handle(new Request('https://simulation.invalid', {
  method: 'POST',
  headers: { authorization: 'Bearer local' },
  body: JSON.stringify({
    assignmentId: 'attempt', clientMessageId: 'question',
    messages: [{ role: 'user', content: 'How are you?' }],
  }),
}));

beforeAll(async () => {
  vi.stubGlobal('Deno', {
    env: { get: () => 'local' },
    serve: (handler: Handler) => { handle = handler; },
  });
  await import('./index.ts');
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => vi.clearAllMocks());

// Keep the saved message and request separate to exercise retries after a partial save.
function setup(prompt: string, answer: string, saved?: Row, completed = false) {
  const messages: Row[] = saved ? [saved] : [];
  let claim: Row | undefined;
  generate.mockResolvedValue({ choices: [{ message: { content: answer } }] });
  from.mockImplementation((table: string) => {
    const filters: Row = {};
    let insert: Row | undefined;
    const query = {
      select: () => query,
      eq: (key: string, value: string) => { filters[key] = value; return query; },
      insert: (row: Row) => {
        if (table === 'patient_chat_messages') {
          messages.push(row);
          return { error: null };
        }
        insert = row;
        return query;
      },
      update: (changes: Row) => {
        if (table !== 'patient_chat_requests' || !claim) throw Error('Unexpected update');
        Object.assign(claim, changes);
        return query;
      },
      maybeSingle: async () => {
        if (table === 'student_room_assignments') {
          if (filters.id !== 'attempt' || filters.student_id !== 'learner') throw Error('Wrong attempt');
          return { data: {
            status: completed ? 'completed' : 'bedside',
            room: { patient_conversation_prompt: prompt === mixed ? patientOnly : mixed },
            scenario_baseline: { patient_conversation_prompt: prompt, patient_conversation_enabled: true },
          } };
        }
        if (table === 'patient_chat_messages') {
          return { data: messages.find(row => row.assignment_id === filters.assignment_id &&
            row.reply_to_client_message_id === filters.reply_to_client_message_id) ?? null };
        }
        if (table !== 'patient_chat_requests') throw Error('Unexpected table');
        if (insert && claim) return { error: { code: '23505' } };
        if (insert) claim = { ...insert, id: 'request' };
        return { data: claim };
      },
    };
    return query;
  });
  return { messages, claim: () => claim, complete: () => { completed = true; } };
}

describe('Room 402 bedside speaker persistence', () => {
  it.each([
    [mixed, 'Caregiver: He is resting.', 'caregiver'],
    [mixed, '**Caregiver:** He is resting.', 'caregiver'],
    [mixed, 'Juice!', 'patient'],
    [patientOnly, 'Caregiver: those were his words.', 'patient'],
  ])('keeps the speaker on first delivery and replay of %s / %s', async (prompt, message, role) => {
    const db = setup(prompt, message);
    const first = await send();
    expect(first.status).toBe(200);
    expect(db.messages).toEqual([{
      assignment_id: 'attempt', reply_to_client_message_id: 'question', role, content: message,
    }]);
    expect(db.claim()).toMatchObject({ status: 'completed', response_role: role, response_content: message });
    expect(await first.json()).toMatchObject({ message, role });
    expect(await (await send()).json()).toMatchObject({ message, role, replayed: true });
    expect(db.messages).toHaveLength(1);
    expect(generate).toHaveBeenCalledOnce();
  });

  it('returns a previously saved caregiver reply without generating a second message', async () => {
    const message = 'She slept well.';
    const db = setup(mixed, 'Unused', {
      assignment_id: 'attempt', reply_to_client_message_id: 'question', role: 'caregiver', content: message,
    });
    expect(await (await send()).json()).toMatchObject({ message, role: 'caregiver', replayed: true });
    expect(db.messages).toHaveLength(1);
    expect(generate).not.toHaveBeenCalled();
  });

  it('keeps completed bedside history read-only when a pending question is retried', async () => {
    const db = setup(mixed, 'Unused', undefined, true);
    expect((await send()).status).toBe(409);
    expect(db.claim()).toBeUndefined();
    expect(db.messages).toEqual([]);
    expect(generate).not.toHaveBeenCalled();
  });

  it('discards a late model answer when the assignment completed while waiting', async () => {
    const db = setup(mixed, 'Unused');
    generate.mockImplementationOnce(async () => {
      db.complete();
      return { choices: [{ message: { content: 'Caregiver: Late reply.' } }] };
    });
    expect((await send()).status).toBe(409);
    expect(db.claim()).toMatchObject({ status: 'failed' });
    expect(db.messages).toEqual([]);
  });
});

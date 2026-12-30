import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { writes, dbState, invoke } = vi.hoisted(() => ({
  writes: [] as Array<{ table: string; op: string }>,
  dbState: {
    status: 'in_progress',
    empty: false,
    nurseRead: 'ready',
    nurseReads: 0,
    noPatient: false,
    transcriptReads: 0,
    configReads: 0,
    failCompletion: false,
    failTranscript: false,
    holdTranscript: false,
    resumeTranscript: undefined as undefined | (() => void),
    bedside: [] as Array<{ role: string; content: string }>,
  },
  invoke: vi.fn<(name: string, options: { body: { clientMessageId?: string; messages: Array<{ content: string }> } }) => Promise<{ data: { message: string; role?: string }; error: null }>>(),
}));

vi.mock('../lib/supabase', () => {
  const fixtures: Record<string, unknown> = {
    chat_messages: [
      { id: 'm1', assignment_id: 'a-1', role: 'student', content: 'What are the vitals?', created_at: '2026-12-09T10:00:00Z' },
      { id: 'm2', assignment_id: 'a-1', role: 'assistant', content: 'BP 98/60, HR 118.', created_at: '2026-12-09T10:01:00Z' },
    ],
    get student_room_assignments() {
      return { status: dbState.status, student_progress_note: null, completed_at: null, completion_hint_views: {} };
    },
    rooms: { bedside_hint: null, completion_hint: null, emr_context: null },
    get patient_chat_messages() { return dbState.bedside; },
  };
  const builder = (table: string) => {
    let single = false;
    let completing = false;
    const api: Record<string, unknown> = {};
    const chain = () => api;
    for (const method of ['select', 'eq', 'order', 'is', 'in', 'limit', 'neq', 'gte', 'lte']) api[method] = chain;
    for (const op of ['update', 'insert', 'upsert', 'delete']) {
      api[op] = (values?: { status?: string }) => {
        completing = table === 'student_room_assignments' && op === 'update' && values?.status === 'completed';
        writes.push({ table, op });
        return api;
      };
    }
    api.single = () => { single = true; return api; };
    api.maybeSingle = api.single;
    api.then = (resolve: (value: unknown) => void) => {
      if (completing && dbState.failCompletion) return resolve({ data: null, error: { code: 'offline' } });
      if (table === 'chat_messages') {
        dbState.nurseReads++;
        if (dbState.nurseRead === 'error') return resolve({ data: null, error: { code: 'offline' } });
        if (dbState.nurseRead === 'timeout') return;
      }
      if (table === 'rooms') dbState.configReads++;
      if (table === 'patient_chat_messages') {
        dbState.transcriptReads++;
        if (dbState.failTranscript) return resolve({ data: null, error: { code: 'offline' } });
        if (dbState.holdTranscript) {
          dbState.resumeTranscript = () => resolve({ data: dbState.bedside, error: null });
          return;
        }
      }
      const value = dbState.empty && table === 'chat_messages' ? [] : fixtures[table];
      const data = single && Array.isArray(value) ? value[0] ?? null : value ?? (single ? null : []);
      resolve({ data, error: null });
    };
    return api;
  };
  const channel = () => {
    const c: Record<string, unknown> = {};
    c.on = () => c;
    c.subscribe = () => c;
    c.unsubscribe = () => undefined;
    return c;
  };
  return {
    supabase: {
      from: (table: string) => builder(table),
      channel,
      removeChannel: () => undefined,
      functions: { invoke },
    },
  };
});

vi.mock('../features/emr/lib/api', () => ({
  emrApi: {
    getPatientByRoomId: vi.fn(async () => dbState.noPatient ? null : ({
      id: 'pt-1', mrn: 'SIM-1', firstName: 'Dana', lastName: 'Synthetic', dateOfBirth: '1957-03-14', gender: 'Female', allergies: [],
    })),
    listOrders: vi.fn(async () => []),
    listLabResults: vi.fn(async () => []),
    listVitals: vi.fn(async () => []),
    listImagingStudies: vi.fn(async () => []),
  },
}));

vi.mock('../lib/openai', () => ({ generateInitialPrompt: vi.fn(async () => 'prompt') }));

import { ChatInterface } from './ChatInterface';

const renderChat = (props: Partial<React.ComponentProps<typeof ChatInterface>> = {}) =>
  render(
    <MemoryRouter>
      <div style={{ height: 600 }}>
        <ChatInterface assignmentId="a-1" roomNumber="412" roomId={12} assignmentStatus="in_progress" {...props} />
      </div>
    </MemoryRouter>,
  );

beforeEach(() => {
  dbState.failCompletion = false;
  dbState.empty = false;
  dbState.nurseRead = 'ready';
  dbState.nurseReads = 0;
  dbState.noPatient = false;
  dbState.transcriptReads = 0;
  dbState.configReads = 0;
  dbState.failTranscript = false;
  dbState.holdTranscript = false;
  dbState.resumeTranscript = undefined;
  writes.length = 0;
  dbState.status = 'in_progress';
  dbState.bedside = [];
  invoke.mockReset().mockResolvedValue({ data: { message: 'ok' }, error: null });
});

describe('ChatInterface workspace layout', () => {
  it.each(['completed', 'in_progress'])('opens an empty %s transcript without starting a completed encounter', async (status) => {
    vi.useFakeTimers();
    try {
      dbState.empty = true;
      dbState.status = status;
      renderChat({ assignmentStatus: status });
      await act(async () => { await vi.advanceTimersByTimeAsync(800); });
      expect(invoke).toHaveBeenCalledTimes(status === 'completed' ? 0 : 1);
      if (status === 'completed') expect(screen.getByText('No nurse messages were recorded for this attempt.')).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never starts an opener if the timeline read reports completion during startup', async () => {
    vi.useFakeTimers();
    try {
      dbState.empty = true;
      dbState.status = 'completed';
      renderChat();
      await act(async () => { await vi.advanceTimersByTimeAsync(800); });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });


  it.each(['in_progress', 'completed'] as const)('labels the nurse and learner separately in %s', async status => {
    dbState.status = status;
    renderChat({ assignmentStatus: status });
    const log = within(screen.getByTestId('chat-transcript'));
    await log.findByText('BP 98/60, HR 118.');
    expect(log.getByText('Nurse Althea')).toBeVisible();
    expect(log.getByText('You')).toBeVisible();
    expect(log.getByText('What are the vitals?')).toBeVisible();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('makes the transcript the only scroll region and keeps the composer outside it', async () => {
    renderChat();
    const transcript = screen.getByTestId('chat-transcript');
    const composer = screen.getByTestId('chat-composer');
    await screen.findByText('BP 98/60, HR 118.');

    expect(transcript.className).toContain('overflow-y-auto');
    expect(transcript.className).toContain('flex-1');
    expect(transcript.className).toContain('min-h-0');
    expect(transcript).not.toContainElement(composer);
    expect(composer.className).toContain('shrink-0');
    expect(composer.className).toContain('pb-safe');
    expect(screen.getByTestId('case-chat').className).toContain('h-full');

    const scrollRegions = screen.getByTestId('case-chat').querySelectorAll('.overflow-y-auto');
    expect(scrollRegions).toHaveLength(1);
    expect(within(composer).getByRole('textbox', { name: 'Message the nurse' })).toBeEnabled();
    expect(within(composer).getByRole('button', { name: 'Send nurse message' })).toBeInTheDocument();
  });

  it('renders the grouped action bar with consult wired and reports the linked patient', async () => {
    const onOpenConsult = vi.fn();
    const onPatientLoaded = vi.fn();
    renderChat({ onOpenConsult, onPatientLoaded });
    const toolbar = screen.getByRole('toolbar', { name: 'Case actions' });
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Consultant Portal' }));
    expect(onOpenConsult).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(onPatientLoaded).toHaveBeenCalledWith(expect.objectContaining({ id: 'pt-1', mrn: 'SIM-1' })));
    await waitFor(() => expect(within(toolbar).getByRole('button', { name: 'Open EMR' })).toBeEnabled());
  });

  it('Complete still only opens the existing confirmation gate (no write until the note is submitted)', async () => {
    renderChat();
    await screen.findByText('BP 98/60, HR 118.');
    writes.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    expect(screen.getByText('Finish this case?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Complete case' })).toBeDisabled();
    expect(writes.filter((write) => write.table === 'student_room_assignments')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to case' }));
    expect(screen.queryByText('Finish this case?')).toBeNull();
  });

  it('finishes in the current case without opening a survey or waiting for the evaluator', async () => {
    const onCompletionSaved = vi.fn();
    renderChat({ onCompletionSaved });
    await screen.findByText('What are the vitals?');
    const marker = { id: 'm3', assignment_id: 'a-1', role: 'assistant', content: '<completed>', created_at: new Date().toISOString() };
    const response = { data: { message: 'ok', chatMessage: marker }, error: null };
    invoke.mockResolvedValueOnce(response).mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    fireEvent.change(screen.getByPlaceholderText('Write your progress note...'), { target: { value: 'Saved assessment' } });
    fireEvent.click(screen.getByRole('button', { name: 'Complete case' }));
    await waitFor(() => expect(screen.queryByText('Finish this case?')).toBeNull());
    expect(document.querySelector('iframe')).toBeNull();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
    expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled();
    expect(onCompletionSaved).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls.map(([name]) => name)).toEqual(['chat', 'generate-feedback']);
    expect(writes.filter(w => w.table === 'student_room_assignments')).toHaveLength(1);
  });

  it('keeps a failed submission editable without starting feedback or switching to review', async () => {
    dbState.failCompletion = true;
    const onCompletionSaved = vi.fn();
    const alert = vi.fn();
    vi.stubGlobal('alert', alert);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderChat({ onCompletionSaved });
      await screen.findByText('What are the vitals?');
      fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
      const note = screen.getByPlaceholderText('Write your progress note...');
      fireEvent.change(note, { target: { value: 'Unsaved assessment' } });
      const save = screen.getByRole('button', { name: 'Complete case' });
      fireEvent.click(save);
      await waitFor(() => expect(alert).toHaveBeenCalledTimes(1));
      expect(note).toHaveValue('Unsaved assessment');
      expect(save).toBeEnabled();
      expect(onCompletionSaved).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
      expect(document.querySelector('iframe')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      error.mockRestore();
    }
  });

  it('disables the composer and Complete once the case is completed', async () => {
    dbState.status = 'completed';
    renderChat({ assignmentStatus: 'completed' });
    await screen.findByText('BP 98/60, HR 118.');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled());
    expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
  });
});

describe('Room 402 bedside transcript', () => {
  it('shows the caregiver on new replies, keeps Mateo separate, and fixes the legacy header on reopening', async () => {
    const pinnedRoom = {
      patient_conversation_enabled: true,
      patient_conversation_prompt: 'Default to Mateo. Give an explicitly addressed caregiver a separate reply beginning “Caregiver:”.',
      patient_speaker_type: 'patient',
    };
    dbState.bedside = [
      { role: 'student', content: 'Parent, was he drinking less?' },
      { role: 'patient', content: 'Caregiver: Yes, much less before we arrived.' },
      { role: 'student', content: 'Mateo, do you want juice?' },
      { role: 'patient', content: 'Yes, juice.' },
    ];
    invoke.mockResolvedValueOnce({ data: { message: 'A little now.', role: 'caregiver' }, error: null });
    const props = { roomNumber: '402', scenarioBaseline: pinnedRoom };
    const firstView = renderChat(props);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    const saved = await screen.findByText(/Yes, much less before we arrived/);
    expect(within(saved.parentElement!).getByText('Caregiver')).toBeInTheDocument();
    expect(saved).toHaveTextContent(/^Yes, much less before we arrived\.$/);
    expect(within(screen.getByText('Yes, juice.').parentElement!).getByText('Patient')).toBeInTheDocument();
    const input = screen.getByRole('textbox', { name: 'Ask the patient or caregiver a question' });
    fireEvent.change(input, { target: { value: 'Caregiver, has he sipped anything here?' } });
    fireEvent.submit(input.closest('form')!);
    const reply = await screen.findByText('A little now.');
    expect(within(reply.parentElement!).getByText('Caregiver')).toBeInTheDocument();
    expect(invoke.mock.calls.some(([name, options]) => name === 'patient-chat' && options.body.messages.some(
      (message: { content: string }) => message.content === 'Caregiver: Yes, much less before we arrived.',
    ))).toBe(true);

    dbState.bedside = [
      ...dbState.bedside,
      { role: 'student', content: 'Caregiver, has he sipped anything here?' },
      { role: 'caregiver', content: 'A little now.' },
    ];
    firstView.unmount();
    renderChat(props);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    const reopened = await screen.findByText('A little now.');
    expect(within(reopened.parentElement!).getByText('Caregiver')).toBeInTheDocument();
    expect(within(screen.getByText('Yes, juice.').parentElement!).getByText('Patient')).toBeInTheDocument();
  });
});

describe('Pinned bedside speaker settings', () => {
  beforeEach(() => {
    dbState.status = 'in_progress';
    dbState.bedside = [{ role: 'patient', content: 'Caregiver: He slept well.' }];
    invoke.mockReset();
  });

  it.each([
    { patientChat: { enabled: true, prompt: 'Separate reply beginning “Caregiver:”.' } },
    { bedside: { patientChatEnabled: true, patientChatPrompt: 'Separate reply beginning “Caregiver:”.' } },
  ])('reads the same nested prompt as the bedside handler in %j', async context => {
    renderChat({ scenarioBaseline: { emr_context: JSON.stringify(context) } });
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    expect(await screen.findByText('Caregiver')).toBeVisible();
    expect(screen.getByText('He slept well.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Ask the patient or caregiver a question' })).toBeEnabled();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('honors an explicitly disabled conversation even when a nested prompt exists', async () => {
    renderChat({ scenarioBaseline: {
      patient_conversation_enabled: false,
      patient_participation_reason: 'Conversation disabled for this step.',
      emr_context: { patientChat: { enabled: true, prompt: 'Separate reply beginning “Caregiver:”.' } },
    } });
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    expect(await screen.findByText('Conversation disabled for this step.')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: /ask the patient/i })).toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('Bedside request scope', () => {
  const baseline = {
    patient_conversation_enabled: true,
    patient_conversation_prompt: 'Separate reply beginning “Caregiver:”.',
  };
  beforeEach(() => {
    dbState.status = 'in_progress';
    dbState.bedside = [];
    invoke.mockReset();
  });

  it('keeps a retry on the same request but never reuses it for a different question', async () => {
    invoke.mockRejectedValueOnce(new Error('Interrupted')).mockRejectedValueOnce(new Error('Interrupted'))
      .mockResolvedValueOnce({ data: { message: 'Juice.', role: 'patient' }, error: null });
    renderChat({ scenarioBaseline: baseline });
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    const input = await screen.findByLabelText('Ask the patient or caregiver a question');
    fireEvent.change(input, { target: { value: 'Parent, what did he drink?' } });
    fireEvent.submit(input.closest('form')!);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    await screen.findByRole('button', { name: 'Retry' });
    fireEvent.change(input, { target: { value: 'What do you want?' } });
    fireEvent.submit(input.closest('form')!);
    expect(await screen.findByText('Juice.')).toBeVisible();
    const ids = invoke.mock.calls.map(([,options]) => options.body.clientMessageId);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it.each(['reply', 'failure'])('keeps saved history intact after a late bedside %s', async outcome => {
    let settle!: () => void;
    invoke.mockImplementationOnce(() => new Promise((resolve, reject) => {
      settle = () => {
        if (outcome === 'reply') resolve({ data: { role: 'caregiver', message: 'Caregiver: A sip.' }, error: null });
        else reject(new Error('Late network error'));
      };
    }));
    const page = (assignmentStatus: 'in_progress' | 'completed') => (
      <MemoryRouter>
        <ChatInterface assignmentId="a-1" roomId={12} roomNumber="402"
          assignmentStatus={assignmentStatus} scenarioBaseline={baseline} />
      </MemoryRouter>
    );
    const view = render(page('in_progress'));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    const input = await screen.findByLabelText('Ask the patient or caregiver a question');
    const question = 'What did he drink?';
    fireEvent.change(input, { target: { value: question } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(invoke).toHaveBeenCalledOnce());

    dbState.status = 'completed';
    dbState.bedside = [
      { role: 'patient', content: 'Earlier saved reply.' },
      { role: 'student', content: question },
    ];
    if (outcome === 'reply') dbState.bedside.push({ role: 'caregiver', content: 'Caregiver: A sip.' });
    view.rerender(page('completed'));
    await screen.findByText('Earlier saved reply.');
    expect(screen.queryByText('Waiting for a bedside reply…')).toBeNull();
    await act(async () => { settle(); });
    expect(screen.getAllByText(question)).toHaveLength(1);
    expect(screen.queryAllByText('A sip.')).toHaveLength(outcome === 'reply' ? 1 : 0);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('clears a caregiver conversation and draft when navigating to the next assignment', async () => {
    dbState.bedside = [{ role: 'caregiver', content: 'Earlier case.' }];
    const page = (id: string) => <MemoryRouter>
      <ChatInterface assignmentId={id} roomId={12} roomNumber="402" assignmentStatus="in_progress" scenarioBaseline={baseline} />
    </MemoryRouter>;
    const view = render(page('first'));
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    await screen.findByText('Earlier case.');
    fireEvent.change(screen.getByLabelText('Ask the patient or caregiver a question'), { target: { value: 'Old draft' } });
    dbState.bedside = [];
    view.rerender(page('second'));
    expect(screen.queryByText('Earlier case.')).toBeNull();
    expect(screen.queryByDisplayValue('Old draft')).toBeNull();
    expect(screen.queryByText('Bedside Assessment')).toBeNull();
  });
});

it('lets completed attempts read the caregiver transcript without reopening the assignment or submitting', async () => {
  dbState.status = 'completed';
  dbState.bedside = [{ role: 'caregiver', content: 'Earlier reply.' }];
  writes.length = 0;
  invoke.mockReset();
  renderChat({ assignmentStatus: 'completed', scenarioBaseline: {
    patient_conversation_enabled: true, patient_conversation_prompt: 'Speak as caregiver.', patient_speaker_type: 'caregiver',
  } });
  fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
  expect(await screen.findByText('Earlier reply.')).toBeVisible();
  expect(writes.filter(write => write.table === 'student_room_assignments')).toHaveLength(0);
  expect(screen.queryByRole('textbox', { name: 'Ask the caregiver a question' })).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
});

describe('Opening the bedside history', () => {
  const scenarioBaseline = {
    patient_conversation_enabled: true,
    patient_conversation_prompt: 'Separate reply beginning “Caregiver:”.',
  };

  it.each(['completed', 'bedside'] as const)('retries only the history read for a %s case', async assignmentStatus => {
    dbState.status = assignmentStatus;
    dbState.bedside = [{ role: 'caregiver', content: 'Earlier history.' }];
    dbState.failTranscript = true;
    renderChat({ assignmentStatus, scenarioBaseline });
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    const retry = await screen.findByRole('button', {name: 'Retry history'});
    expect(retry).toBeEnabled();
    if (assignmentStatus === 'completed') expect(screen.queryByRole('button', {name: 'Send bedside question'})).toBeNull();
    else expect(screen.getByRole('button', {name: 'Send bedside question'})).toBeDisabled();
    dbState.failTranscript = false;
    fireEvent.click(retry);
    expect(await screen.findByText('Earlier history.')).toBeVisible();
    expect(screen.getByText('Caregiver')).toBeVisible();
    expect(dbState.transcriptReads).toBe(2);
    expect(dbState.configReads).toBe(1);
    expect(writes.filter(w => w.table === 'patient_chat_messages')).toHaveLength(0);
    expect(invoke).not.toHaveBeenCalled();
    const input = screen.queryByLabelText('Ask the patient or caregiver a question');
    if (assignmentStatus === 'completed') expect(input).toBeNull();
    else expect(input).toBeEnabled();
  });

  it('prevents a new question from racing the initial history read', async () => {
    dbState.holdTranscript = true;
    dbState.bedside = [{ role: 'patient', content: 'Hi.' }];
    renderChat({ scenarioBaseline });
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    await waitFor(() => expect(dbState.resumeTranscript).toBeDefined());
    const input = screen.getByLabelText('Ask the patient or caregiver a question');
    expect(input).toBeDisabled();
    expect(screen.queryByText(/a focused bedside question/)).toBeNull();
    dbState.resumeTranscript?.();
    expect(await screen.findByText('Hi.')).toBeVisible();
    expect(input).toBeEnabled();
    expect(invoke).not.toHaveBeenCalled();
  });
});

it.each([true, false])('preserves both 402 speakers when an old chart is detached or conversation is disabled (enabled %s)', async enabled => {
  dbState.noPatient = true;
  dbState.empty = true;
  dbState.status = 'completed';
  dbState.bedside = [
    {role:'caregiver', content:'Earlier caregiver reply'},
    {role:'patient', content:'Earlier patient reply'},
  ];
  renderChat({roomNumber:'402', assignmentStatus:'completed', scenarioBaseline:{
    patient_conversation_enabled: enabled, patient_conversation_prompt:'Fixture', patient_speaker_type:'patient',
  }});
  fireEvent.click(screen.getByRole('button', {name:'Go to Bedside'}));
  const caregiver = await screen.findByText('Earlier caregiver reply');
  expect(within(caregiver.parentElement!).getByText('Caregiver')).toBeVisible();
  const patient = screen.getByText('Earlier patient reply');
  expect(within(patient.parentElement!).getByText('Patient')).toBeVisible();
  expect(screen.getByText('Completed case · bedside history only')).toBeVisible();
  expect(screen.queryByRole('button', {name:'Send bedside question'})).toBeNull();
  expect(writes).toEqual([]);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(['error', 'timeout'])('reloads only saved nurse messages after a completed-case %s', async mode => {
  vi.useFakeTimers();
  try {
    dbState.status = 'completed';
    dbState.nurseRead = mode;
    renderChat({ assignmentStatus: 'completed' });
    expect(screen.getByText('Loading nurse conversation…')).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(21000); });
    expect(screen.queryByText(/No nurse messages/)).toBeNull();
    const configReads = dbState.configReads;
    dbState.nurseRead = 'ready';
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reload nurse conversation' })); });
    expect(screen.getByText('What are the vitals?')).toBeTruthy();
    expect(dbState.nurseReads).toBe(2);
    expect(dbState.configReads).toBe(configReads);
    expect(invoke).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { writes, dbState } = vi.hoisted(() => ({
  writes: [] as Array<{ table: string; op: string }>,
  dbState: { status: 'in_progress', empty: false },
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
    rooms: { patient_conversation_enabled: true, patient_conversation_prompt: 'Fixture', bedside_hint: null, completion_hint: null, emr_context: null },
    patient_chat_messages: [{ role: 'patient', content: 'A saved bedside answer' }],
  };
  const builder = (table: string) => {
    let single = false;
    const api: Record<string, unknown> = {};
    const chain = () => api;
    for (const method of ['select', 'eq', 'order', 'is', 'in', 'limit', 'neq', 'gte', 'lte']) api[method] = chain;
    for (const op of ['update', 'insert', 'upsert', 'delete']) {
      api[op] = () => {
        writes.push({ table, op });
        return api;
      };
    }
    api.single = () => { single = true; return api; };
    api.maybeSingle = api.single;
    api.then = (resolve: (value: unknown) => void) => {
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
      functions: { invoke: vi.fn(async () => ({ data: { message: 'ok' }, error: null })) },
    },
  };
});

vi.mock('../features/emr/lib/api', () => ({
  emrApi: {
    getPatientByRoomId: vi.fn(async () => ({
      id: 'pt-1', mrn: 'SIM-1', firstName: 'Dana', lastName: 'Synthetic', dateOfBirth: '1957-03-14', gender: 'Female', allergies: [],
    })),
    listOrders: vi.fn(async () => []),
    listLabResults: vi.fn(async () => []),
    listVitals: vi.fn(async () => []),
    listImagingStudies: vi.fn(async () => []),
  },
}));

vi.mock('../lib/openai', () => ({ generateInitialPrompt: vi.fn(async () => 'prompt') }));

import { supabase } from '../lib/supabase';
import { ChatInterface } from './ChatInterface';

const renderChat = (props: Partial<React.ComponentProps<typeof ChatInterface>> = {}) =>
  render(
    <MemoryRouter>
      <div style={{ height: 600 }}>
        <ChatInterface assignmentId="a-1" roomNumber="412" roomId={12} assignmentStatus="in_progress" {...props} />
      </div>
    </MemoryRouter>,
  );

describe('ChatInterface workspace layout', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dbState.empty = false;
    writes.length = 0;
    dbState.status = 'in_progress';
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
    vi.clearAllMocks();
    dbState.empty = false;
    writes.length = 0;
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    expect(screen.getByText('Finish this case?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Complete case' })).toBeDisabled();
    expect(writes.filter((write) => write.table === 'student_room_assignments')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Back to case' }));
    expect(screen.queryByText('Finish this case?')).toBeNull();
  });

  it('disables the composer and Complete once the case is completed', async () => {
    dbState.status = 'completed';
    renderChat({ assignmentStatus: 'completed' });
    await screen.findByText('BP 98/60, HR 118.');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled());
    expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
  });

  it.each(['completed', 'in_progress'])('opens an empty %s transcript without starting a completed encounter', async (status) => {
    vi.useFakeTimers();
    try {
      dbState.empty = true;
      dbState.status = status;
      renderChat({ assignmentStatus: status });
      await act(async () => { await vi.advanceTimersByTimeAsync(800); });
      expect(supabase.functions.invoke).toHaveBeenCalledTimes(status === 'completed' ? 0 : 1);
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
      expect(supabase.functions.invoke).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps bedside history readable without reopening a finished case', async () => {
    dbState.status = 'completed';
    renderChat({ assignmentStatus: 'completed' });
    await screen.findByText('BP 98/60, HR 118.');
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    expect(await screen.findByText('A saved bedside answer')).toBeVisible();
    expect(writes).toHaveLength(0);
    expect(screen.getByRole('textbox', { name: 'Message the nurse' })).toBeDisabled();
    expect(screen.getByText('Completed case · bedside history only')).toBeVisible();
  });
});

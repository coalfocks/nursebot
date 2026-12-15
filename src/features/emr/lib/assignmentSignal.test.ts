import { afterEach, describe, expect, it, vi } from 'vitest';
import { announceAssignmentCompleted, subscribeAssignmentCompleted } from '../../../lib/assignmentSignal';

// The completion signal carries only the assignment id and a timestamp - never chart, chat or patient content.
afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

describe('assignment completion signal', () => {
  it('writes only {type, assignmentId, at} to the storage fallback', () => {
    announceAssignmentCompleted('asg-1');
    const stored = JSON.parse(window.localStorage.getItem('nursebot:assignment-completed') ?? 'null');
    expect(Object.keys(stored).sort()).toEqual(['assignmentId', 'at', 'type']);
    expect(stored).toMatchObject({ type: 'assignment-completed', assignmentId: 'asg-1' });
  });

  it('subscribers get the assignment id from a storage event; other keys and malformed values are ignored; unsubscribe stops it', () => {
    const seen: string[] = [];
    const off = subscribeAssignmentCompleted((id) => seen.push(id));
    const send = (key: string, newValue: string) => window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
    send('nursebot:assignment-completed', JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-1', at: 1 }));
    send('other-key', JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-2', at: 1 }));
    send('nursebot:assignment-completed', '{not json');
    send('nursebot:assignment-completed', JSON.stringify({ type: 'something-else', assignmentId: 'asg-3' }));
    expect(seen).toEqual(['asg-1']);
    off();
    send('nursebot:assignment-completed', JSON.stringify({ type: 'assignment-completed', assignmentId: 'asg-4', at: 2 }));
    expect(seen).toEqual(['asg-1']);
  });

  it('an empty assignment id is never announced', () => {
    announceAssignmentCompleted('');
    expect(window.localStorage.getItem('nursebot:assignment-completed')).toBeNull();
  });
});

describe('chat window announces only after the completion is saved and read back', () => {
  it('ChatInterface calls announceAssignmentCompleted after the confirmed save, before the follow-up chat call', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const text = readFileSync(resolve(__dirname, '../../../components/ChatInterface.tsx'), 'utf8');
    const saved = text.indexOf('if (updateError) throw updateError;');
    const announced = text.indexOf('announceAssignmentCompleted(assignmentId)');
    const followUp = text.indexOf("supabase.functions.invoke<ChatFunctionResponse>('chat'", saved);
    expect(saved).toBeGreaterThan(0);
    expect(announced).toBeGreaterThan(saved);
    expect(followUp).toBeGreaterThan(announced);
    expect(text.match(/announceAssignmentCompleted\(/g)?.length).toBe(1);
  });
});

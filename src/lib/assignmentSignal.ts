// Same-browser signal that an assignment was COMPLETED (sent by the chat window after the completion is saved and read back).
// It carries only the assignment id and a timestamp - never chart, chat or patient content - and is only a hint: a window that
// hears it must re-read the assignment status from the server before changing anything.
const CHANNEL = 'nursebot-assignment-status';
const STORAGE_KEY = 'nursebot:assignment-completed';

export type AssignmentSignal = { type: 'assignment-completed'; assignmentId: string; at: number };

export function announceAssignmentCompleted(assignmentId: string): void {
  if (!assignmentId) return;
  const message: AssignmentSignal = { type: 'assignment-completed', assignmentId, at: Date.now() };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL);
      channel.postMessage(message);
      channel.close();
    }
  } catch {
    // best effort: windows also re-check on focus/return/reconnect
  }
  try {
    // Fallback for browsers without BroadcastChannel; the `storage` event fires in the OTHER windows only.
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(message));
  } catch {
    // storage unavailable
  }
}

/** Calls `onSignal` with the assignment id of each completion signal. Returns the unsubscribe function. */
export function subscribeAssignmentCompleted(onSignal: (assignmentId: string) => void): () => void {
  let channel: BroadcastChannel | null = null;
  const parse = (value: unknown): string | null => {
    const data = value as Partial<AssignmentSignal> | null;
    return data && data.type === 'assignment-completed' && typeof data.assignmentId === 'string' ? data.assignmentId : null;
  };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (event) => {
        const id = parse(event.data);
        if (id) onSignal(id);
      };
    }
  } catch {
    channel = null;
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return;
    try {
      const id = parse(JSON.parse(event.newValue));
      if (id) onSignal(id);
    } catch {
      // ignore malformed values
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener('storage', onStorage);
    try {
      channel?.close();
    } catch {
      // already closed
    }
  };
}

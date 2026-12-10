/**
 * Cross-tab nudge: when one tab starts a Learning Library practice attempt,
 * other open Library tabs re-read the card so they show Resume (same attempt id)
 * instead of a stale Start. BroadcastChannel where available, plus a
 * localStorage write so the `storage` event covers older browsers. The message
 * carries no data; the card is always re-read from the server.
 */
const CHANNEL = 'learning-library-practice';
const STORAGE_KEY = 'learning-library-practice-started';

export function announcePracticeStarted() {
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel(CHANNEL);
      channel.postMessage('started');
      channel.close();
    }
  } catch { /* best effort */ }
  try { window.localStorage.setItem(STORAGE_KEY, String(Date.now())); } catch { /* best effort */ }
}

/** Calls `onChange` when another tab starts an attempt, or this tab regains focus/visibility. */
export function subscribePracticeChanges(onChange: () => void): () => void {
  let channel: BroadcastChannel | null = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = () => onChange();
    }
  } catch { channel = null; }
  const onStorage = (event: StorageEvent) => { if (event.key === STORAGE_KEY) onChange(); };
  const onFocus = () => onChange();
  const onVisibility = () => { if (document.visibilityState === 'visible') onChange(); };
  window.addEventListener('storage', onStorage);
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibility);
  return () => {
    channel?.close();
    window.removeEventListener('storage', onStorage);
    window.removeEventListener('focus', onFocus);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

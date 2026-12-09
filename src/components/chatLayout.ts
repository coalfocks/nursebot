/** Layout helpers for the learner case chat (kept DOM-only so they are unit-testable). */

export const prefersReducedMotion = (): boolean =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Scrolls the transcript container itself (never the page) to its latest message. */
export function scrollTranscriptToBottom(container: HTMLElement | null, behavior: ScrollBehavior = 'smooth') {
  if (!container) return;
  const top = container.scrollHeight;
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top, behavior });
  } else {
    container.scrollTop = top;
  }
}

/** True when the reader is at (or within `threshold` px of) the newest message. */
export function isNearBottom(container: HTMLElement | null, threshold = 96): boolean {
  if (!container) return true;
  return container.scrollHeight - container.scrollTop - container.clientHeight <= threshold;
}

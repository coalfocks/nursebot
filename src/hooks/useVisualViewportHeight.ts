import { useEffect, useState } from 'react';

export const VISUAL_VIEWPORT_HEIGHT_VAR = '--app-vvh';

/**
 * Mirrors `window.visualViewport.height` into a CSS custom property so a
 * full-height shell can shrink with the on-screen keyboard (iOS Safari does
 * not resize the layout viewport, so `100dvh` alone leaves the composer under
 * the keyboard). Falls back to CSS `100dvh` when visualViewport is missing.
 */
export function useVisualViewportHeight(): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const viewport = window.visualViewport;
    const root = document.documentElement;
    if (!viewport) return undefined;

    let frame = 0;
    const apply = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = Math.round(viewport.height);
        root.style.setProperty(VISUAL_VIEWPORT_HEIGHT_VAR, `${next}px`);
        setHeight(next);
        // iOS scrolls the whole document to reveal a focused input; the shell
        // already fits the visual viewport, so pin the document back to the top.
        if (window.scrollY !== 0) window.scrollTo(0, 0);
      });
    };

    apply();
    viewport.addEventListener('resize', apply);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener('resize', apply);
      root.style.removeProperty(VISUAL_VIEWPORT_HEIGHT_VAR);
    };
  }, []);
  return height;
}

/** Below this visible height (keyboard open, landscape phone) the case shell goes compact. */
export const COMPACT_VIEWPORT_MAX_HEIGHT = 560;

export const isCompactViewport = (height: number | null) =>
  height !== null && height < COMPACT_VIEWPORT_MAX_HEIGHT;

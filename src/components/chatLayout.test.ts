import { describe, expect, it, vi } from 'vitest';
import { isNearBottom, scrollTranscriptToBottom } from './chatLayout';

const fakeContainer = (scrollHeight: number, clientHeight: number, scrollTop: number) => {
  const el = document.createElement('div');
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: scrollHeight });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: clientHeight });
  el.scrollTop = scrollTop;
  return el;
};

describe('chat layout helpers', () => {
  it('scrolls the transcript container, never the window', () => {
    const el = fakeContainer(2000, 400, 0);
    const scrollTo = vi.fn();
    el.scrollTo = scrollTo as unknown as typeof el.scrollTo;
    const windowScroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    scrollTranscriptToBottom(el, 'auto');
    expect(scrollTo).toHaveBeenCalledWith({ top: 2000, behavior: 'auto' });
    expect(windowScroll).not.toHaveBeenCalled();
    windowScroll.mockRestore();
  });

  it('is a no-op without a container', () => {
    expect(() => scrollTranscriptToBottom(null)).not.toThrow();
  });

  it('detects when the reader is at the latest message', () => {
    expect(isNearBottom(fakeContainer(2000, 400, 1600))).toBe(true);
    expect(isNearBottom(fakeContainer(2000, 400, 1550))).toBe(true);
    expect(isNearBottom(fakeContainer(2000, 400, 200))).toBe(false);
    expect(isNearBottom(null)).toBe(true);
  });
});

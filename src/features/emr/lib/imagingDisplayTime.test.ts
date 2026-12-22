import { expect, it } from 'vitest';
import { imagingDisplayTime } from './imagingDisplayTime';
it('keeps current, prior completed and pending activity distinct without a usable clock', () => {
  for (const value of [undefined, 'invalid', '2000-01-01T00:00:00Z']) {
    expect(imagingDisplayTime(value, undefined, true, true)).toBe('Current');
    expect(imagingDisplayTime(value, undefined, false, true)).toBe('Previously completed');
    expect(imagingDisplayTime(value, undefined, false, false)).toBe('Pending');
  }
});
it('retains supported case-relative labels but not unrelated authoring dates', () => {
  const anchor = '2026-12-22T10:00:00Z';
  expect(imagingDisplayTime('2026-12-22T09:30:00Z', anchor, false, true)).toBe('30m prior');
  expect(imagingDisplayTime(anchor, anchor, true, false)).toBe('Current');
  expect(imagingDisplayTime('2026-12-22T10:15:00Z', anchor, true, true)).toBe('Current +15m');
  expect(imagingDisplayTime('2000-01-01', anchor, false, true)).toBe('Previously completed');
});

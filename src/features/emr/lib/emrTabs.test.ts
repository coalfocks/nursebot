import { describe, expect, it } from 'vitest';
import { resolveEmrTab } from './emrTabs';

const r = (userTab: string | null, requestedTab: string | null, monitoring: 'available' | 'loading' | 'unavailable') => resolveEmrTab({ userTab, requestedTab, monitoring });

describe('resolveEmrTab', () => {
  it('opens on Overview with no link and no choice', () => { expect(r(null, null, 'unavailable')).toBe('overview'); expect(r(null, null, 'available')).toBe('overview'); });
  it('falls back to Overview when a Monitoring link is opened for a room without Monitoring (no blank chart)', () => {
    expect(r(null, 'monitoring', 'unavailable')).toBe('overview');
  });
  it('shows a usable panel while Monitoring is being checked, then lands on Monitoring if it applies', () => {
    expect(r(null, 'monitoring', 'loading')).toBe('overview');
    expect(r(null, 'monitoring', 'available')).toBe('monitoring');
  });
  it('honors a tab the learner picks while Monitoring is still loading, and keeps it afterwards', () => {
    expect(r('labs', 'monitoring', 'loading')).toBe('labs');
    expect(r('labs', 'monitoring', 'available')).toBe('labs');
    expect(r('labs', 'monitoring', 'unavailable')).toBe('labs');
  });
  it('keeps valid Monitoring and MAR links', () => {
    expect(r(null, 'monitoring', 'available')).toBe('monitoring');
    expect(r(null, 'mar', 'unavailable')).toBe('mar'); expect(r(null, 'mar', 'loading')).toBe('mar'); expect(r(null, 'mar', 'available')).toBe('mar');
  });
  it('never selects Monitoring unless it exists, even if the learner had it selected', () => {
    expect(r('monitoring', null, 'unavailable')).toBe('overview'); expect(r('monitoring', 'mar', 'unavailable')).toBe('mar'); expect(r('monitoring', null, 'loading')).toBe('overview');
    expect(r('monitoring', null, 'available')).toBe('monitoring');
  });
  it('ignores unknown tab names', () => { expect(r(null, 'nonsense', 'available')).toBe('overview'); expect(r('nonsense', 'mar', 'available')).toBe('mar'); });
});

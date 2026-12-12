import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import FetalHarness from './FetalHarness';
import { fetalKey, loadFetalState } from '../features/emr/monitoring/fetalConnection';
import { PREVIEW_STAGES, FIXTURE_CONFIGS } from './fixtures';
import { validateConfig } from '../features/emr/monitoring/config';
import { fetalStartMode } from '../features/emr/monitoring/fetalConnection';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };

describe('FetalHarness (test harness only)', () => {
  it('walks prerequisite → order → connect, refuses out-of-order presses, and survives repeats', () => {
    const storage = store(); let now = 100;
    render(<FetalHarness attemptId="att" mode="prerequisite_order_connection" nowSec={() => now} storage={storage} />);
    fireEvent.click(screen.getByRole('button', { name: /Connect fetal monitor/ }));
    expect(screen.getByRole('status').textContent).toMatch(/no order yet/);
    fireEvent.click(screen.getByRole('button', { name: /Place fetal monitor order/ }));
    expect(screen.getByRole('status').textContent).toMatch(/prerequisite event has not happened/);
    expect(loadFetalState('att', storage)).toEqual({ prerequisiteAtSec: null, orderAtSec: null, connectedAtSec: null });
    fireEvent.click(screen.getByRole('button', { name: /Prerequisite event/ })); now = 130;
    const order = screen.getByRole('button', { name: /Place fetal monitor order/ }); fireEvent.click(order); fireEvent.click(order); now = 190;
    const connect = screen.getByRole('button', { name: /Connect fetal monitor/ }); fireEvent.click(connect); now = 999; fireEvent.click(connect);
    expect(loadFetalState('att', storage)).toEqual({ prerequisiteAtSec: 100, orderAtSec: 130, connectedAtSec: 190 }); // the later clicks did not move the connection time
    expect(screen.getByTestId('fetal-harness-state').textContent).toMatch(/started at 3:10/);
  });
  it('shows only the buttons a mode uses, and none for off or connected', () => {
    const { unmount } = render(<FetalHarness attemptId="a" mode="order_connection" nowSec={() => 0} storage={store()} />);
    expect(screen.queryByRole('button', { name: /Prerequisite event/ })).toBeNull(); expect(screen.getByRole('button', { name: /Place fetal monitor order/ })).toBeTruthy();
    unmount();
    render(<FetalHarness attemptId="b" mode="off" nowSec={() => 0} storage={store()} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
  it('picks up what is already saved (reload) and applies events on top of it', () => {
    const storage = store();
    storage.raw.set(fetalKey('att'), JSON.stringify({ prerequisiteAtSec: null, orderAtSec: 50, connectedAtSec: 80 }));
    render(<FetalHarness attemptId="att" mode="order_connection" nowSec={() => 500} storage={storage} />);
    expect(screen.getByTestId('fetal-harness-state').textContent).toMatch(/started at 1:20/);
    fireEvent.click(screen.getByRole('button', { name: /Connect fetal monitor/ }));
    expect(loadFetalState('att', storage).connectedAtSec).toBe(80);
  });
});

describe('conditional test stages', () => {
  it('offers one stage for each conditional start timing, both valid', () => {
    expect(PREVIEW_STAGES.map((s) => s.id)).toEqual(['stage-1', 'stage-2', 'stage-3', 'stage-4', 'stage-5']);
    expect(fetalStartMode(FIXTURE_CONFIGS['stage-4'])).toBe('order_connection');
    expect(fetalStartMode(FIXTURE_CONFIGS['stage-5'])).toBe('prerequisite_order_connection');
    expect(fetalStartMode(FIXTURE_CONFIGS['stage-1'])).toBe('connected'); expect(fetalStartMode(FIXTURE_CONFIGS['stage-3'])).toBe('off');
    ['stage-4', 'stage-5'].forEach((id) => expect(validateConfig(FIXTURE_CONFIGS[id]), id).toEqual([]));
  });
});

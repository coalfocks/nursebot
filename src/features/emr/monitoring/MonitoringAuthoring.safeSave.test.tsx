import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import MonitoringAuthoring, { type VersionedConfig } from './MonitoringAuthoring';
import { defaultConfig } from './config';
import type { AuthorConfig } from './types';
import type { Profile } from '../../../lib/roles';

const SA = { id: 'sa', role: 'super_admin' } as unknown as Profile;
const stages = [{ id: 'a', label: 'Room SYN-LD05A' }, { id: 'b', label: 'Room SYN-NOMON' }, { id: 'c', label: 'Room C' }];
const conflict = () => Object.assign(new Error('This room was changed by someone else. Reload and try again.'), { status: 409 });

/** A tiny in-memory server with compare-and-set, plus hooks to hold individual reads. */
function server() {
  const rows: Record<string, VersionedConfig> = { a: { config: defaultConfig({ seed: 1 }), revision: 2 }, b: { config: defaultConfig({ seed: 2 }), revision: 5 }, c: { config: defaultConfig({ seed: 3 }), revision: 1 } };
  const held: Array<{ id: string; release: () => void }> = [];
  let holdNext: string | null = null;
  const load = vi.fn(async (id: string): Promise<VersionedConfig> => {
    if (holdNext === id) { holdNext = null; await new Promise<void>((r) => held.push({ id, release: r })); }
    return structuredClone(rows[id]); // read at release time: may be NEWER than a later read that already answered
  });
  const save = vi.fn(async (id: string, config: AuthorConfig, base: number | null) => {
    if (rows[id].revision !== base) throw conflict();
    rows[id] = { config: structuredClone(config), revision: rows[id].revision + 1 };
    return { revision: rows[id].revision };
  });
  return { rows, held, load, save, hold: (id: string) => { holdNext = id; } };
}
const seed = () => screen.getByLabelText(/Seed \(same seed/) as HTMLInputElement;
const stubConfirm = () => { const fn = vi.fn<(m?: string) => boolean>(() => true); Object.defineProperty(window, 'confirm', { value: fn, configurable: true, writable: true }); return fn; };
const tab = (name: RegExp) => screen.getByRole('tab', { name });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('MonitoringAuthoring safe save', () => {
  it('A: a delayed A read that lands after A -> B -> A is discarded; the save uses the base of the config shown', async () => {
    const s = server(); s.hold('a');
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    fireEvent.click(tab(/SYN-NOMON/)); await screen.findByLabelText(/Seed \(same seed/);
    fireEvent.click(tab(/SYN-LD05A/));
    await waitFor(() => expect(seed().value).toBe('1'));
    expect(screen.getByTestId('editing-version').textContent).toBe('2');
    s.rows.a = { config: defaultConfig({ seed: 1, maternal: { baselineBpm: 90, variabilityBpm: 6 } }), revision: 3 }; // another editor saved v3
    await act(async () => { s.held[0].release(); await Promise.resolve(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(screen.getByTestId('editing-version').textContent).toBe('2'); // still the base of what is on screen
    fireEvent.change(seed(), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByTestId('save-conflict');
    expect(s.save).toHaveBeenCalledWith('a', expect.anything(), 2);
    expect(s.rows.a.revision).toBe(3); expect(s.rows.a.config.maternal.baselineBpm).toBe(90); // not overwritten
    expect(seed().value).toBe('9'); // draft kept
  });

  it('A: A -> B -> C with A and B delayed: only C fills the editor', async () => {
    const s = server(); s.hold('a');
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    s.hold('b'); fireEvent.click(tab(/SYN-NOMON/)); fireEvent.click(tab(/Room C/));
    await waitFor(() => expect(seed().value).toBe('3'));
    await act(async () => { s.held.forEach((h) => h.release()); await new Promise((r) => setTimeout(r, 0)); });
    expect(seed().value).toBe('3'); expect(screen.getByTestId('editing-label').textContent).toMatch(/Room C/); expect(screen.getByTestId('editing-version').textContent).toBe('1');
  });

  it('B: two editors on the same version: the second save gets a conflict, keeps its draft, reload replaces it only after confirm', async () => {
    const s = server();
    const one = render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    fireEvent.change(seed(), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Saved as version 3\. Applies to new attempts only/);
    one.unmount();
    s.rows.a = { config: defaultConfig({ seed: 1 }), revision: 2 }; // editor 2 opened before editor 1 saved...
    render(<MonitoringAuthoring profile={SA} accountKey="sa2" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    s.rows.a = { config: defaultConfig({ seed: 11 }), revision: 3 }; // ...and editor 1's save is now on the server
    fireEvent.change(seed(), { target: { value: '22' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByTestId('save-conflict');
    await waitFor(() => expect(screen.getByTestId('conflict-server').textContent).toMatch(/version 3.*seed/));
    expect(s.rows.a.config.seed).toBe(11); expect(seed().value).toBe('22');
    const confirm = stubConfirm().mockReturnValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: /Reload server version/ }));
    expect(confirm).toHaveBeenCalled(); expect(seed().value).toBe('22');
    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: /Reload server version/ }));
    await waitFor(() => expect(seed().value).toBe('11'));
    expect(screen.getByTestId('editing-version').textContent).toBe('3');
  });

  it('B: a double click sends one save', async () => {
    const s = server(); let finish: () => void = () => {};
    s.save.mockImplementationOnce(async (_id, config, base) => { await new Promise<void>((r) => { finish = r; }); s.rows.a = { config, revision: (base ?? 0) + 1 }; return { revision: s.rows.a.revision }; });
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    fireEvent.change(seed(), { target: { value: '5' } });
    const btn = screen.getByRole('button', { name: 'Save stage' });
    fireEvent.click(btn); fireEvent.click(btn); fireEvent.click(screen.getByRole('button', { name: /Saving/ }));
    expect(s.save).toHaveBeenCalledTimes(1);
    expect((tab(/SYN-NOMON/) as HTMLButtonElement).disabled).toBe(true); // no switching mid-save
    await act(async () => { finish(); });
    await screen.findByText(/Saved as version 3/);
  });

  it('D: a network error or a 500 keeps the draft and lets the user retry', async () => {
    const s = server();
    s.save.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockRejectedValueOnce(Object.assign(new Error('Something went wrong.'), { status: 500 }));
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    fireEvent.change(seed(), { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Not saved: Failed to fetch\. Your changes are still here/); expect(seed().value).toBe('7');
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Not saved: Something went wrong\./); expect(seed().value).toBe('7');
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Saved as version 3/);
    expect(s.save.mock.calls.map((c) => c[2])).toEqual([2, 2, 2]);
  });

  it('E: switching rooms with a dirty draft asks first; beforeunload is armed only while dirty', async () => {
    const s = server();
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    const clean = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(clean); expect(clean.defaultPrevented).toBe(false);
    fireEvent.change(seed(), { target: { value: '8' } });
    const dirtyEv = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(dirtyEv); expect(dirtyEv.defaultPrevented).toBe(true);
    const confirm = stubConfirm().mockReturnValueOnce(false);
    fireEvent.click(tab(/SYN-NOMON/));
    expect(confirm).toHaveBeenCalled(); expect(tab(/SYN-LD05A/).getAttribute('aria-selected')).toBe('true'); expect(seed().value).toBe('8');
    confirm.mockReturnValueOnce(true);
    fireEvent.click(tab(/SYN-NOMON/));
    await waitFor(() => expect(seed().value).toBe('2'));
  });

  it('F: a different account never sees the previous draft, and a late read for the old account is dropped', async () => {
    const s = server();
    const view = render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    fireEvent.change(seed(), { target: { value: '99' } });
    s.hold('a');
    view.rerender(<MonitoringAuthoring profile={SA} accountKey="sa-other" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    expect(screen.queryByLabelText(/Seed \(same seed/)).toBeNull(); // draft gone at once
    await act(async () => { s.held[0].release(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(seed().value).toBe('1'));
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/99/); expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/99/);
  });

  it('labels: room, version and the frozen-at-Case-Start note', async () => {
    const s = server();
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(screen.getByTestId('editing-label').textContent).toMatch(/Editing Room SYN-LD05A · saved settings version 2/));
    expect(screen.getByTestId('frozen-note').textContent).toMatch(/frozen at Case Start for each attempt\. Saving applies to new attempts only/);
  });
});

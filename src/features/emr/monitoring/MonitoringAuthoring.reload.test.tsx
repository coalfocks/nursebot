import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MonitoringAuthoring, { type VersionedConfig } from './MonitoringAuthoring';
import { defaultConfig } from './config';
import type { AuthorConfig } from './types';
import type { Profile } from '../../../lib/roles';

/**
 * "Reload server version" after a save conflict (409). Connor's repro on 6f220e5:
 *  A) a delayed reload GET silently replaced what the user typed while it was in flight;
 *  B) a failed reload let "Discard changes" put the old, conflicted base back on screen as if it were current.
 */
const SA = { id: 'sa', role: 'super_admin' } as unknown as Profile;
const stages = [{ id: 'a', label: 'Room SYN-LD05A' }, { id: 'b', label: 'Room SYN-NOMON' }];
const conflict = () => Object.assign(new Error('This room was changed by someone else. Reload and try again.'), { status: 409 });

/** In-memory server with compare-and-set. `next(id, how)` controls the NEXT read of a room: hold it, or fail it. */
function server() {
  const rows: Record<string, VersionedConfig> = { a: { config: defaultConfig({ seed: 1 }), revision: 2 }, b: { config: defaultConfig({ seed: 2 }), revision: 5 } };
  const held: Array<{ id: string; release: () => void; fail: (e: unknown) => void }> = [];
  const plan: Record<string, Array<'hold' | Error>> = {};
  const load = vi.fn(async (id: string): Promise<VersionedConfig> => {
    const step = plan[id]?.shift();
    if (step === 'hold') await new Promise<void>((resolve, reject) => held.push({ id, release: resolve, fail: reject }));
    else if (step instanceof Error) throw step;
    return structuredClone(rows[id]); // read when answered: the CURRENT server state
  });
  const save = vi.fn(async (id: string, config: AuthorConfig, base: number | null) => {
    if (rows[id].revision !== base) throw conflict();
    rows[id] = { config: structuredClone(config), revision: rows[id].revision + 1 };
    return { revision: rows[id].revision };
  });
  return { rows, held, load, save, next: (id: string, ...steps: Array<'hold' | Error>) => { (plan[id] ??= []).push(...steps); } };
}
const seed = () => screen.getByLabelText(/Seed \(same seed/) as HTMLInputElement;
const version = () => screen.getByTestId('editing-version').textContent;
const editorState = () => screen.queryByTestId('editor-state')?.getAttribute('data-state');
const reloadBtn = () => screen.getByRole('button', { name: /reload(ing)? server version/i }) as HTMLButtonElement;
const stubConfirm = () => { const fn = vi.fn<(m?: string) => boolean>(() => true); Object.defineProperty(window, 'confirm', { value: fn, configurable: true, writable: true }); return fn; };
/** Disabled directly or through a disabled <fieldset> (jsdom's :disabled ignores the fieldset; browsers and user-event honor it). */
const locked = (el: HTMLElement) => el.matches(':disabled') || !!el.closest('fieldset[disabled]');
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

/** Editor 2 opened v2 (seed 1); editor 1 then saved v3 (seed 11); editor 2 types 22 and saves: 409, draft 22 kept. */
async function conflicted(accountKey = 'sa') {
  const s = server();
  const view = render(<MonitoringAuthoring profile={SA} accountKey={accountKey} stages={stages} loadConfig={s.load} saveConfig={s.save} />);
  await waitFor(() => expect(seed().value).toBe('1'));
  s.rows.a = { config: defaultConfig({ seed: 11 }), revision: 3 };
  fireEvent.change(seed(), { target: { value: '22' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
  await screen.findByTestId('save-conflict');
  await waitFor(() => expect(screen.getByTestId('conflict-server').textContent).toMatch(/version 3/));
  expect(s.save).toHaveBeenLastCalledWith('a', expect.anything(), 2);
  expect(seed().value).toBe('22'); expect(version()).toBe('2');
  return { s, view };
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Regression A: no silent overwrite while "Reload server version" is in flight', () => {
  it('A1: the editor is locked while the delayed read is in flight; typing 33 is impossible; the read then shows 11 at version 3', async () => {
    const { s } = await conflicted();
    const confirm = stubConfirm();
    s.next('a', 'hold');
    fireEvent.click(reloadBtn());
    expect(confirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(s.held).toHaveLength(1));
    // A real user typing 33 while the read is in flight cannot change the field...
    await userEvent.setup().type(seed(), '33');
    expect(seed().value).toBe('22');
    // ...because the whole form is locked, and says why.
    expect(locked(seed())).toBe(true);
    expect(editorState()).toBe('reloading');
    expect(screen.getByRole('status', { name: /reloading/i }).textContent).toMatch(/Reloading server version/);
    expect((screen.getByRole('button', { name: 'Save stage' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => { s.held[0].release(); });
    await tick();
    expect(seed().value).toBe('11'); expect(version()).toBe('3'); // explicit, confirmed discard of 22 -> the current server version
    expect(screen.queryByTestId('save-conflict')).toBeNull();
    expect(locked(seed())).toBe(false);
    expect(editorState()).toBe('idle');
    // The next save is based on the version now on screen.
    fireEvent.change(seed(), { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Saved as version 4/);
    expect(s.save).toHaveBeenLastCalledWith('a', expect.anything(), 3);
  });

  it('A2 (defense in depth): an edit that still lands during the reload (programmatic change) is kept; the server version is only announced', async () => {
    const { s } = await conflicted();
    stubConfirm();
    s.next('a', 'hold');
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(s.held).toHaveLength(1));
    fireEvent.change(seed(), { target: { value: '33' } }); // bypasses the disabled form, like a late/programmatic event
    expect(seed().value).toBe('33');
    await act(async () => { s.held[0].release(); });
    await tick();
    expect(seed().value).toBe('33'); // NOT replaced by the server's 11
    expect(version()).toBe('2'); // base did not move: a save still checks against v2 and gets 409
    expect(screen.getByTestId('save-conflict')).toBeTruthy();
    expect(screen.getByTestId('server-newer-notice').textContent).toMatch(/server has version 3/i);
    expect(editorState()).toBe('conflict');
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(2));
    expect(s.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ seed: 33 }), 2);
    await tick();
    expect(s.rows.a).toEqual({ config: defaultConfig({ seed: 11 }), revision: 3 }); // never overwritten
    expect(seed().value).toBe('33');
  });
});

describe('Regression B: a failed reload keeps the draft and the conflict; Discard never restores the stale base', () => {
  it('B1: 500 then network abort keep draft, conflict and base; Discard cannot restore v2; a save still 409s; retry loads v3', async () => {
    const { s } = await conflicted();
    stubConfirm();
    s.next('a', Object.assign(new Error('Something went wrong.'), { status: 500 }));
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(s.load).toHaveBeenCalledTimes(3)); // initial, conflict details, failed reload
    await tick();
    expect(seed().value).toBe('22'); expect(version()).toBe('2'); expect(screen.getByTestId('save-conflict')).toBeTruthy();
    // Discard must not put the old v2 config back on screen as if it were current.
    const discard = screen.getByRole('button', { name: /Discard changes/ }) as HTMLButtonElement;
    fireEvent.click(discard);
    expect(seed().value).toBe('22'); expect(screen.getByTestId('save-conflict')).toBeTruthy();
    expect(discard.disabled).toBe(true);
    // The failure is explicit, and the editor is unlocked again: the draft is still editable.
    expect(screen.getByTestId('reload-error').textContent).toMatch(/Something went wrong/);
    expect(editorState()).toBe('reload-failed');
    expect(locked(seed())).toBe(false);

    // A save from the preserved draft still sends the OLD base and is refused; nothing is overwritten.
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(s.save).toHaveBeenCalledTimes(2));
    expect(s.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ seed: 22 }), 2);
    await tick();
    expect(s.rows.a).toEqual({ config: defaultConfig({ seed: 11 }), revision: 3 });
    expect(seed().value).toBe('22');

    // Retry: a network abort first (still failed, still kept), then success.
    s.next('a', new TypeError('Failed to fetch'));
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(screen.getByTestId('reload-error').textContent).toMatch(/Failed to fetch/));
    expect(seed().value).toBe('22'); expect(version()).toBe('2'); expect(editorState()).toBe('reload-failed');
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(seed().value).toBe('11'));
    expect(version()).toBe('3'); expect(editorState()).toBe('idle');
    expect(screen.queryByTestId('reload-error')).toBeNull(); expect(screen.queryByTestId('save-conflict')).toBeNull();

    // Discard now returns to the LAST SUCCESSFULLY LOADED server pair (v3 / 11), and the next save uses base 3.
    fireEvent.change(seed(), { target: { value: '44' } });
    fireEvent.click(screen.getByRole('button', { name: /Discard changes/ }));
    expect(seed().value).toBe('11'); expect(version()).toBe('3');
    fireEvent.change(seed(), { target: { value: '45' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByText(/Saved as version 4/);
    expect(s.save).toHaveBeenLastCalledWith('a', expect.objectContaining({ seed: 45 }), 3);
  });

  it('B2: Discard stays unavailable while the base is known to be out of date (conflict, before any reload)', async () => {
    await conflicted();
    const discard = screen.getByRole('button', { name: /Discard changes/ }) as HTMLButtonElement;
    expect(discard.disabled).toBe(true);
    fireEvent.click(discard);
    expect(seed().value).toBe('22'); expect(version()).toBe('2'); expect(editorState()).toBe('conflict');
  });
});

describe('Reload guards', () => {
  it('room switch, tab close and links are guarded while reloading; a second click is single-flight', async () => {
    const { s } = await conflicted();
    const confirm = stubConfirm();
    s.next('a', 'hold');
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(s.held).toHaveLength(1));
    const loadsBefore = s.load.mock.calls.length;
    expect(reloadBtn().disabled).toBe(true);
    fireEvent.click(reloadBtn()); fireEvent.click(reloadBtn());
    expect(s.load.mock.calls.length).toBe(loadsBefore);
    expect(confirm).toHaveBeenCalledTimes(1);
    // Room switch blocked.
    const other = screen.getByRole('tab', { name: /SYN-NOMON/ }) as HTMLButtonElement;
    expect(other.disabled).toBe(true);
    fireEvent.click(other);
    expect(screen.getByRole('tab', { name: /SYN-LD05A/ }).getAttribute('aria-selected')).toBe('true');
    // Tab close/reload asks.
    const ev = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(ev); expect(ev.defaultPrevented).toBe(true);
    // In-app link asks; declining keeps the user here.
    const a = document.createElement('a'); a.href = '/dashboard'; document.body.appendChild(a);
    confirm.mockReturnValueOnce(false);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true }); a.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true); a.remove();
    await act(async () => { s.held[0].release(); });
    await waitFor(() => expect(seed().value).toBe('11'));
    expect(s.load.mock.calls.length).toBe(loadsBefore);
    expect(other.disabled).toBe(false);
  });

  it('a late reload answer for a previous account is dropped', async () => {
    const { s, view } = await conflicted('sa');
    stubConfirm();
    s.next('a', 'hold');
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(s.held).toHaveLength(1));
    s.rows.a = { config: defaultConfig({ seed: 77 }), revision: 9 };
    view.rerender(<MonitoringAuthoring profile={SA} accountKey="sa-other" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('77'));
    s.rows.a = { config: defaultConfig({ seed: 5 }), revision: 4 }; // what the old account's late read would see
    await act(async () => { s.held[0].release(); });
    await tick();
    expect(seed().value).toBe('77'); expect(version()).toBe('9'); expect(locked(seed())).toBe(false);
    expect(editorState()).toBe('idle');
  });

  it('a late conflict-details read never re-opens a conflict or moves the base after a successful reload', async () => {
    const s = server();
    render(<MonitoringAuthoring profile={SA} accountKey="sa" stages={stages} loadConfig={s.load} saveConfig={s.save} />);
    await waitFor(() => expect(seed().value).toBe('1'));
    s.rows.a = { config: defaultConfig({ seed: 11 }), revision: 3 };
    fireEvent.change(seed(), { target: { value: '22' } });
    s.next('a', 'hold'); // the details read after the 409 hangs
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await screen.findByTestId('save-conflict');
    await waitFor(() => expect(s.held).toHaveLength(1));
    stubConfirm();
    fireEvent.click(reloadBtn());
    await waitFor(() => expect(seed().value).toBe('11'));
    expect(version()).toBe('3');
    s.rows.a = { config: defaultConfig({ seed: 2 }), revision: 2 }; // anything the late details read could bring back
    await act(async () => { s.held[0].release(); });
    await tick();
    expect(screen.queryByTestId('save-conflict')).toBeNull(); expect(seed().value).toBe('11'); expect(version()).toBe('3');
  });
});

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useNurseTurnScope } from './useNurseTurnScope';
import { runRecoverableNurseTurn } from '../lib/nurseTurnRecovery';

describe('nurse request assignment isolation', () => {
  it('invalidates an old assignment request even after returning to the same assignment', () => {
    const { result, rerender } = renderHook(({ assignmentId }) => useNurseTurnScope(assignmentId), { initialProps: { assignmentId: 'a' } });
    const oldA = result.current.capture();
    rerender({ assignmentId: 'b' });
    expect(result.current.isCurrent(oldA)).toBe(false);
    rerender({ assignmentId: 'a' });
    expect(result.current.isCurrent(oldA)).toBe(false);
    expect(result.current.isCurrent(result.current.capture())).toBe(true);
  });

  it('does not start generation or save-completion callbacks when navigation happens during persistence', async () => {
    let finishSave!: () => void;
    const save = new Promise<void>(resolve => { finishSave = resolve; });
    const reply = vi.fn();
    const onSaved = vi.fn();
    const { result, rerender } = renderHook(({ assignmentId }) => useNurseTurnScope(assignmentId), { initialProps: { assignmentId: 'a' } });
    const scope = result.current.capture();
    const isCurrent = result.current.isCurrent;
    const pending = runRecoverableNurseTurn({ alreadySaved: false, save: () => save, reply, onSaved, isCurrent: () => isCurrent(scope) });
    rerender({ assignmentId: 'b' });
    await act(async () => { finishSave(); await pending; });
    expect(reply).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('rejects callbacks from an unmounted encounter', () => {
    const { result, unmount } = renderHook(() => useNurseTurnScope('a'));
    const scope = result.current.capture();
    const isCurrent = result.current.isCurrent;
    unmount();
    expect(isCurrent(scope)).toBe(false);
  });
});

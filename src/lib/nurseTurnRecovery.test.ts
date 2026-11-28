import { describe, expect, it, vi } from 'vitest';
import { findPersistedNurseReply, runRecoverableNurseTurn } from './nurseTurnRecovery';

describe('nurse reply retry persistence', () => {
  it('does not save the student message twice after a failed reply', async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const reply = vi.fn().mockRejectedValueOnce(new Error('network')).mockResolvedValueOnce('response');
    let saved = false;
    const options = { save, reply, onSaved: () => { saved = true; } };
    await expect(runRecoverableNurseTurn({ ...options, alreadySaved: false })).rejects.toThrow('network');
    expect(saved).toBe(true);
    await expect(runRecoverableNurseTurn({ ...options, alreadySaved: saved })).resolves.toBe('response');
    expect(save).toHaveBeenCalledOnce();
  });
  it('does not generate a reply if the student message failed to save', async () => {
    const reply = vi.fn();
    const saved = vi.fn();
    await expect(runRecoverableNurseTurn({ alreadySaved: false, save: async () => { throw new Error('save failed'); }, reply, onSaved: saved })).rejects.toThrow('save failed');
    expect(reply).not.toHaveBeenCalled();
    expect(saved).not.toHaveBeenCalled();
  });
});

  it('recovers a saved reply after a lost response, but never takes an older or later turn', () => {
    const timeline = [
      { id: 'older', role: 'assistant' },
      { id: 'student-a', role: 'student' },
      { id: 'reply-a', role: 'assistant' },
      { id: 'student-b', role: 'student' },
      { id: 'student-c', role: 'student' },
      { id: 'reply-c', role: 'assistant' },
    ];
    expect(findPersistedNurseReply(timeline, 'student-a')?.id).toBe('reply-a');
    expect(findPersistedNurseReply(timeline, 'student-b')).toBeNull();
    expect(findPersistedNurseReply(timeline, 'missing')).toBeNull();
  });

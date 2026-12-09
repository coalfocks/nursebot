import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PracticeCaseAction, { PRACTICE_UNAVAILABLE_MESSAGE } from './PracticeCaseAction';
import { PracticeCaseError } from '../../lib/practiceCases';

describe('PracticeCaseAction', () => {
  it('shows a non-error availability message when no room is configured', () => {
    render(<PracticeCaseAction videoTitle="V" state={{ kind: 'unavailable' }} onStart={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByText(PRACTICE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('resumes an in-progress attempt without creating anything', async () => {
    const onStart = vi.fn(); const onOpen = vi.fn();
    render(<PracticeCaseAction videoTitle="V" state={{ kind: 'resume', roomId: 1, attemptId: 'open' }} onStart={onStart} onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume practice: V' }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('open'));
    expect(onStart).not.toHaveBeenCalled();
  });

  it('starts a new attempt, shows loading/disabled state, then opens it', async () => {
    let finish!: (id: string) => void;
    const onStart = vi.fn(() => new Promise<string>((resolve) => { finish = resolve; }));
    const onOpen = vi.fn();
    render(<PracticeCaseAction videoTitle="V" state={{ kind: 'start', roomId: 7, completedAttempts: 1 }} onStart={onStart} onOpen={onOpen} newId={() => 'id-1'} />);
    expect(screen.getByText(/completed attempts and feedback are kept/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Practice this case: V' }));
    const busy = await screen.findByRole('button', { name: 'Practice this case: V' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveTextContent('Opening…');
    finish('id-1');
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('id-1'));
    expect(onStart).toHaveBeenCalledWith(7, 'id-1');
  });

  it('shows an error with retry and reuses the same attempt id on retry', async () => {
    const ids = ['first', 'second'];
    const onStart = vi.fn()
      .mockRejectedValueOnce(new PracticeCaseError('This practice case is not ready yet.'))
      .mockResolvedValueOnce('first');
    const onOpen = vi.fn(); const onFailure = vi.fn();
    render(<PracticeCaseAction videoTitle="V" state={{ kind: 'start', roomId: 7, completedAttempts: 0 }} onStart={onStart} onOpen={onOpen} onFailure={onFailure} newId={() => ids.shift()!} />);
    fireEvent.click(screen.getByRole('button', { name: 'Practice this case: V' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This practice case is not ready yet.');
    expect(onFailure).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /Retry/ }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith('first'));
    expect(onStart.mock.calls.map((call) => call[1])).toEqual(['first', 'first']);
  });
});

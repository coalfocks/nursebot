import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FeedbackSidebar } from './FeedbackSidebar';

afterEach(cleanup);
describe('failed feedback recovery', () => {
  it('offers a retry when generation failed without scores', () => {
    const retry = vi.fn();
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'failed', communication_score: null, mdm_score: null } as never} onRetryFeedback={retry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Retry feedback generation' }));
    expect(retry).toHaveBeenCalledOnce();
  });
  it('prevents repeated retry while a retry is running', () => {
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'failed', communication_score: null, mdm_score: null } as never} onRetryFeedback={() => {}} retryingFeedback />);
    expect(screen.getByRole('button', { name: 'Retrying feedback…' })).toBeDisabled();
  });
});

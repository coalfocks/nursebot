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
  it('explains an unscored attempt with no learner actions instead of an error', () => {
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'completed', technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' }, communication_score: null, mdm_score: null } as never} />);
    expect(screen.getByText('No score assigned')).toBeInTheDocument();
    expect(screen.getByText(/No learner actions were recorded after the first nurse page/)).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong generating feedback')).toBeNull();
  });
  it('offers the full review for an ungraded attempt (the dedicated review page handles it)', () => {
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'completed', technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' }, communication_score: null, mdm_score: null } as never} />);
    expect(screen.getByRole('button', { name: 'View full review' })).toBeInTheDocument();
  });
  it('a genuine 0/5 is a graded review, never "No score assigned"', () => {
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'completed', technical_incomplete: false, communication_score: 0, mdm_score: 0 } as never} />);
    expect(screen.getByText('Feedback ready')).toBeInTheDocument();
    expect(screen.queryByText('No score assigned')).toBeNull();
  });
  it('keeps the first-page message for a technically incomplete attempt', () => {
    render(<FeedbackSidebar assignment={{ id: 'assignment', status: 'completed', feedback_status: 'completed', technical_incomplete: true, feedback_debrief: {}, communication_score: null, mdm_score: null } as never} />);
    expect(screen.getByText(/first nurse page was not recorded/)).toBeInTheDocument();
  });
});

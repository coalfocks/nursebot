import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { OpenMonitorAction } from './OpenMonitorAction';

describe('OpenMonitorAction', () => {
  it('renders nothing when Monitoring is not enabled for the attempt', () => {
    const { container } = render(<OpenMonitorAction enabled={false} onOpen={() => {}} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('button', { name: /open monitor/i })).toBeNull();
  });

  it('shows "Open monitor" when enabled and opens the Monitoring tab on click', () => {
    const onOpen = vi.fn();
    render(<OpenMonitorAction enabled onOpen={onOpen} />);
    fireEvent.click(screen.getByRole('button', { name: /open monitor/i }));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

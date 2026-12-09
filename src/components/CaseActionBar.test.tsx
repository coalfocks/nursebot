import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { CaseActionBar, type CaseActionBarProps } from './CaseActionBar';

const baseProps = (): CaseActionBarProps => ({
  onBedside: vi.fn(),
  onConsult: vi.fn(),
  onOpenEmr: vi.fn(),
  onComplete: vi.fn(),
  bedsideTitle: 'Go to bedside',
  emrTitle: 'Open EMR for this room',
  emrDisabled: false,
  emrLoading: false,
  completeDisabled: false,
  isCompleting: false,
  emrStatusLabel: 'EMR linked',
});

describe('CaseActionBar', () => {
  it('groups bedside, consult and EMR together with completion last', () => {
    render(<CaseActionBar {...baseProps()} />);
    const toolbar = screen.getByRole('toolbar', { name: 'Case actions' });
    const names = within(toolbar).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(names).toEqual(['Go to Bedside', 'Consultant Portal', 'Open EMR', 'Complete']);

    const clinical = within(toolbar).getByRole('group', { name: 'Clinical actions' });
    expect(within(clinical).queryByRole('button', { name: /complete/i })).toBeNull();
  });

  it('routes each action to its own handler', () => {
    const props = baseProps();
    render(<CaseActionBar {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Go to Bedside' }));
    fireEvent.click(screen.getByRole('button', { name: 'Consultant Portal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open EMR' }));
    fireEvent.click(screen.getByRole('button', { name: 'Complete' }));
    expect(props.onBedside).toHaveBeenCalledTimes(1);
    expect(props.onConsult).toHaveBeenCalledTimes(1);
    expect(props.onOpenEmr).toHaveBeenCalledTimes(1);
    expect(props.onComplete).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing disabled states for EMR and completion', () => {
    render(<CaseActionBar {...baseProps()} emrDisabled completeDisabled />);
    expect(screen.getByRole('button', { name: 'Open EMR' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Complete' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Go to Bedside' })).toBeEnabled();
  });

  it('omits the consult button when no consult handler is wired', () => {
    const props = baseProps();
    delete props.onConsult;
    render(<CaseActionBar {...props} />);
    expect(screen.queryByRole('button', { name: 'Consultant Portal' })).toBeNull();
  });
});

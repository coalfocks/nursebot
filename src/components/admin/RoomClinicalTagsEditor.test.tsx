import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import RoomClinicalTagsEditor from './RoomClinicalTagsEditor';

describe('Room clinical tags editor', () => {
  it('adds a new label, reuses an existing one, removes a label, and saves once', async () => {
    const user = userEvent.setup();
    const save = vi.fn(async (labels: string[]) => labels);
    render(<RoomClinicalTagsEditor labels={['Pulmonary']} suggestions={['Cardiology', 'Pulmonary']} onSave={save} />);
    const input = screen.getByLabelText('Clinical tag');
    await user.type(input, 'cardiology');
    await user.click(screen.getByRole('button', { name: 'Add tag' }));
    await user.type(input, 'Heart failure');
    await user.keyboard('{Enter}');
    await user.click(screen.getByRole('button', { name: 'Remove Pulmonary' }));
    await user.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(save).toHaveBeenCalledExactlyOnceWith(['Cardiology', 'Heart failure'], ['Pulmonary']);
    expect(await screen.findByRole('status')).toHaveTextContent('Tags saved');
    expect(within(screen.getByRole('list', { name: 'Clinical tags' })).getAllByRole('listitem')).toHaveLength(2);
  });
});

it('limits each room to three topics without silently trimming existing labels', async () => {
  const user = userEvent.setup();
  const save = vi.fn(async (items: string[]) => items);
  render(<RoomClinicalTagsEditor labels={['A','B','C','D']} suggestions={[]} onSave={save} />);
  const input = screen.getByLabelText('Clinical tag');
  expect(input).toBeDisabled();
  await user.click(screen.getByRole('button', {name:'Remove D'}));
  expect(input).toBeDisabled();
  await user.click(screen.getByRole('button', {name:'Remove C'}));
  await user.type(input,'Diuresis{Enter}');
  expect(input).toBeDisabled();
  await user.click(screen.getByRole('button',{name:'Save tags'}));
  expect(save).toHaveBeenCalledWith(['A','B','Diuresis'],['A','B','C','D']);
});

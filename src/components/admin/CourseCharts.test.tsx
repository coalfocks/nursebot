import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { CourseCharts } from './CourseCharts';
const rpc = vi.hoisted(() => vi.fn());
vi.mock('../../lib/supabase', () => ({supabase:{rpc}}));
const entry = {patient:'test',rooms:[5],label:'Case A',age:2,dob:'2022-03-16',expected:16,kg:12};
const upload = () => fireEvent.change(screen.getByLabelText('Preview reviewed chart file'), {
  target:{files:[new File([JSON.stringify([entry])],'charts.json')]}
});
const result = {data:[{patient:'test',dob:'2024-09-16',kg:12}],error:null};
it('requires preview and a separate click, never retries an uncertain write',async () => {
  rpc.mockResolvedValueOnce(result).mockRejectedValueOnce(new Error('timeout'));
  render(<CourseCharts refresh={vi.fn()} />);
  upload();
  const apply = await screen.findByText('Apply to 1 shared charts');
  expect(rpc.mock.calls[0][1].p_apply).toBe(false);
  expect(screen.getByText('16 → 12')).toBeInTheDocument();
  fireEvent.click(apply);
  await screen.findByText(/Save could not be confirmed/);
  expect(rpc.mock.calls[1][1].p_apply).toBe(true);
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(screen.queryByText('Apply to 1 shared charts')).toBeNull();
});
it('does not offer to save a mismatched preview',async () => {
  rpc.mockResolvedValueOnce({data:[],error:null});
  render(<CourseCharts refresh={vi.fn()} />);
  upload();
  await screen.findByText(/Preview unavailable/);
  expect(screen.queryByText('Apply to 1 shared charts')).toBeNull();
});

import { chartEventTime } from './studentDisplayTime';

// Imported authoring timestamps are not the simulation clock. Never infer completion
// from a timestamp: pending orders must remain pending even when metadata is old.
export function imagingDisplayTime(value: string | null | undefined, anchor: string | null | undefined,
  current: boolean, completed: boolean) {
  const label = chartEventTime(value, anchor, 'Current');
  if (!['Not recorded', 'Time unavailable', 'Chart history'].includes(label)) return label;
  return current ? 'Current' : completed ? 'Previously completed' : 'Pending';
}

// Only author-supplied simulation offsets describe historical study age.
// A storage timestamp is never an encounter clock.
export function imagingDisplayTime(current:boolean, completed:boolean, minutes?:number) {
  if (current) return 'Current';
  if (!completed) return 'Pending';
  if (!minutes || minutes < 1 || !Number.isInteger(minutes)) return 'Completed';
  const h = Math.floor(minutes / 60), m = minutes % 60;
  const duration = [h && h + (h === 1 ? ' hour' : ' hours'), m && m + (m === 1 ? ' minute' : ' minutes')].filter(Boolean).join(' ');
  return 'Completed · ' + duration + ' ago';
}

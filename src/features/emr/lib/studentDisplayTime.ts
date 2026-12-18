const HOUR_MS = 3_600_000;

export const firstRuntimeTime = (timestamps: Array<string | null | undefined>) => {
  const valid = timestamps
    .filter((value): value is string => Boolean(value) && Number.isFinite(Date.parse(value as string)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return valid[0] ?? null;
};

export const formatStudentRelativeTime = (value?: string | null, caseClock?: string | null) => {
  if (!value || !caseClock) return 'Now';
  const deltaHours = Math.round((Date.parse(caseClock) - Date.parse(value)) / HOUR_MS);
  if (!Number.isFinite(deltaHours) || deltaHours <= 0) return 'Now';
  if (deltaHours >= 24 && deltaHours % 24 === 0) {
    const days = deltaHours / 24;
    return `${days} day${days === 1 ? '' : 's'} prior`;
  }
  return `${deltaHours} hour${deltaHours === 1 ? '' : 's'} prior`;
};

export const formatPriorOffsetHours = (hours?: number | null) => {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return 'Time unavailable';
  const rounded = Math.round(hours);
  if (rounded <= 0) return 'Now';
  if (rounded >= 24 && rounded % 24 === 0) {
    const days = rounded / 24;
    return `${days} day${days === 1 ? '' : 's'} prior`;
  }
  return `${rounded} hour${rounded === 1 ? '' : 's'} prior`;
};

// Preserve minute-level gaps for collected/resulted pairs. A timestamp from an unrelated
// authoring year must not become months of simulated hospital time.
export const chartEventTime = (value?: string | null, anchor?: string | null, reference = 'Encounter') => {
  if (!value) return 'Not recorded';
  const diff = Date.parse(value) - Date.parse(anchor ?? '');
  if (!Number.isFinite(diff)) return 'Time unavailable';
  if (Math.abs(diff) > 31 * 24 * HOUR_MS) return 'Chart history';
  const minutes = Math.round(Math.abs(diff) / 60_000);
  if (!minutes) return reference;
  const interval = [Math.floor(minutes / 60) && Math.floor(minutes / 60) + 'h',
    minutes % 60 && minutes % 60 + 'm'].filter(Boolean).join(' ');
  return diff < 0 ? interval + ' prior' : reference + ' +' + interval;
};

// A legacy heading can contain an authoring timestamp. Preserve encounter labels,
// narrative and dates of birth. Never use a formatted heading for persistence.
export const hasCalendarDate = (value: string) =>
  /\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})(?=\b|T\d)/.test(value) ||
  /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}\b/i.test(value);

/** Clinical source timestamps and in-attempt notes belong to different clocks. */
export function writtenTime(timestamp?: string, start?: string, origin = 'Admission') {
  const delta = Date.parse(timestamp ?? '') - Date.parse(start ?? '');
  if (!Number.isFinite(delta) || Math.abs(delta) > 31 * 24 * HOUR_MS) return 'Time unavailable';
  return chartEventTime(timestamp, start, origin);
}

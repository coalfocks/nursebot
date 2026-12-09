/**
 * Calendar-date parts for a date of birth. A date-only DOB ("2000-06-15") is a
 * calendar date, not an instant: it must never be shifted by the viewer's
 * timezone. `new Date("2000-06-15")` parses as UTC midnight, so reading local
 * fields back off it gives the previous day for any timezone behind UTC
 * (e.g. America/Phoenix) and can flip the age by one on the birthday.
 */
const parseCalendarDate = (value: string): { year: number; month: number; day: number } | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(value.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    // Reject impossible dates such as 2000-02-31 or 2000-13-01.
    const check = new Date(Date.UTC(year, month, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month || check.getUTCDate() !== day) return null;
    return { year, month, day };
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return { year: parsed.getFullYear(), month: parsed.getMonth(), day: parsed.getDate() };
};

/** Whole years between a date of birth and `today` (local calendar date); null when unknown/invalid. */
export const ageFromDateOfBirth = (dateOfBirth?: string | null, today = new Date()): number | null => {
  if (!dateOfBirth) return null;
  const dob = parseCalendarDate(dateOfBirth);
  if (!dob) return null;
  let age = today.getFullYear() - dob.year;
  const hadBirthday = today.getMonth() > dob.month || (today.getMonth() === dob.month && today.getDate() >= dob.day);
  if (!hadBirthday) age -= 1;
  return Math.max(age, 0);
};

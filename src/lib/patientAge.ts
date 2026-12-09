/** Whole years between a date of birth and `today`; null when unknown/invalid. */
export const ageFromDateOfBirth = (dateOfBirth?: string | null, today = new Date()): number | null => {
  if (!dateOfBirth) return null;
  const dob = new Date(dateOfBirth);
  if (Number.isNaN(dob.getTime())) return null;
  let age = today.getFullYear() - dob.getFullYear();
  const hadBirthday =
    today.getMonth() > dob.getMonth() || (today.getMonth() === dob.getMonth() && today.getDate() >= dob.getDate());
  if (!hadBirthday) age -= 1;
  return Math.max(age, 0);
};

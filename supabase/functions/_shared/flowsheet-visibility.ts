// Server-side (service role) mirror of the vitals flowsheet attempt read (emr_vitals_flowsheet_attempt_rows +
// resolveFlowsheetVitals): service-role reads bypass RLS, so a report about one attempt must apply the same rules itself.
//   * exact-room flowsheet rows only in their own room
//   * flowsheet rows (effective_from set) only if effective at the attempt's Case Start; unknown start = none (fail closed)
//   * a visible correction in the attempt's room replaces the row it corrects (no double count of original + correction)
// Legacy rows (no flowsheet columns, or effective_from null) pass through unchanged.
export type FlowsheetVisibilityRow = {
  id: string;
  room_id: number | null;
  corrects_vital_id?: string | null;
  effective_from?: string | null;
  flowsheet_exact_room?: boolean | null;
};

export const filterVitalsVisibleToAttempt = <T extends FlowsheetVisibilityRow>(
  rows: T[],
  attempt: { roomId: number | null; caseStartedAt: string | null },
): T[] => {
  const startMs = attempt.caseStartedAt ? Date.parse(attempt.caseStartedAt) : Number.NaN;
  const visible = rows.filter((row) => {
    if (row.flowsheet_exact_room && row.room_id !== attempt.roomId) return false;
    if (row.effective_from === null || row.effective_from === undefined) return true;
    if (!Number.isFinite(startMs)) return false;
    const effectiveMs = Date.parse(row.effective_from);
    return Number.isFinite(effectiveMs) && effectiveMs <= startMs;
  });
  const superseded = new Set(
    visible
      .filter((row) => row.corrects_vital_id && row.room_id === attempt.roomId)
      .map((row) => row.corrects_vital_id as string),
  );
  return visible.filter((row) => !superseded.has(row.id));
};

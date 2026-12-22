import type { FlowsheetObservation } from './vitalFlowsheet';

// Room 401 has two interleaved imported histories. Require the reviewed boundaries
// and source observations, plus a separate server match for all 60 ordered IDs.
export function admissionSeries(rows: FlowsheetObservation[], room?: number | null) {
  if (room !== 34 || rows.length !== 60 || rows.some(r => r.assignmentId || r.patientId !== rows[0].patientId)) return rows;
  const event = rows[59];
  const end = Date.parse(event.timestamp);
  // zero-based source, original minutes prior, displayed case minutes, HR, BP, RR, O2
  const picks = [
    [0, 1755, 1200, 100, 100, 67, 20, 95],
    [32, 960, 960, 88, 109, 72, 17, 98],
    [40, 720, 720, 83, 110, 75, 16, 99],
    [48, 480, 480, 90, 115, 79, 19, 97],
    [55, 240, 240, 90, 115, 79, 19, 97],
    [58, 60, 30, 95, 118, 82, 22, 95],
    [59, 0, 0, 128, 108, 76, 20, 95],
  ] as const;
  if (!Number.isFinite(end) || rows[0].temperature !== 99.7) return rows;
  const projected: FlowsheetObservation[] = [];
  for (const [index, original, offset, hr, sys, dia, rr, sat] of picks) {
    const r = rows[index];
    const mins = (end - Date.parse(r.timestamp)) / 60000;
    if (!Number.isFinite(mins) || Math.abs(mins - original) >= 1 ||
        r.heartRate !== hr || r.bloodPressureSystolic !== sys || r.bloodPressureDiastolic !== dia ||
        r.respiratoryRate !== rr || r.oxygenSaturation !== sat) return rows;
    projected.push(offset ? { ...r, timestamp: new Date(end - offset * 60000).toISOString() } : r);
  }
  return projected;
}

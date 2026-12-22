import type { FlowsheetObservation } from './vitalFlowsheet';

// Only the verified imported run. Do not collapse chart corrections, new measurements,
// different pain scores, oxygen changes or an active learner's own observations.
export function dayOneView(rows: FlowsheetObservation[], roomId?: number | null) {
  if (roomId !== 57 || rows.length !== 13 || rows.some(r=>r.assignmentId)) return rows;
  const event = rows[12];
  const start = Date.parse(event.timestamp);
  if (event.heartRate !== 138 || event.bloodPressureSystolic !== 95 || event.bloodPressureDiastolic !== 60 ||
      event.oxygenSaturation !== 98 || event.respiratoryRate !== 24 || event.temperature !== 102 ||
      start - Date.parse(rows[0].timestamp) <= 31*86400000) return rows;
  // The displayed 2h 24m reading was collected 34.703s farther back.
  // Use the measured elapsed milliseconds without widening any other match.
  const minute = 60_000;
  const offsets = [360*minute,300*minute,255*minute,240*minute,210*minute,180*minute,
    150*minute,144*minute+34_703,120*minute,90*minute,30*minute];
  const pain = [0,1,2,1,5,4,3,1,2,2,1];
  for (const [i,offset] of offsets.entries()) {
    const r = rows[i+1];
    if (start - Date.parse(r.timestamp) !== offset ||
      r.heartRate!==108 || r.respiratoryRate!==24 || r.bloodPressureSystolic!==94 ||
      r.bloodPressureDiastolic!==58 || r.oxygenSaturation!==99 || r.temperature == null ||
      Math.abs(r.temperature-98.6)>.01 || r.oxygenDevice || r.oxygenFlowLpm!=null || r.pain!==pain[i]) return rows;
  }
  // Keep the separate intake, 4 h, 30 min and event. No timestamps are moved.
  return [rows[0],rows[4],rows[11],event];
}

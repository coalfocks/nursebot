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
  const minutes = [360,300,255,240,210,180,150,144,120,90,30];
  const pain = [0,1,2,1,5,4,3,1,2,2,1];
  for (const [i,m] of minutes.entries()) {
    const r = rows[i+1];
    if (Math.abs(start-Date.parse(r.timestamp)-m*60000)>1000 ||
      r.heartRate!==108 || r.respiratoryRate!==24 || r.bloodPressureSystolic!==94 ||
      r.bloodPressureDiastolic!==58 || r.oxygenSaturation!==99 || r.temperature == null ||
      Math.abs(r.temperature-98.6)>.01 || r.oxygenDevice || r.oxygenFlowLpm!=null || r.pain!==pain[i]) return rows;
  }
  // Keep the separate intake, 4 h, 30 min and event. No timestamps are moved.
  return [rows[0],rows[4],rows[11],event];
}

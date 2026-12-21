import type { MedicalOrder, Patient } from './types';

export interface VitalSchedule { label: string; hours?: number; extra?: boolean }

// Read the explicit order only. Never derive a clinical order from the spacing of past observations.
export function vitalSchedule(orders: MedicalOrder[], patient: Pick<Patient, 'id' | 'roomId' | 'room'>): VitalSchedule {
  const checks = new Map<string, number | undefined>();
  let extra = false;
  let conflict = false;
  const stage = patient.room?.replace(/\s/g, '').toUpperCase();
  for (const order of orders) {
    if (order.status !== 'Active' || order.deletedAt || order.patientId !== patient.id ||
      (order.roomId != null && order.roomId !== patient.roomId) ||
      !['General', 'Nursing'].includes(order.category)) continue;
    const text = [order.orderName, order.instructions].filter(Boolean).join(' ');
    const match = /\b(?:vital\s*signs?|vitals|VS)\b/i.exec(text);
    if (!match) continue;
    if (stage === 'L&D05C' && /labor induction/i.test(text)) {
      conflict = true;
      continue;
    }
    const clause = text.slice(match.index).split(/[.;\n]/)[0];
    // A routine care order may mention a transfusion in an unrelated sentence.
    if (/\b(?:transfusion|blood product)\b/i.test(order.orderName + ' ' + clause)) {
      extra = true;
      continue;
    }
    if (/\b(?:as needed|prn|recheck|reassess)\b/i.test(clause)) extra = true;
    const timing = clause + ' ' + (order.frequency ?? '');
    const interval = /\b(?:q\.?|every)\s*(\d{1,2})\s*(h(?:ours?|rs?)?|min(?:ute)?s?)\b/i.exec(timing);
    if (interval && Number(interval[1]) > 0) {
      const unit = /^h/i.test(interval[2]) ? 'h' : 'min';
      const hours = unit === 'h' ? Number(interval[1]) : undefined;
      checks.set((/at least/i.test(clause) ? 'At least ' : '') + 'q' + interval[1] + unit, hours);
    } else if (/(?:each|every|per|q)\s*shift/i.test(timing)) checks.set('Each shift', undefined);
    else if (/protocol/i.test(timing)) checks.set('Per protocol', undefined);
    else if (/\bdaily\b/i.test(timing)) checks.set('Daily', 24);
  }
  if (conflict || checks.size > 1) return { label: 'Review active orders' };
  const [label, hours] = [...checks][0] ?? ['No fixed interval documented', undefined];
  return { label, hours, extra };
}

export function collectionLabel(value?: string, anchor?: string) {
  const seconds = Math.round((Date.parse(anchor ?? '') - Date.parse(value ?? '')) / 1000);
  if (!Number.isFinite(seconds)) return 'Time unavailable';
  if (!seconds) return 'Latest';
  if (Math.abs(seconds) > 31 * 86400) return seconds > 0 ? 'Earlier series' : 'Later series';
  const n = Math.abs(seconds);
  const elapsed = [Math.floor(n / 3600) && Math.floor(n / 3600) + 'h',
    Math.floor(n / 60) % 60 && Math.floor(n / 60) % 60 + 'm',
    n < 60 && n + 's'].filter(Boolean).join(' ');
  return elapsed + (seconds > 0 ? ' earlier' : ' later');
}

export function priorCollectionTime(offset: string, anchor: number, later = false, unit: 'hours' | 'minutes' = 'hours') {
  if (!/^\d{1,3}(?:\.\d{1,3})?$/.test(offset.trim()) || !Number.isFinite(anchor)) return null;
  return new Date(anchor + (later ? 1 : -1) * Math.round(Number(offset) * (unit === 'minutes' ? 60000 : 3600000))).toISOString();
}

export function nextOpenOffset(hours: number, anchor: number, times: string[]) {
  if (!Number.isFinite(hours) || hours <= 0) return '';
  const used = new Set(times.map(time => Date.parse(time)));
  for (let offset = hours; offset <= 999; offset += hours) {
    if (!used.has(anchor - offset * 3600000)) return String(offset);
  }
  return '';
}

/**
 * Imported charts can contain several disconnected recording windows. Keep real
 * spacing within each window without implying a continuous months-long stay.
 * Number vitals in chronological order regardless of the current sort direction.
 */
function timeline(rows: { id: string; timestamp?: string }[], anchor?: string) {
  const result = new Map<string, string>();
  const groups = new Map<string, string>();
  const start = Date.parse(anchor ?? '');
  const ordered = rows.map(row => ({ ...row, ms: Date.parse(row.timestamp ?? '') }))
    .filter(row => Number.isFinite(row.ms))
    .sort((a, b) => a.ms - b.ms || a.id.localeCompare(b.id));
  let series = 0;
  let origin = Number.NaN;
  for (const row of ordered) {
    const label = collectionLabel(row.timestamp, anchor);
    if (!Number.isFinite(start) || (label !== 'Earlier series' && label !== 'Later series')) {
      groups.set(row.id, 'Current series');
      result.set(row.id, label);
      continue;
    }
    if (!Number.isFinite(origin) || row.ms - origin > 31 * 86400000) {
      series++;
      origin = row.ms;
    }
    const prefix = (row.ms < start ? 'Prior' : 'Later') + ' series ' + series;
    groups.set(row.id, prefix);
    const elapsed = collectionLabel(row.timestamp, new Date(origin).toISOString());
    result.set(row.id, prefix + (row.ms === origin ? ' · start' : ' +' + elapsed.replace(/ later$/, '')));
  }
  // Keep separate observations distinguishable even when recorded in the same second.
  const counts = new Map<string, number>();
  for (const label of result.values()) counts.set(label, (counts.get(label) ?? 0) + 1);
  const sequence = new Map<string, number>();
  for (const [id, label] of result) {
    if ((counts.get(label) ?? 0) <= 1) continue;
    const index = (sequence.get(label) ?? 0) + 1;
    sequence.set(label, index);
    result.set(id, label + ' · ' + index);
  }
  return { groups, label: (row: { id: string; timestamp?: string }) => result.get(row.id) ?? collectionLabel(row.timestamp, anchor) };
}

export function collectionTimeline(rows: { id: string; timestamp?: string }[], anchor?: string) {
  return timeline(rows, anchor).label;
}

// Each recording window has its own elapsed axis. Untimed readings remain in the table only.
export function trendSeries<T extends { id: string; timestamp?: string }>(rows: T[], anchor?: string) {
  const { groups, label } = timeline(rows, anchor);
  const windows = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.id);
    if (!group) continue;
    if (!windows.has(group)) windows.set(group, []);
    windows.get(group)!.push(row);
  }
  return Array.from(windows, ([name, entries]) => {
    const ms = (row: T) => Date.parse(row.timestamp!);
    entries.sort((a, b) => ms(a) - ms(b) || a.id.localeCompare(b.id));
    const start = ms(entries[0]);
    return { name, start, points: entries.map(row => ({ row, label: label(row), seconds: (ms(row) - start) / 1000 })) };
  }).sort((a, b) => b.start - a.start);
}

export function oxygenAtCollection(vital: { oxygenDevice?: string; oxygenFlowLpm?: number }) {
  return [vital.oxygenDevice?.trim(), vital.oxygenFlowLpm != null ? vital.oxygenFlowLpm + ' L/min' : ''].filter(Boolean).join(' · ');

}

// The three teaching stages share an induction template. Keep A/B and the
// source intact. Reconcile only the original active template in postpartum C.
export function stageMonitoring(orders: MedicalOrder[], patient: Pick<Patient, 'id' | 'room' | 'roomId'>,
  assignmentId?: string, startedAt?: string) {
  if (patient.roomId !== 41 || patient.room?.replace(/\s/g, '').toUpperCase() !== 'L&D05C' ||
      (assignmentId && !(Date.parse(startedAt ?? '') >= Date.parse('2026-12-18T18:00:00Z')))) return orders;
  const title = 'Nursing - Labor induction and gestational hypertension monitoring';
  const template = "Order for: Labor induction and gestational hypertension monitoring\nRequested action: Continuous electronic fetal and uterine monitoring. Maternal vital signs and blood pressure per labor protocol; assess headache, visual changes, RUQ/epigastric pain and dyspnea. Notify OB promptly for sustained BP >=160 systolic or >=110 diastolic, abnormal fetal tracing or new preeclampsia symptoms. Maintain IV access, intake/output, clear liquid diet while in labor, activity with assistance.";
  const updated = 'Nursing - Postpartum blood pressure and maternal monitoring';
  if (orders.some(o => o.patientId === patient.id && o.orderName === updated && !o.deletedAt)) return orders;
  return orders.map(order => {
    if (order.category !== 'Nursing' || order.status !== 'Active' || order.deletedAt ||
        order.assignmentId || order.overrideScope === 'assignment' || order.patientId !== patient.id ||
        (order.roomId != null && order.roomId !== patient.roomId) || order.orderName !== title ||
        order.priority !== 'Routine' || order.instructions !== template) return order;
    return { ...order, orderName: updated, instructions:
      'Maternal vital signs and blood pressure per postpartum hypertension protocol. Assess headache, visual changes, epigastric or right upper quadrant pain and dyspnea. Monitor respiratory rate, oxygen saturation, reflexes and urine output per magnesium protocol while receiving magnesium. Maintain IV access and record intake and output. Notify OB promptly for sustained BP >=160 systolic or >=110 diastolic or new preeclampsia symptoms. Activity with assistance.' };
  });
}

// A proposal only. The author confirms that these were routine observations, that
// the last row is the event and that the resulting history fits the admission.
export function routineHistory<T extends { id: string; timestamp: string; assignmentId?: string | null }>(rows: T[]) {
  const current = [...rows].sort((a,b) => Date.parse(b.timestamp) - Date.parse(a.timestamp));
  const event = Date.parse(current[0]?.timestamp);
  const series = current.filter(row => event - Date.parse(row.timestamp) <= 31 * 86400000);
  if (rows.some(row => row.assignmentId || !Number.isFinite(Date.parse(row.timestamp))) ||
      series.length < 3 || series.length > 96 ||
      series.some((row,i) => i && Date.parse(row.timestamp) === Date.parse(series[i-1].timestamp))) return [];
  const proposal = series.map((row, i) => {
    const timestamp = new Date(event - (i === 0 ? 0 : i === 1 ? 30 : (i - 1) * 240) * 60000).toISOString();
    return { row, timestamp, changed: Date.parse(row.timestamp) !== Date.parse(timestamp) };
  });
  return proposal.some(p => p.changed) ? proposal : [];
}

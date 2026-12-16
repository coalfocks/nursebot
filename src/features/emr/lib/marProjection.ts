import type { MarAdministrationEvent, MedicalOrder, Patient } from './types';

export const medicationOrderCategory = (order: MedicalOrder): MarAdministrationEvent['category'] => {
  const frequency = (order.frequency ?? '').trim().toLowerCase();
  const instructions = (order.instructions ?? '').trim().toLowerCase();
  if (frequency === 'prn' || frequency.includes(' prn') || instructions.includes('prn')) return 'prn';
  if (/^once$|one[- ]?time/.test(frequency)) return 'one_time';
  return 'scheduled';
};

export type MarMedicationRow = {
  key: string;
  order?: MedicalOrder;
  representative: MarAdministrationEvent;
  administrations: MarAdministrationEvent[];
  orderOnly: boolean;
};

/**
 * Orders are medication identity/metadata. Only persisted MAR events belong
 * in administrations; an order without events must never become a fake dose.
 */
export function projectMedicationRows(
  events: MarAdministrationEvent[],
  orders: MedicalOrder[],
  patient: Patient,
  caseVersion: string | null | undefined,
  categoryFilter: 'all' | MarAdministrationEvent['category'],
  search: string,
): MarMedicationRow[] {
  const grouped = new Map<string, { order?: MedicalOrder; administrations: MarAdministrationEvent[] }>();
  const normalizedSearch = search.trim().toLowerCase();
  const matches = (name: string, category: MarAdministrationEvent['category']) =>
    (categoryFilter === 'all' || category === categoryFilter) &&
    (!normalizedSearch || name.toLowerCase().includes(normalizedSearch));

  // Filter the medication as a unit. A filtered-out order must not reappear
  // under an old administration name with different dose or route metadata.
  const orderIds = new Set(orders.map(order => order.id));
  for (const order of orders) {
    if (matches(order.orderName, medicationOrderCategory(order))) {
      grouped.set(order.id, { order, administrations: [] });
    }
  }
  for (const event of events) {
    const key = event.orderId ?? `manual:${event.medicationName}`;
    const knownOrder = event.orderId && orderIds.has(event.orderId);
    if (knownOrder ? !grouped.has(key) : !matches(event.medicationName, event.category)) continue;
    const row = grouped.get(key) ?? { administrations: [] };
    row.administrations.push(event);
    grouped.set(key, row);
  }

  return Array.from(grouped.entries()).map(([key, row]) => {
    const category = row.order ? medicationOrderCategory(row.order) : row.administrations[0]?.category ?? 'scheduled';
    // Order metadata is authoritative for the current medication summary.
    // Historical administrations may intentionally contain an older dose or
    // route and must remain history, never overwrite today's order summary.
    const representative = row.order ? {
      id: `order-row:${key}`,
      patientId: row.order.patientId,
      roomId: row.order.roomId ?? patient.roomId ?? 0,
      assignmentId: row.order.assignmentId ?? null,
      orderId: row.order.id,
      caseVersion,
      occurrenceKey: `order-row:${key}`,
      relativeOffsetHours: null,
      administeredAt: null,
      medicationName: row.order.orderName,
      orderedDose: row.order.dose ?? null,
      administeredDose: null,
      unit: null,
      route: row.order.route ?? null,
      frequency: row.order.frequency ?? null,
      category,
      status: 'Not documented' as const,
      source: 'authored_scenario' as const,
    } : row.administrations.find((event) => event.status === 'Given') ?? row.administrations[0] ?? {
      id: `order-row:${key}`,
      patientId: row.order?.patientId ?? patient.id,
      roomId: row.order?.roomId ?? patient.roomId ?? 0,
      assignmentId: row.order?.assignmentId ?? null,
      orderId: row.order?.id ?? null,
      caseVersion,
      occurrenceKey: `order-row:${key}`,
      relativeOffsetHours: null,
      administeredAt: null,
      medicationName: row.order?.orderName ?? 'Medication',
      orderedDose: row.order?.dose ?? null,
      administeredDose: null,
      unit: null,
      route: row.order?.route ?? null,
      frequency: row.order?.frequency ?? null,
      category,
      status: 'Not documented' as const,
      source: 'authored_scenario' as const,
    };
    return {
      key,
      order: row.order,
      representative,
      administrations: [...row.administrations].sort((a, b) => (b.relativeOffsetHours ?? -1) - (a.relativeOffsetHours ?? -1)),
      orderOnly: row.administrations.length === 0 && Boolean(row.order),
    };
  }).sort((a, b) => a.representative.medicationName.localeCompare(b.representative.medicationName));
}

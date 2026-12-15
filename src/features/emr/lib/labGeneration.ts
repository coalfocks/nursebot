import { instantLabs, labTypeByName, pendingLabs } from './labCatalog';
import type { LabResult } from './types';

export type RequestedLab = { testName: string; unit: string; referenceRange: string };

export const normalizeLabName = (value: string) => value.toLowerCase().replace(/[–—]/g, '-').replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const canonicalLabKey = (value: string) => {
  const normalized = normalizeLabName(value);
  const aliases: Record<string, string> = {
    wbc: 'white blood cell count',
    'white blood cells': 'white blood cell count',
    hgb: 'hemoglobin',
    hct: 'hematocrit',
    plt: 'platelets',
    bicarbonate: 'co2',
    'co2 bicarbonate': 'co2',
    'blood urea nitrogen': 'bun',
    'blood glucose': 'glucose',
    na: 'sodium',
    k: 'potassium',
    cl: 'chloride',
    ca: 'calcium',
    creat: 'creatinine',
    alp: 'alkaline phosphatase',
    bilirubin: 'total bilirubin',
    cr: 'creatinine',
  };
  return aliases[normalized] ?? normalized;
};
const catalogNames = (names: string[]) => new Set(names.map(normalizeLabName));
const instantNames = catalogNames(instantLabs);
const pendingNames = catalogNames(pendingLabs);

export const isPendingLab = (orderName: string) => pendingNames.has(normalizeLabName(orderName)) || labTypeByName.get(orderName.trim()) === 'pending';
export const isInstantLab = (orderName: string) => {
  const normalized = normalizeLabName(orderName);
  const panelAlias = ['cbc', 'complete blood count', 'basic metabolic panel', 'bmp', 'comprehensive metabolic panel', 'cmp']
    .some((alias) => normalized === alias || normalized.startsWith(`${alias} `));
  return !isPendingLab(orderName) && (panelAlias || instantNames.has(normalized) || labTypeByName.get(orderName.trim()) === 'instant');
};
export const shouldGenerateLabForOrder = (orderName: string, priority: string) => isInstantLab(orderName) && ['Routine', 'Timed', 'STAT'].includes(priority);

export const validateCompleteLabPanel = (requested: RequestedLab[], generated: unknown): LabResult[] => {
  if (!Array.isArray(generated) || generated.length !== requested.length) throw new Error(`Lab generator returned an incomplete panel (${Array.isArray(generated) ? generated.length : 0}/${requested.length}).`);
  const requestedByName = new Map(requested.map((test) => [canonicalLabKey(test.testName), test]));
  const seen = new Set<string>();
  return generated.map((entry, index) => {
    if (!entry || typeof entry !== 'object') throw new Error(`Lab result ${index + 1} is invalid.`);
    const result = entry as Record<string, unknown>;
    const testName = typeof result.testName === 'string' ? result.testName : '';
    const key = canonicalLabKey(testName);
    const expected = requestedByName.get(key);
    if (!expected || seen.has(key)) throw new Error(`Lab generator returned an unexpected or duplicate test: ${testName || index + 1}.`);
    if (!hasLabResultValue(result.value)) throw new Error(`Lab generator returned no value for ${expected.testName}.`);
    seen.add(key);
    return {
      id: typeof result.id === 'string' ? result.id : `generated-lab-${Date.now()}-${index}`,
      patientId: '', testName: expected.testName, value: result.value as string | number,
      unit: typeof result.unit === 'string' ? result.unit : expected.unit,
      referenceRange: typeof result.referenceRange === 'string' ? result.referenceRange : expected.referenceRange,
      status: result.status === 'Abnormal' || result.status === 'Critical' ? result.status : 'Normal',
      collectionTime: typeof result.collectionTime === 'string' ? result.collectionTime : new Date().toISOString(),
      resultTime: typeof result.resultTime === 'string' ? result.resultTime : new Date().toISOString(), orderedBy: 'EMR Auto',
    } as LabResult;
  });
};

// ---------------------------------------------------------------------------------------------------------------
// Exact verification of a panel that is already persisted for ONE order of ONE attempt. A row count is never enough:
// after an uncertain save a duplicate can stand in for a missing test, and a blank value is not a result.
// A valid zero (0, "0") IS a result. Rows must be for exactly this order id and attempt (and patient when known).
// ---------------------------------------------------------------------------------------------------------------
export type LabPanelScope = {
  orderId: string;
  assignmentId: string | null;
  patientId?: string | null;
  /** Expected room/stage of the rows (null = case-level baseline). Omit only when no stage applies. */
  roomId?: number | null;
};
export type LabPanelAssessment = { complete: true } | { complete: false; reason: string };

export const hasLabResultValue = (value: unknown): boolean => {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.trim() !== '';
  return false;
};

export const assessPersistedLabPanel = (requested: RequestedLab[], persisted: readonly LabResult[], scope: LabPanelScope): LabPanelAssessment => {
  if (!Array.isArray(persisted)) return { complete: false, reason: 'results could not be read' };
  const wantedKeys = new Map(requested.map((test) => [canonicalLabKey(test.testName), test.testName]));
  const seen = new Set<string>();
  for (const row of persisted) {
    if (row.sourceOrderId !== scope.orderId) return { complete: false, reason: `a result belongs to a different order (${row.testName || 'unnamed'})` };
    if ((row.assignmentId ?? null) !== (scope.assignmentId ?? null)) return { complete: false, reason: `a result belongs to a different attempt (${row.testName || 'unnamed'})` };
    // When the expected patient is known a row must name exactly that patient: a missing/empty patient id is NOT a match.
    if (scope.patientId && row.patientId !== scope.patientId) {
      return { complete: false, reason: `a result ${row.patientId ? 'belongs to a different patient' : 'has no patient id'} (${row.testName || 'unnamed'})` };
    }
    if (scope.roomId !== undefined && (row.roomId ?? null) !== (scope.roomId ?? null)) return { complete: false, reason: `a result belongs to a different stage (${row.testName || 'unnamed'})` };
    // A canceled, rejected or pending row is not a result and never counts toward completion (nor does a deleted one).
    if (row.deletedAt) return { complete: false, reason: `a result was deleted (${row.testName || 'unnamed'})` };
    if (row.status === 'Pending' || (row.lifecycleStatus && !['resulted', 'corrected'].includes(row.lifecycleStatus))) {
      return { complete: false, reason: `a result is ${row.lifecycleStatus ?? 'pending'}, not resulted (${row.testName || 'unnamed'})` };
    }
    const key = canonicalLabKey(row.testName ?? '');
    if (!wantedKeys.has(key)) return { complete: false, reason: `unexpected test ${row.testName || 'unnamed'}` };
    if (seen.has(key)) return { complete: false, reason: `duplicate result for ${wantedKeys.get(key)}` };
    if (!hasLabResultValue(row.value)) return { complete: false, reason: `no value for ${wantedKeys.get(key)}` };
    seen.add(key);
  }
  const missing = [...wantedKeys.entries()].filter(([key]) => !seen.has(key)).map(([, name]) => name);
  if (missing.length) return { complete: false, reason: `missing ${missing.join(', ')}` };
  return { complete: true };
};

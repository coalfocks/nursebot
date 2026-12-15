// Guard against new per-chart UI state that is not tied to the chart identity (see EmrDashboard "Per-chart UI scope").
// 1) EmrDashboard: page-level React state must be identity-keyed (useEpochState on the chart draft scope) unless it is
//    on the reviewed allowlist below. 2) Every EMR component with local state (useState/useReducer) that EmrDashboard
//    renders, directly or through another EMR component, must sit inside the keyed chart body
//    (data-chart-draft-scope ... end data-chart-draft-scope), so a chart change remounts it.
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const dashboard = readFileSync(join(root, 'pages/EmrDashboard.tsx'), 'utf8');

// Reviewed: not per-chart drafts (refresh counters, tab choice, data stamped with its own key).
const PLAIN_STATE_ALLOWLIST = new Set([
  'labsRefreshToken',
  'imagingRefreshToken',
  'overviewVitalsState', // stamped with the vitals isolation key, read only when it matches
  'userTab', // tab choice is navigation, kept across charts like before
  'assignmentStatus',
  'assignmentStatusKey', // assignmentStatus is read only when this key matches the open attempt
  'assignmentCaseVersion',
  'attemptCheck', // progress of the status re-check for the open attempt; reset with the attempt, replies are sequence-guarded
  'offline', // browser connectivity, not chart content
  '', // [, setIsEnsuringAssignment]
]);
// Reviewed: stateful components rendered outside the chart body on purpose.
const OUTSIDE_SCOPE_ALLOWLIST: Record<string, string> = {
  PatientSidebar: 'patient search belongs to the chart context; keyed by chartEpoch instead',
};

const componentDirs = ['features/emr/components', 'features/emr/monitoring'];
type Source = { file: string; exports: string[]; stateful: boolean; imports: string[] };
const sources: Source[] = componentDirs.flatMap((dir) =>
  readdirSync(join(root, dir))
    .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
    .map((f) => {
      const text = readFileSync(join(root, dir, f), 'utf8');
      const exports = [
        ...Array.from(text.matchAll(/export (?:default )?function (\w+)/g), (m) => m[1]),
        ...Array.from(text.matchAll(/export const (\w+)\s*=/g), (m) => m[1]),
      ];
      const imports = Array.from(text.matchAll(/from '\.\/(\w+)'/g), (m) => `${dir}/${m[1]}.tsx`);
      return { file: `${dir}/${f}`, exports, stateful: /\buse(State|Reducer)\b/.test(text), imports };
    }),
);

describe('per-chart UI state is identity-keyed', () => {
  it('EmrDashboard page-level useState is limited to the reviewed allowlist (use useEpochState for chart drafts)', () => {
    const names = Array.from(dashboard.matchAll(/const \[(\w*),\s*\w+\] = useState\b/g), (m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((n) => !PLAIN_STATE_ALLOWLIST.has(n))).toEqual([]);
    expect(dashboard).toMatch(/useEpochState\(chartDraftRef, chartDraftKey, NO_SECTIONS\)/);
  });

  it('the chart body is keyed by the chart draft scope', () => {
    expect(dashboard).toMatch(/<div key=\{chartDraftKey\} className="main-content relative" data-chart-draft-scope="">/);
  });

  it('stateful EMR components rendered by EmrDashboard live inside the keyed chart body', () => {
    const start = dashboard.indexOf('data-chart-draft-scope=""');
    const end = dashboard.indexOf('end data-chart-draft-scope');
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    const direct = sources.filter((s) => s.exports.some((name) => new RegExp(`<${name}[\\s/>]`).test(dashboard)));
    const outside: string[] = [];
    for (const s of direct) {
      for (const name of s.exports) {
        for (const m of dashboard.matchAll(new RegExp(`<${name}[\\s/>]`, 'g'))) {
          const at = m.index ?? 0;
          if ((at < start || at > end) && s.stateful && !OUTSIDE_SCOPE_ALLOWLIST[name]) outside.push(`${name} (${s.file})`);
        }
      }
    }
    expect(outside).toEqual([]);
    // Nested stateful components are covered only through a parent that is itself inside the keyed body.
    const covered = new Set(direct.filter((s) => !s.exports.some((n) => OUTSIDE_SCOPE_ALLOWLIST[n])).map((s) => s.file));
    for (let changed = true; changed; ) {
      changed = false;
      for (const s of sources) {
        if (!covered.has(s.file)) continue;
        for (const imp of s.imports) {
          if (!covered.has(imp) && sources.some((x) => x.file === imp)) {
            covered.add(imp);
            changed = true;
          }
        }
      }
    }
    const reachableFromSidebar = sources
      .filter((s) => s.exports.some((n) => OUTSIDE_SCOPE_ALLOWLIST[n]))
      .flatMap((s) => s.imports)
      .filter((imp) => sources.find((x) => x.file === imp)?.stateful);
    expect(reachableFromSidebar).toEqual([]);
    // Sanity: the real tab components are found and covered.
    for (const f of ['LabResults.tsx', 'ClinicalNotes.tsx', 'OrdersManagement.tsx', 'OrderEntry.tsx', 'VitalsFlowsheet.tsx', 'MedicationAdministrationRecord.tsx', 'ImagingStudies.tsx', 'AINoteGenerator.tsx', 'EmrMonitoringTab.tsx']) {
      expect([...covered].some((c) => c.endsWith(`/${f}`))).toBe(true);
    }
  });
});

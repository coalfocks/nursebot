import { describe, expect, it } from 'vitest';
import { HANDOFF_MONITORING_CONFIGS, HANDOFF_PATIENTS } from './handoffFixtures';
import { validateHandoffPatient } from '../features/emr/handoff/source';
import { validateConfig } from '../features/emr/monitoring/config';

describe('handoff preview fixtures', () => {
  it('has two three-stage synthetic patients that validate', () => {
    expect(HANDOFF_PATIENTS).toHaveLength(2);
    HANDOFF_PATIENTS.forEach((p) => { expect(p.stages.map((s) => s.id)).toEqual(['A', 'B', 'C']); expect(validateHandoffPatient(p)).toEqual([]); });
  });
  it('patient 1 is maternal-only throughout; patient 2 has fetal channels in A and B and is maternal-only in C', () => {
    const fetalOn = (pid: string) => HANDOFF_PATIENTS.find((p) => p.id === pid)!.stages.map((s) => HANDOFF_MONITORING_CONFIGS[s.monitoringStageId].fetalChannelsEnabled);
    expect(fetalOn('hp1')).toEqual([false, false, false]);
    expect(fetalOn('hp2')).toEqual([true, true, false]);
  });
  it('every monitoring config is valid and every placeholder says so', () => {
    Object.entries(HANDOFF_MONITORING_CONFIGS).forEach(([id, c]) => expect(validateConfig(c), id).toEqual([]));
    HANDOFF_PATIENTS.forEach((p) => p.stages.forEach((s) => { expect(s.authoring.openingNote).toMatch(/Placeholder/); s.authoring.teamCare.forEach((c) => expect(c.text).toMatch(/Placeholder/)); }));
  });
  it('the learner-facing patient name does not hint at later stages', () => {
    HANDOFF_PATIENTS.forEach((p) => expect(p.learnerLabel).not.toMatch(/maternal|fetal|delivery|postpartum|stage/i));
  });
});

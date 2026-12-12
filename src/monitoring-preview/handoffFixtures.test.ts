import { describe, expect, it } from 'vitest';
import { HANDOFF_MONITORING_CONFIGS, HANDOFF_PATIENTS } from './handoffFixtures';
import { validateHandoffPatient, validateVitals } from '../features/emr/handoff/source';
import { validateConfig } from '../features/emr/monitoring/config';
import { supportAt } from '../features/emr/monitoring/oximetry';
import { fetalStartMode } from '../features/emr/monitoring/fetalConnection';
import { sampleStage } from '../features/emr/monitoring/engine';
import type { AuthorConfig } from '../features/emr/monitoring/types';

describe('handoff preview fixtures', () => {
  it('has two three-stage synthetic patients that validate', () => {
    expect(HANDOFF_PATIENTS).toHaveLength(2);
    HANDOFF_PATIENTS.forEach((p) => { expect(p.stages.map((s) => s.id)).toEqual(['A', 'B', 'C']); expect(validateHandoffPatient(p)).toEqual([]); });
  });
  it('patient 1 is maternal-only throughout; patient 2 has fetal channels in A and B and is maternal-only in C', () => {
    const fetalOn = (pid: string) => HANDOFF_PATIENTS.find((p) => p.id === pid)!.stages.map((s) => HANDOFF_MONITORING_CONFIGS[s.monitoringStageId].fetalChannelsEnabled);
    expect(fetalOn('hp1')).toEqual([false, false, false]);
    expect(fetalOn('hp2')).toEqual([true, true, false]);
    // the six defaults keep their start timing: off, off, off / connected, connected, off
    const modes = (pid: string) => HANDOFF_PATIENTS.find((p) => p.id === pid)!.stages.map((s) => fetalStartMode(HANDOFF_MONITORING_CONFIGS[s.monitoringStageId]));
    expect(modes('hp1')).toEqual(['off', 'off', 'off']);
    expect(modes('hp2')).toEqual(['connected', 'connected', 'off']);
  });
  it('every monitoring config is valid and every placeholder says so', () => {
    Object.entries(HANDOFF_MONITORING_CONFIGS).forEach(([id, c]) => expect(validateConfig(c), id).toEqual([]));
    HANDOFF_PATIENTS.forEach((p) => p.stages.forEach((s) => { expect(s.authoring.openingNote).toMatch(/Placeholder/); s.authoring.teamCare.forEach((c) => expect(c.text).toMatch(/Placeholder/)); }));
  });
  it('the learner-facing patient name does not hint at later stages', () => {
    HANDOFF_PATIENTS.forEach((p) => expect(p.learnerLabel).not.toMatch(/maternal|fetal|delivery|postpartum|stage/i));
  });
});

describe('handoff oximetry continuity across the six synthetic stages', () => {
  const lastPoint = (c: AuthorConfig) => [...c.oximetry!.points].sort((a, b) => a.atSec - b.atSec).at(-1)!;
  it('every stage has oximetry, a signal gap, and an order that comes before the applied change it matches', () => {
    Object.entries(HANDOFF_MONITORING_CONFIGS).forEach(([id, c]) => {
      expect(c.oximetry, id).toBeTruthy();
      expect(c.gaps.some((g) => g.channel === 'spo2'), id).toBe(true);
      if (id !== 'hp1-A') expect(c.oximetry!.supportChanges.length, id).toBeGreaterThan(0); // hp1-A stays on room air throughout
    });
    ['hp1-B', 'hp1-C', 'hp2-B', 'hp2-C'].forEach((id) => {
      const o = HANDOFF_MONITORING_CONFIGS[id].oximetry!;
      expect(o.orders[0].atSec, id).toBeLessThan(o.supportChanges[0].atSec);
    });
  });
  it('each stage starts where the previous one ended: same SpO2 and same applied support', () => {
    HANDOFF_PATIENTS.forEach((p) => {
      for (let i = 0; i < 2; i++) {
        const a = HANDOFF_MONITORING_CONFIGS[p.stages[i].monitoringStageId];
        const b = HANDOFF_MONITORING_CONFIGS[p.stages[i + 1].monitoringStageId];
        expect(lastPoint(a).atSec).toBe(a.stageDurationSec);
        expect(b.oximetry!.startSpo2, `${p.id} ${i}->${i + 1} SpO2`).toBe(lastPoint(a).spo2);
        expect(b.oximetry!.startSupport, `${p.id} ${i}->${i + 1} support`).toEqual(supportAt(a.oximetry!, a.stageDurationSec));
      }
    });
  });
  it('the learner reads the same values on both sides of a handoff', () => {
    const a = HANDOFF_MONITORING_CONFIGS['hp2-B']; const b = HANDOFF_MONITORING_CONFIGS['hp2-C'];
    const endOfB = sampleStage(a, a.stageDurationSec, a.stageDurationSec).spo2[0];
    const startOfC = sampleStage(b, 0, 0).spo2[0];
    expect(endOfB).toBe(startOfC);
    expect(sampleStage(b, 0, 0).supportSegments[0].support).toEqual(supportAt(a.oximetry!, a.stageDurationSec));
  });
});

describe('handoff opening observations (flowsheet fixtures)', () => {
  it('every stage has a valid placeholder observation, and the charted SpO2 and support match where that stage\'s monitor starts', () => {
    HANDOFF_PATIENTS.forEach((p) => p.stages.forEach((s) => {
      const v = s.authoring.openingVitals!;
      expect(v, `${p.id}-${s.id}`).toBeTruthy(); expect(validateVitals(v, 'x')).toEqual([]);
      const ox = HANDOFF_MONITORING_CONFIGS[s.monitoringStageId].oximetry!;
      expect(v.spo2).toBe(ox.startSpo2); expect(v.support).toEqual(ox.startSupport);
    }));
  });
  it('an undocumented start stays "unknown" in the chart rather than becoming a device or room air', () => {
    expect(HANDOFF_PATIENTS[1].stages[0].authoring.openingVitals!.support).toEqual({ kind: 'unknown' });
  });
});

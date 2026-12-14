import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NEW_PATIENT_CODE_STATUS,
  codeStatusDisplay,
  findCodeStatusMentions,
  normalizeCodeStatus,
  resolveNewPatientCodeStatus,
  roomCaseTexts,
} from './codeStatus';

describe('normalizeCodeStatus (read boundary: canonical spelling, never a default)', () => {
  it('maps spelling variants of known statuses to the canonical form', () => {
    expect(normalizeCodeStatus('Full code')).toBe('Full Code'); // the stored prod spelling
    expect(normalizeCodeStatus('  full   CODE ')).toBe('Full Code');
    expect(normalizeCodeStatus('full-code')).toBe('Full Code');
    expect(normalizeCodeStatus('dnr')).toBe('DNR');
    expect(normalizeCodeStatus('DNR / DNI')).toBe('DNR/DNI');
    expect(normalizeCodeStatus('dnr and dni')).toBe('DNR/DNI');
  });

  it('keeps unknown authored text verbatim and leaves blank/absent as not documented', () => {
    expect(normalizeCodeStatus('Comfort care')).toBe('Comfort care');
    expect(normalizeCodeStatus(null)).toBeUndefined();
    expect(normalizeCodeStatus(undefined)).toBeUndefined();
    expect(normalizeCodeStatus('   ')).toBeUndefined();
    expect(normalizeCodeStatus(42)).toBeUndefined();
  });
});

describe('resolveNewPatientCodeStatus (new simulated patients only)', () => {
  it('defaults a new patient with no authored status and no conflicting text to Full Code', () => {
    expect(DEFAULT_NEW_PATIENT_CODE_STATUS).toBe('Full Code');
    expect(resolveNewPatientCodeStatus()).toEqual({ codeStatus: 'Full Code', reason: 'default' });
    expect(resolveNewPatientCodeStatus({ authored: '', caseTexts: ['Chest pain, troponin pending.'] })).toEqual({
      codeStatus: 'Full Code',
      reason: 'default',
    });
  });

  it('keeps an authored status (canonical spelling) instead of the default', () => {
    expect(resolveNewPatientCodeStatus({ authored: 'DNR' })).toEqual({ codeStatus: 'DNR', reason: 'authored' });
    expect(resolveNewPatientCodeStatus({ authored: 'Full code' })).toEqual({ codeStatus: 'Full Code', reason: 'authored' });
    // authored wins even over case text (it is the explicit structured value)
    expect(resolveNewPatientCodeStatus({ authored: 'DNR/DNI', caseTexts: ['Full code per family'] }).codeStatus).toBe('DNR/DNI');
  });

  it('flags explicit non-Full-Code case text as a conflict and does NOT default over it', () => {
    const decision = resolveNewPatientCodeStatus({ caseTexts: ['78M with metastatic CA. DNR/DNI per POLST on file.'] });
    expect(decision.reason).toBe('conflict');
    expect(decision.codeStatus).toBeNull();
    if (decision.reason === 'conflict') expect(decision.conflicts.some((c) => /DNR/.test(c.excerpt))).toBe(true);
    for (const text of [
      'Patient is do not resuscitate.',
      'Family requests comfort care only.',
      'Transitioned to comfort-focused care overnight.',
      'Enrolled in hospice last month.',
      'Limited code: no intubation.',
      'Code status: not documented—address on admission',
      'Code status: unknown',
    ]) {
      expect(resolveNewPatientCodeStatus({ caseTexts: [text] }).reason, text).toBe('conflict');
    }
  });

  it('does not treat ordinary "comfort" or "code blue" language as a code status (prod false positives)', () => {
    for (const text of [
      'weight-based antipyretic comfort care and hydration were provided', // room 402 progress note
      'Use explanation, comfort measures and close observation; restraints are not routine', // room 302 goals
      'No code blue was called during the shift.',
    ]) {
      expect(resolveNewPatientCodeStatus({ caseTexts: [text] }), text).toEqual({ codeStatus: 'Full Code', reason: 'default' });
    }
  });

  it('treats an explicit Full code mention as agreement, not a conflict', () => {
    expect(findCodeStatusMentions(['MRN NA-OB01-001 | Full code | NKDA']).map((m) => m.kind)).toEqual(['full_code']);
    expect(resolveNewPatientCodeStatus({ caseTexts: ['Code status: Full code.'] }).reason).toBe('default');
  });

  it('scans the authored room fields, including JSON ones', () => {
    const texts = roomCaseTexts({ context: 'ED arrival', orders_config: { admissionOrders: ['DNR order'] }, nurse_context: null });
    expect(texts).toEqual(['ED arrival', '{"admissionOrders":["DNR order"]}']);
    expect(resolveNewPatientCodeStatus({ caseTexts: texts }).reason).toBe('conflict');
  });

  it('sees code-status language behind escaped whitespace in JSON-serialized text', () => {
    const texts = roomCaseTexts({ hospital_timeline: [{ note: 'Family meeting\nDNR confirmed' }] });
    expect(texts[0]).toContain('\\nDNR');
    expect(resolveNewPatientCodeStatus({ caseTexts: texts }).reason).toBe('conflict');
    expect(resolveNewPatientCodeStatus({ caseTexts: ['Plan:\\tFull code'] }).reason).toBe('default');
  });
});

describe('codeStatusDisplay', () => {
  it('labels and highlights statuses for the banner/header', () => {
    expect(codeStatusDisplay('Full code')).toEqual({ label: 'Full Code', documented: true, emphasis: false });
    expect(codeStatusDisplay('DNR')).toEqual({ label: 'DNR', documented: true, emphasis: true });
    expect(codeStatusDisplay(undefined)).toEqual({ label: 'Not documented', documented: false, emphasis: false });
  });
});

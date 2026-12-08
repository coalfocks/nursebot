import { describe, expect, it } from 'vitest';
import { getBedsideSpeakerLabel, normalizeBedsideMessageRole, toBedsideTranscript } from './bedsideSpeaker';

describe('bedside speaker labels', () => {
  it('labels caregiver replies as Caregiver, not Patient', () => {
    const role = normalizeBedsideMessageRole('caregiver', 'patient');
    expect(role).toBe('caregiver');
    expect(getBedsideSpeakerLabel(role)).toBe('Caregiver');
  });

  it('keeps patient and student labels unchanged', () => {
    expect(getBedsideSpeakerLabel(normalizeBedsideMessageRole('patient', 'caregiver'))).toBe('Patient');
    expect(getBedsideSpeakerLabel(normalizeBedsideMessageRole('student', 'caregiver'))).toBe('You');
  });

  it('falls back to the configured room speaker for unknown roles', () => {
    expect(normalizeBedsideMessageRole('assistant', 'caregiver')).toBe('caregiver');
    expect(normalizeBedsideMessageRole(null, 'patient')).toBe('patient');
  });

  it('preserves the caregiver persona when loading a saved transcript (room 402 regression)', () => {
    const transcript = toBedsideTranscript(
      [
        { role: 'student', content: 'How has she been eating?' },
        { role: 'caregiver', content: 'Caregiver: She has barely eaten since yesterday.' },
      ],
      'caregiver',
    );
    expect(transcript.map((message) => getBedsideSpeakerLabel(message.role))).toEqual(['You', 'Caregiver']);
  });
});

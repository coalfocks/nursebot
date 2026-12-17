import { describe, expect, it } from 'vitest';
import { bedsideDisplayText, getBedsideSpeakerLabel, normalizeBedsideMessageRole, toBedsideTranscript } from './bedsideSpeaker';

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

describe('authored caregiver markers', () => {
  const mixedPrompt = 'Give the caregiver a separate reply beginning “Caregiver:”.';

  it('promotes an assistant marker to a caregiver label while preserving the original conversation text', () => {
    const [message] = toBedsideTranscript([{ role: 'patient', content: '**Caregiver:** He is sipping juice.' }], 'patient', mixedPrompt);
    expect(message).toEqual({ role: 'caregiver', content: '**Caregiver:** He is sipping juice.' });
    expect(bedsideDisplayText(message)).toBe('He is sipping juice.');
  });

  it.each([
    ['student', 'Caregiver: did he drink?', mixedPrompt],
    ['patient', 'Caregiver: those were her words.', 'Speak as the patient.'],
    ['patient', 'I want my Caregiver: please call her.', mixedPrompt],
    ['patient', 'Yes, I want juice.', mixedPrompt],
  ] as const)('preserves %s content unless its pinned script and leading reply marker authorize a change', (role, content, prompt) => {
    const [message] = toBedsideTranscript([{ role, content }], 'patient', prompt);
    expect(message).toEqual({ role, content });
    expect(bedsideDisplayText(message)).toBe(content);
  });
});

it.each(['**Caregiver**: Yes.', '  CAREGIVER: Yes.', '**Caregiver:** Yes.'])('renders only one caregiver label for %s', content => {
  const [reply] = toBedsideTranscript([{ role: 'patient', content }], 'patient', 'Separate reply beginning “Caregiver:”.');
  expect(reply.role).toBe('caregiver');
  expect(bedsideDisplayText(reply)).toBe('Yes.');
  expect(reply.content).toBe(content);
});

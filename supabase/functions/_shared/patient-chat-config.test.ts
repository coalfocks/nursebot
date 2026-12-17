import { describe, expect, it } from 'vitest';
import { resolvePatientChatConfig } from './patient-chat-config';

describe('resolvePatientChatConfig', () => {
  it('uses explicit unable mode with a dedicated prompt without an LLM path', () => {
    const config = resolvePatientChatConfig({
      patient_conversation_prompt: 'Dedicated patient behavior',
      patient_conversation_enabled: true,
      emr_context: JSON.stringify({ patientChat: { responseMode: 'unable' } }),
    });
    expect(config).toMatchObject({ enabled: true, prompt: 'Dedicated patient behavior', responseMode: 'unable' });
  });

  it('uses the authored dedicated prompt on the responsive path', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: 'Dedicated responsive behavior',
      patient_conversation_enabled: true,
      emr_context: JSON.stringify({ patientChat: { responseMode: 'responsive' } }),
    })).toMatchObject({ prompt: 'Dedicated responsive behavior', responseMode: 'responsive' });
  });

  it('normalizes the legacy unable-to-discuss alias', () => {
    expect(resolvePatientChatConfig({
      emr_context: JSON.stringify({ patientChat: { prompt: 'Legacy behavior', enabled: true, responseMode: 'unable to discuss' } }),
    }).responseMode).toBe('unable');
  });

  it('uses a legacy prompt-only unable declaration for a pinned dedicated prompt', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: 'Patient unable to respond; do not provide a conversational answer.',
      patient_conversation_enabled: true,
      emr_context: JSON.stringify({ patientChat: { enabled: true } }),
    })).toMatchObject({ enabled: true, responseMode: 'unable' });
  });

  it('lets an explicit responsive mode override a legacy unable declaration', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: 'Patient unable to respond unless the mode is explicitly responsive.',
      patient_conversation_enabled: true,
      patient_response_mode: 'responsive',
    }).responseMode).toBe('responsive');
  });

  it('does not infer a legacy alias from a versioned structured prompt', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: 'The patient is unable to respond to this question, but remains responsive to simple comfort checks.',
      patient_conversation_enabled: true,
      emr_context: JSON.stringify({ patientChat: { configVersion: 2 } }),
    }).responseMode).toBe('responsive');
  });

  it('preserves disabled and caregiver configuration', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: 'Caregiver behavior',
      patient_conversation_enabled: false,
      patient_speaker_type: 'caregiver',
    })).toMatchObject({ enabled: false, speaker: 'caregiver' });
  });

  it('resolves a pinned nested mode without the optional dedicated mode column', () => {
    const config = resolvePatientChatConfig({
      patient_conversation_prompt: 'Return exactly the authored response.',
      patient_conversation_enabled: true,
      emr_context: JSON.stringify({ patientChat: { enabled: true, responseMode: 'unable', prompt: 'legacy' } }),
    });
    expect(config).toMatchObject({ enabled: true, responseMode: 'unable', prompt: 'Return exactly the authored response.' });
  });
});

describe('conditional speech fallback in pre-v2 bedside scripts', () => {
  const instruction = 'If the authored stage makes speech impossible, return exactly "Patient unable to respond." with no narration.';
  const prompt = instruction + '\nAnswer caregiver questions beginning “Caregiver:”.';

  it('keeps a dual-speaker script available when the only unable phrase is a conditional fallback', () => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: prompt,
      patient_conversation_enabled: true,
    })).toMatchObject({ enabled: true, responseMode: 'responsive', prompt });
  });

  it('handles the same fallback in a nested patient-only script with curly quotes', () => {
    const nested = instruction.replace('"Patient unable to respond."', '“Patient unable to respond.”');
    expect(resolvePatientChatConfig({
      emr_context: JSON.stringify({ patientChat: { enabled: true, prompt: nested } }),
    }).responseMode).toBe('responsive');
  });

  it.each([
    { patient_response_mode: 'unable' },
    { patient_participation_reason: 'Patient unable to discuss the case.' },
    { patient_conversation_prompt: prompt + '\nPatient unable to respond at this stage.' },
    { patient_conversation_prompt: 'Unresponsive. ' + prompt },
    { patient_conversation_prompt: 'Always return exactly "Patient unable to respond." with no narration.' },
    { emr_context: { patientChat: { legacyResponseMode: 'noncommunicative' } } },
  ])('honors an independent restriction %#', (restriction) => {
    expect(resolvePatientChatConfig({
      patient_conversation_prompt: prompt,
      patient_conversation_enabled: true,
      ...restriction,
    }).responseMode).toBe('unable');
  });
});

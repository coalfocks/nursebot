import type { PatientSpeaker } from './patient-chat-config.ts';

const caregiverMarker = /^\s*(?:Caregiver\s*:|\*\*Caregiver\s*:\*\*|\*\*Caregiver\*\*\s*:)\s*/i;
const caregiverMarkerInstruction = /\bbeginning\s+[“"‘']Caregiver:[”"’']/i;

export const supportsCaregiverReplies = (authoredPrompt: string | null): boolean =>
  Boolean(authoredPrompt && caregiverMarkerInstruction.test(authoredPrompt));

export function resolvePatientReplySpeaker(
  configuredSpeaker: PatientSpeaker,
  content: string,
  authoredPrompt: string | null,
): PatientSpeaker {
  // Only interpret a text marker when the pinned script specifies that reply format.
  return configuredSpeaker === 'patient' && caregiverMarker.test(content) &&
    supportsCaregiverReplies(authoredPrompt)
    ? 'caregiver'
    : configuredSpeaker;
}

export function withoutCaregiverMarker(content: string): string {
  const body = content.replace(caregiverMarker, '');
  return body.trim() ? body : content;
}

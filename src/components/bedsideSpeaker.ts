import { resolvePatientReplySpeaker, withoutCaregiverMarker } from '../../supabase/functions/_shared/patient-chat-speaker';

export type BedsideSpeaker = 'patient' | 'caregiver';
export type BedsideMessageRole = 'student' | BedsideSpeaker;

/**
 * Normalize a stored/returned bedside reply role. The patient-chat edge
 * function persists the responding persona ('patient' or 'caregiver'); keep
 * that persona instead of collapsing every reply to 'patient'. Unknown roles
 * fall back to the room's configured speaker.
 */
export const normalizeBedsideMessageRole = (
  role: unknown,
  fallbackSpeaker: BedsideSpeaker,
): BedsideMessageRole => {
  if (role === 'student' || role === 'patient' || role === 'caregiver') return role;
  return fallbackSpeaker;
};

export const getBedsideSpeakerLabel = (role: BedsideMessageRole): string => {
  if (role === 'student') return 'You';
  return role === 'caregiver' ? 'Caregiver' : 'Patient';
};

export type BedsideTranscriptMessage = {
  role: BedsideMessageRole;
  content: string;
};

/** Use the recorded speaker and recognize legacy replies with an authored marker. */
export function readBedsideMessage(
  row: { role: unknown; content: string },
  fallbackSpeaker: BedsideSpeaker,
  authoredPrompt: string | null,
): BedsideTranscriptMessage {
  const role = normalizeBedsideMessageRole(row.role, fallbackSpeaker);
  return {
    role: role === 'student' ? role : resolvePatientReplySpeaker(role, row.content, authoredPrompt),
    content: row.content,
  };
}

export const bedsideDisplayText = ({ role, content }: BedsideTranscriptMessage): string =>
  role === 'caregiver' ? withoutCaregiverMarker(content) : content;

export const toBedsideTranscript = (
  rows: ReadonlyArray<{ role: unknown; content: string }>,
  fallbackSpeaker: BedsideSpeaker,
  authoredPrompt: string | null = null,
): BedsideTranscriptMessage[] =>
  rows.map(row => readBedsideMessage(row, fallbackSpeaker, authoredPrompt));

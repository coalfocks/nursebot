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

/** Map persisted patient_chat_messages rows to bubbles, preserving the persona. */
export const toBedsideTranscript = (
  rows: ReadonlyArray<{ role: unknown; content: string }>,
  fallbackSpeaker: BedsideSpeaker,
): BedsideTranscriptMessage[] =>
  rows.map((row) => ({
    role: normalizeBedsideMessageRole(row.role, fallbackSpeaker),
    content: row.content,
  }));

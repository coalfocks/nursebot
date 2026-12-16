import { describe, expect, it } from 'vitest';
import { formatEvidenceTime, eventContent, eventLabel, manifestToCsv, type AssignmentEventManifest } from './assignmentEventManifest';

const manifest: AssignmentEventManifest = {
  manifest_version: 1,
  assignment_id: 'assignment-1',
  generated_at: '2026-10-20T00:00:00.000Z',
  gaps: [],
  events: [{
    event_id: 'consult-request-1',
    event_type: 'consultant_request',
    actor: { role: 'student' },
    channel: 'consultant',
    service: { id: 'cardiology', label: 'Cardiology', audience: 'adult', urgency: 'routine' },
    occurred_at: '2026-10-19T23:00:00.000Z',
    timezone: 'UTC',
    elapsed_seconds: 120,
    sequence: null,
    ordering_ambiguous: true,
    content: { text: 'Please review the patient.' },
    links: { request_id: 'request-1', order_id: 'order-1' },
    provenance: { table: 'consultant_requests', row_id: 'request-1' },
  }],
};

describe('assignment event manifest exports', () => {
  it('preserves IDs, links, scope metadata, and ambiguous ordering in CSV', () => {
    const csv = manifestToCsv(manifest);
    expect(csv).toContain('consult-request-1');
    expect(csv).toContain('Cardiology');
    expect(csv).toContain('request-1');
    expect(csv).toContain('order-1');
    expect(csv).toContain('true');
  });

  it('labels same-time events as ambiguous without inventing a sequence', () => {
    expect(eventLabel(manifest.events[0])).toContain('same-time order ambiguous');
    expect(eventLabel(manifest.events[0])).toContain('Cardiology');
    expect(eventContent(manifest.events[0])).toBe('Please review the patient.');
  });
});

describe('evidence clock and assignment creation', () => {
  it('does not equate assignment creation with opening the case', () => {
    expect(eventLabel({ ...manifest.events[0], service: null, ordering_ambiguous: false, event_type: 'assignment_created' })).toBe('Assignment created');
    expect(eventLabel({ ...manifest.events[0], service: null, ordering_ambiguous: false, event_type: 'assignment_activated' })).toBe('Scoring started');
  });

  it.each([
    ['2026-11-16T04:10:01.263204+00:00', 'UTC', '2026-11-16 04:10:01 UTC'],
    ['2026-11-15T21:10:01-07:00', 'America/Phoenix', '2026-11-16 04:10:01 UTC'],
    ['2026-11-16T04:10:05Z', null, '2026-11-16 04:10:05 UTC'],
    ['2026-11-16 04:10:01', 'UTC', '2026-11-16 04:10:01 UTC'],
    ['2026-11-16T04:10:01', 'America/Phoenix', '2026-11-16 04:10:01 America/Phoenix'],
    ['2026-11-16T04:10:01', null, '2026-11-16 04:10:01 (time zone not recorded)'],
    ['2026-02-30T04:10:01Z', 'UTC', 'Time not recorded'],
    ['invalid', 'UTC', 'Time not recorded'],
    [null, 'UTC', 'Time not recorded'],
  ])('shows the recorded instant for %s in %s', (occurred_at, timezone, expected) => {
    expect(formatEvidenceTime({ occurred_at, timezone })).toBe(expected);
  });
});

describe('Bedside evidence labels', () => {
  it.each([
    ['caregiver', 'Caregiver message'],
    ['student', 'Student message'],
    ['patient', 'Patient message'],
    ['other', 'Bedside message'],
    [null, 'Bedside message'],
  ])('uses the recorded %s role without interpreting message text or changing history', (role, expected) => {
    const event = {
      event_id: 'patient-chat:1', event_type: 'patient_message', actor: {role},
      channel: 'patient', occurred_at: null, content: {text: 'Caregiver: quoted history', role},
    };
    const data = { ...manifest, events: [event] };
    const before = manifestToCsv(data);
    expect(eventLabel(event)).toBe(expected);
    expect(eventContent(event)).toContain('Caregiver: quoted history');
    expect(manifestToCsv(data)).toEqual(before);
    expect(data.events[0].actor.role).toBe(role);
  });

  it('uses a recorded content role only if the actor is missing and avoids contradicting disputed roles', () => {
    const event = { event_id: 'a', event_type: 'patient_message', occurred_at: null, content: {role: 'caregiver'} };
    expect(eventLabel(event)).toBe('Caregiver message');
    expect(eventLabel({ ...event, actor: {role: 'patient'} })).toBe('Bedside message');
    expect(eventLabel({ ...event, event_type: 'nurse_message' })).toBe('Nurse message');
  });
});

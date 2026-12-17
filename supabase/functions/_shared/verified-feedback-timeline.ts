type Row = Record<string, unknown>;
const record = (value: unknown): value is Row =>
  value != null && typeof value === 'object' && !Array.isArray(value);
const present = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const unreadable = () => new Error('The case timeline could not be verified for this attempt. Please retry feedback.');

// A valid timeline includes assignment creation even when no nurse page exists.
// Reject a partial response before deciding whether the learner did any work.
export function verifiedFeedbackTimeline(value: unknown, assignmentId: string) {
  if (!record(value) || value.assignment_id !== assignmentId ||
      !Array.isArray(value.events) || !value.events.length) throw unreadable();

  const events: Row[] = [];
  for (const event of value.events) {
    if (!record(event) || !present(event.event_id) || !present(event.event_type)) throw unreadable();
    if (event.links != null && (!record(event.links) ||
        (event.links.assignment_id != null && event.links.assignment_id !== assignmentId))) throw unreadable();
    events.push(event);
  }

  const scoringBoundary = value.scoring_boundary ?? {};
  if (!record(scoringBoundary)) throw unreadable();
  const page = scoringBoundary.first_page_event_id;
  if (page != null && (!present(page) || !events.some(event => event.event_id === page &&
      (event.event_type === 'nurse_message' || event.event_type === 'nurse_chat')))) throw unreadable();
  return { events, scoringBoundary };
}

import { describe, expect, it } from 'vitest';
import { verifiedFeedbackTimeline } from './verified-feedback-timeline';

const created = {event_id: 'assignment:a', event_type: 'assignment_created', links: {assignment_id: 'a'}};
const page = {event_id: 'chat:1', event_type: 'nurse_message', links: {assignment_id: 'a'}};
const learner = {event_id: 'chat:2', event_type: 'student_message', links: {assignment_id: 'a'}};
const base = {assignment_id:'a', events:[created, page, learner], scoring_boundary:{first_page_event_id:page.event_id}};

describe('assignment evidence used for feedback', () => {
  it.each([
    {assignment_id:'a', events:[created]},
    {...base, events:[created,page]},
    base,
  ])('preserves the complete event list for a valid attempt', value => {
    expect(verifiedFeedbackTimeline(value, 'a').events).toEqual(value.events);
  });

  it.each([
    null, {}, {...base, assignment_id:'b'}, {...base, events:null}, {...base, events:[]},
    {...base, events:[created,page,null]}, {...base, events:[created,page,{}]},
    {...base, events:[created,page,{...learner,links:{assignment_id:'b'}}]},
    {...base, scoring_boundary:[]}, {...base, scoring_boundary:{first_page_event_id:'absent'}},
    {...base, scoring_boundary:{first_page_event_id:learner.event_id}},
  ])('stops on missing or mismatched evidence (case %#)', value => {
    expect(() => verifiedFeedbackTimeline(value, 'a')).toThrow(/timeline could not be verified/);
  });
});

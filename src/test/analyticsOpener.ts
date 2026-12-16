import { analyticsFixture, rawAnalyticsRecord } from './analyticsFixture';
import { mapAnalyticsRecord } from '../lib/analyticsFetch';
import sqlDefaults from './analytics-opener.json';

// Captured from a synthetic PR83 opener in a local database including the
// defaults from 20260228000000_add_evaluation_scoring_system.sql.
export const unscoredOpener = (i: number) => mapAnalyticsRecord({
  ...rawAnalyticsRecord(analyticsFixture(i)), grade: null, safety_result: null,
  scoring_start_at:'2026-10-03T10:00:00Z', room_id:80,
  room: {id:80, room_number:'210', specialty_id:null, specialty_ids:[]},
  nurse_feedback: null, case_difficulty: null, feedback_generated_at: '2026-10-03T10:25:00Z',
  ...sqlDefaults, student_id: 'synthetic-' + i,
  school: { id:'synthetic-school', name:'Synthetic Training School' },
  student: { id:'synthetic-' + i, full_name:'Synthetic Learner ' + i, role:'student' },
}, new Map(), true);

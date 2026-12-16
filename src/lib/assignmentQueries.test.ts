import { describe, expect, it } from 'vitest';
import { buildAssignmentListQuery } from './assignmentQueries';

function createQuerySpy() {
  const calls: Array<[string, ...unknown[]]> = [];
  const result = Promise.resolve({ data: [], error: null, count: 0 });
  const query = {
    range() { return query; },
    select(columns: string) {
      calls.push(['select', columns]);
      return query;
    },
    eq(column: string, value: string | boolean) {
      calls.push(['eq', column, value]);
      return query;
    },
    order(column: string, options: { ascending: boolean }) {
      calls.push(['order', column, options]);
      return query;
    },
    then: result.then.bind(result),
  };
  return { client: { from: () => query }, calls };
}

describe('buildAssignmentListQuery', () => {
  it('builds an all-schools superadmin query with chainable filters', () => {
    const { client, calls } = createQuerySpy();

    buildAssignmentListQuery(client, null);

    expect(calls.map(([name]) => name)).toEqual(['select', 'eq', 'order', 'order']);
    expect(calls[0][1]).toContain('specialty_ids');
    expect(calls).toContainEqual(['eq', 'is_sandbox', false]);
    expect(calls.some(([, column]) => column === 'school_id')).toBe(false);
  });

  it('applies the one-school scope after select without awaiting the builder', () => {
    const { client, calls } = createQuerySpy();

    buildAssignmentListQuery(client, 'school-ua');

    expect(calls.map(([name]) => name)).toEqual(['select', 'eq', 'order', 'order', 'eq']);
    expect(calls[0][1]).toContain('specialty_ids');
    expect(calls).toContainEqual(['eq', 'is_sandbox', false]);
    expect(calls).toContainEqual(['eq', 'school_id', 'school-ua']);
  });
});

it('omits full snapshots and feedback details from each list page while retaining schedule guards', () => {
  const {client,calls}=createQuerySpy();
  buildAssignmentListQuery(client, 'school-ua');
  const cols=String(calls[0][1]).split('student:')[0].split(',').map(s=>s.trim());
  for (const key of ['*','scenario_baseline','feedback_debrief','communication_breakdown','mdm_breakdown','feedback_error']) {
    expect(cols).not.toContain(key);
  }
  for (const key of ['id','school_id','student_id','room_id','status','is_sandbox','effective_date','completed_at',
    'case_started_at','window_start','window_end','updated_at','student_progress_note','feedback','feedback_generated_at',
    'feedback_status','grade','nurse_feedback','communication_score','mdm_score','technical_incomplete']) {
    expect(cols).toContain(key);
  }
});

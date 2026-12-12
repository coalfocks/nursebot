import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// student_room_assignments.case_key_version is the immutable manual-MAR case
// version (the learner MAR reader compares it to the frozen snapshot). Grading
// provenance belongs in assessment_case_key_version. Writing the grading key
// into case_key_version made finished attempts unreadable
// (MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH, ED 22).
const source = readFileSync(resolve(process.cwd(), 'supabase/functions/generate-feedback/index.ts'), 'utf8');
const bareKey = /(?<![a-z_])case_key_version:/;

describe('generate-feedback assignment provenance writes', () => {
  it('never writes case_key_version onto student_room_assignments', () => {
    const lines = source.split('\n');
    // Every assignment write goes through the guarded commit RPC; no direct table update may remain.
    expect(source).not.toMatch(/from\('student_room_assignments'\)\.update\(/);
    const assignmentUpdateLines = lines.filter((line) => line.includes("feedback_status: 'completed'") && line.includes('technical_incomplete'));
    expect(assignmentUpdateLines.length).toBeGreaterThan(0);
    for (const line of assignmentUpdateLines) expect(line).not.toMatch(bareKey);
    // the shared scored-result builder
    const start = lines.findIndex((line) => line.includes('const scoredAssignmentUpdate'));
    const end = lines.findIndex((line, index) => index > start && line.startsWith('};'));
    expect(start).toBeGreaterThan(-1);
    expect(lines.slice(start, end).join('\n')).not.toMatch(bareKey);
  });

  it('records grading provenance in assessment_case_key_version', () => {
    expect(source).toMatch(/assessment_case_key_version: key\.version \|\| CASE_KEY_VERSION/);
    const fullUpdate = source.split('\n').find((line) => line.includes("feedback_status: 'completed'") && line.includes('technical_incomplete: true'));
    expect(fullUpdate).toMatch(/assessment_case_key_version: key\.version \|\| CASE_KEY_VERSION/);
  });

  it('comments-only runs log the grading key, not the MAR case version', () => {
    expect(source).toMatch(/case_key_version: assignment\.assessment_case_key_version \?\? key\.version \?\? CASE_KEY_VERSION/);
    expect(source).not.toMatch(/case_key_version: assignment\.case_key_version/);
  });
});

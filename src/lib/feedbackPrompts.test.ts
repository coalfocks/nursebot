import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FEEDBACK_PROMPT_DEFAULTS } from '../../supabase/functions/_shared/feedback-prompt-defaults';
import { FEEDBACK_PROMPT_KEYS, FEEDBACK_PROMPT_REQUIRED_FIELDS, missingRequiredFields } from '../../supabase/functions/_shared/feedback-prompt-rules';
import { friendlyPromptError, validatePromptDraft } from './feedbackPrompts';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');

describe('required output fields', () => {
  it('match the SQL save rule exactly', () => {
    const sql = read('supabase/migrations/20261211170000_feedback_prompt_revisions.sql');
    const fn = sql.slice(sql.indexOf('create or replace function public.feedback_prompt_required_tokens'), sql.indexOf('create or replace function public.feedback_prompts_require_super_admin'));
    for (const key of FEEDBACK_PROMPT_KEYS) {
      const m = new RegExp(`when '${key}' then array\\[([^\\]]*)\\]`).exec(fn);
      expect(m, key).not.toBeNull();
      const sqlFields = [...(m![1].matchAll(/'([^']+)'/g))].map((x) => x[1]);
      expect(sqlFields, key).toEqual(FEEDBACK_PROMPT_REQUIRED_FIELDS[key]);
    }
  });

  it('the live code text satisfies its own rules, so an unchanged box can be saved after a small edit', () => {
    for (const key of FEEDBACK_PROMPT_KEYS) expect(missingRequiredFields(key, FEEDBACK_PROMPT_DEFAULTS[key]), key).toEqual([]);
  });
});

describe('seed script', () => {
  const seed = read('supabase/scripts/20261211_seed_feedback_prompts_from_live.sql');
  it('contains exactly the current code text and its SHA-256 for every key', () => {
    for (const key of FEEDBACK_PROMPT_KEYS) {
      const body = FEEDBACK_PROMPT_DEFAULTS[key];
      const hash = createHash('sha256').update(body, 'utf8').digest('hex');
      expect(seed, key).toContain(`$fp_seed$${body}$fp_seed$`);
      expect(seed, key).toContain(`'${hash}'`);
    }
  });
});

describe('draft validation and messages', () => {
  it('accepts a complete draft and rejects empty, too long and missing-field text', () => {
    expect(validatePromptDraft('communication', FEEDBACK_PROMPT_DEFAULTS.communication)).toBeNull();
    expect(validatePromptDraft('communication', '  ')).toMatch(/empty/);
    expect(validatePromptDraft('shared_evaluation', 'x'.repeat(60001))).toMatch(/longer than 60,000/);
    expect(validatePromptDraft('written_feedback', 'strengths improvements')).toMatch(/evidence_event_ids, insufficient_evidence/);
    expect(validatePromptDraft('shared_evaluation', 'anything non-empty')).toBeNull();
  });
  it('turns database error codes into plain language', () => {
    expect(friendlyPromptError({ message: 'FEEDBACK_PROMPTS_SUPER_ADMIN_REQUIRED' })).toMatch(/Only a Super Admin/);
    expect(friendlyPromptError({ message: 'FEEDBACK_PROMPT_REVISION_CONFLICT' })).toMatch(/newer revision/);
    expect(friendlyPromptError({ message: 'FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: safety_result' })).toContain('"safety_result"');
  });
});

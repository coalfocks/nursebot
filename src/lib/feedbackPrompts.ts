import { supabase } from './supabase';
import { FEEDBACK_PROMPT_KEYS, FEEDBACK_PROMPT_MAX_CHARS, missingRequiredFields, type FeedbackPromptKey } from '../../supabase/functions/_shared/feedback-prompt-rules';

export type PromptRecord = {
  key: FeedbackPromptKey;
  revision: number | null;
  body: string | null;
  content_hash: string | null;
  note: string | null;
  created_at: string | null;
  created_by_name: string | null;
};
export type PromptRevisionSummary = { revision: number; content_hash: string; note: string | null; length: number; created_at: string; created_by_name: string | null };

type RpcResult = { data: unknown; error: { code?: string; message?: string } | null };
const rpc = (name: string, args?: Record<string, unknown>) =>
  (supabase as unknown as { rpc: (n: string, a?: Record<string, unknown>) => Promise<RpcResult> }).rpc(name, args);

const FRIENDLY: Array<[RegExp, string]> = [
  [/FEEDBACK_PROMPTS_AUTH_REQUIRED/, 'Sign in again to edit feedback prompts.'],
  [/FEEDBACK_PROMPTS_SUPER_ADMIN_REQUIRED/, 'Only a Super Admin can read or edit feedback prompts.'],
  [/FEEDBACK_PROMPT_REVISION_CONFLICT/, 'Someone saved a newer revision of this prompt. Reload to see it before saving again.'],
  [/FEEDBACK_PROMPT_UNCHANGED/, 'This text is identical to the saved revision.'],
  [/FEEDBACK_PROMPT_EMPTY/, 'The prompt cannot be empty.'],
  [/FEEDBACK_PROMPT_TOO_LONG/, `The prompt is longer than ${FEEDBACK_PROMPT_MAX_CHARS.toLocaleString()} characters.`],
  [/FEEDBACK_PROMPT_NOTE_TOO_LONG/, 'The note is longer than 500 characters.'],
  [/FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: (\w+)/, 'The text must still name the output field "$1".'],
];
export const friendlyPromptError = (error: { message?: string } | null | undefined): string => {
  const message = error?.message ?? 'Something went wrong.';
  for (const [pattern, text] of FRIENDLY) { const m = pattern.exec(message); if (m) return text.replace('$1', m[1] ?? ''); }
  return message;
};

const unwrap = <T>(result: RpcResult): T => {
  if (result.error) throw new Error(friendlyPromptError(result.error));
  return result.data as T;
};

export const loadPrompts = async (): Promise<PromptRecord[]> => unwrap<PromptRecord[]>(await rpc('get_feedback_prompts'));
export const loadRevisionList = async (key: FeedbackPromptKey): Promise<PromptRevisionSummary[]> => unwrap<PromptRevisionSummary[]>(await rpc('list_feedback_prompt_revisions', { p_key: key }));
export const loadRevision = async (key: FeedbackPromptKey, revision: number): Promise<{ body: string; revision: number }> => unwrap(await rpc('get_feedback_prompt_revision', { p_key: key, p_revision: revision }));
export const savePrompt = async (args: { requestId: string; key: FeedbackPromptKey; expectedRevision: number; body: string; note: string }) =>
  unwrap<{ revision: number; content_hash: string; reused: boolean }>(await rpc('save_feedback_prompt', { p_request_id: args.requestId, p_key: args.key, p_expected_revision: args.expectedRevision, p_body: args.body, p_note: args.note.trim() || null }));

export const validatePromptDraft = (key: FeedbackPromptKey, body: string): string | null => {
  if (!body.trim()) return 'The prompt cannot be empty.';
  if (body.length > FEEDBACK_PROMPT_MAX_CHARS) return `The prompt is longer than ${FEEDBACK_PROMPT_MAX_CHARS.toLocaleString()} characters.`;
  const missing = missingRequiredFields(key, body);
  return missing.length ? `The text must still name: ${missing.join(', ')}.` : null;
};
export { FEEDBACK_PROMPT_KEYS };

import { FEEDBACK_PROMPT_DEFAULTS } from './feedback-prompt-defaults.ts';
import { FEEDBACK_PROMPT_KEYS, type FeedbackPromptKey } from './feedback-prompt-rules.ts';

export type ActivePromptRow = { revision: number; body: string; content_hash?: string };
export type PromptProvenance = { source: 'saved' | 'code-default'; revision: number | null; content_hash: string };
export type ResolvedFeedbackPrompts = {
  text: Record<FeedbackPromptKey, string>;
  provenance: Record<FeedbackPromptKey, PromptProvenance>;
  // Added to the saved-score reuse fingerprint only for keys whose text differs from the code text,
  // so attempts graded before any edit keep reusing their saved score.
  fingerprintOverrides: Record<string, string>;
};

export const sha256Hex = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

export const resolveFeedbackPrompts = async (active: Partial<Record<string, ActivePromptRow>> | null | undefined): Promise<ResolvedFeedbackPrompts> => {
  const text = {} as Record<FeedbackPromptKey, string>;
  const provenance = {} as Record<FeedbackPromptKey, PromptProvenance>;
  const fingerprintOverrides: Record<string, string> = {};
  for (const key of FEEDBACK_PROMPT_KEYS) {
    const row = active?.[key];
    const fallback = FEEDBACK_PROMPT_DEFAULTS[key];
    if (row && typeof row.body === 'string' && row.body.trim()) {
      const content_hash = await sha256Hex(row.body);
      text[key] = row.body;
      provenance[key] = { source: 'saved', revision: row.revision, content_hash };
      if (row.body !== fallback) fingerprintOverrides[`${key}_prompt`] = `r${row.revision}:${content_hash.slice(0, 16)}`;
    } else {
      text[key] = fallback;
      provenance[key] = { source: 'code-default', revision: null, content_hash: await sha256Hex(fallback) };
    }
  }
  return { text, provenance, fingerprintOverrides };
};

const isMissingRpc = (error: { code?: string; message?: string }) =>
  error.code === 'PGRST202' || error.code === '42883' || /could not find the function/i.test(error.message ?? '');

// Reads the active revisions with the service role. A database that does not have the function yet
// (migration not applied) uses the code text; any other failure stops the run, because silently
// scoring under different instructions than the Super Admin saved would be worse than failing.
export const loadFeedbackPrompts = async (client: { rpc: (name: string) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> }): Promise<ResolvedFeedbackPrompts> => {
  const { data, error } = await client.rpc('get_active_feedback_prompts');
  if (error) {
    if (isMissingRpc(error)) return resolveFeedbackPrompts(null);
    throw new Error(`Feedback prompts could not be loaded: ${error.message ?? error.code ?? 'unknown error'}`);
  }
  return resolveFeedbackPrompts((data && typeof data === 'object' ? data : null) as Record<string, ActivePromptRow> | null);
};

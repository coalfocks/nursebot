/**
 * Patient code status: one typed vocabulary for the data boundary (creation + reads) and the header/banner.
 *
 * - Reads never invent a status: a blank/absent value stays "not documented" (explicit placeholder in the UI).
 * - Only NEW simulated patients get the default (`Full Code`), and only when nothing explicit says otherwise:
 *   an authored status always wins, and an explicit non-Full-Code mention in the case text (DNR, DNI, comfort-only,
 *   hospice, limited code, POLST/MOLST, "code status: not documented"...) blocks the default and is reported as a
 *   conflict for a human to resolve.
 * - Existing rows are never rewritten by app code. Missing statuses on existing charts are handled by the reviewed,
 *   preview-only backfill (supabase/preview/patient-header/backfill-code-status.sql), which uses the same rules.
 */

export const KNOWN_CODE_STATUSES = ['Full Code', 'DNR', 'DNI', 'DNR/DNI'] as const;
export type KnownCodeStatus = (typeof KNOWN_CODE_STATUSES)[number];
/** Authored statuses outside the known list (e.g. "Comfort care") are kept verbatim, never coerced. */
export type CodeStatus = KnownCodeStatus | (string & {});

export const DEFAULT_NEW_PATIENT_CODE_STATUS: KnownCodeStatus = 'Full Code';
export const CODE_STATUS_NOT_DOCUMENTED_LABEL = 'Not documented';

const collapse = (value: string) => value.trim().replace(/\s+/g, ' ');

/**
 * Canonical spelling for a stored value. Case/spacing variants of known statuses map to the canonical form
 * ("Full code" -> "Full Code", "dnr / dni" -> "DNR/DNI"); any other non-blank text is returned unchanged.
 * Blank, non-string or absent -> undefined ("not documented").
 */
export const normalizeCodeStatus = (raw: unknown): CodeStatus | undefined => {
  if (typeof raw !== 'string') return undefined;
  const text = collapse(raw);
  if (!text) return undefined;
  const key = text.toLowerCase().replace(/[\s_-]+/g, ' ');
  if (key === 'full code' || key === 'fullcode') return 'Full Code';
  if (key === 'dnr') return 'DNR';
  if (key === 'dni') return 'DNI';
  if (/^dnr ?(\/|and|&|\+| ) ?dni$/.test(key)) return 'DNR/DNI';
  return text;
};

export const isFullCode = (status: CodeStatus | null | undefined): boolean => status === 'Full Code';

export type CodeStatusMentionKind = 'full_code' | 'limitation' | 'undocumented';
export interface CodeStatusMention {
  kind: CodeStatusMentionKind;
  /** Short excerpt around the match (for the per-row report; no clinical value is changed). */
  excerpt: string;
}

/**
 * Explicit code-status language. Deliberately narrow for "comfort": "antipyretic comfort care" or "comfort measures"
 * for delirium are NOT code-status statements; "comfort care only", "comfort-focused", "transition to comfort" are.
 * Kept in sync with the SQL in supabase/preview/patient-header/backfill-code-status.sql (same patterns).
 */
const LIMITATION_PATTERNS: RegExp[] = [
  /\bDNR\b/i,
  /\bDNI\b/i,
  /\bDNAR\b/i,
  /\bdo[\s-]+not[\s-]+(attempt[\s-]+)?resuscitate\b/i,
  /\bdo[\s-]+not[\s-]+intubate\b/i,
  /\bno[\s-]+code\b(?![\s-]+(blue|called|event))/i,
  /\b(limited|partial|chemical|modified)[\s-]+code\b/i,
  /\ballow[\s-]+natural[\s-]+death\b/i,
  /\bcomfort[\s-]+(care|measures)[\s-]+only\b/i,
  /\bcomfort[\s-]+focused\b/i,
  /\b(transition(ed)?|change[sd]?|moved?)\s+to\s+comfort\b/i,
  /\bhospice\b/i,
  /\b(POLST|MOLST)\b/i,
];
const UNDOCUMENTED_PATTERN = /\bcode[\s-]+status\s*[:-]?\s*(is\s+)?(not\s+(yet\s+)?documented|undocumented|unknown|pending|to\s+be\s+(determined|discussed|addressed)|tbd|not\s+(yet\s+)?(discussed|addressed|established))/i;
const FULL_CODE_PATTERN = /\bfull[\s-]+code\b/i;

const excerptAround = (text: string, index: number, length: number): string => {
  const start = Math.max(0, index - 40);
  const end = Math.min(text.length, index + length + 40);
  return collapse(text.slice(start, end));
};

/** Every explicit code-status mention in free text (case narrative, notes, orders). */
export const findCodeStatusMentions = (texts: Array<string | null | undefined>): CodeStatusMention[] => {
  const mentions: CodeStatusMention[] = [];
  for (const raw of texts) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    // JSON-serialized text keeps escaped whitespace ("\\nCode status"): treat literal \n \r \t as spaces.
    const text = raw.replace(/\\[nrt]/g, ' ');
    const undocumented = UNDOCUMENTED_PATTERN.exec(text);
    if (undocumented) mentions.push({ kind: 'undocumented', excerpt: excerptAround(text, undocumented.index, undocumented[0].length) });
    for (const pattern of LIMITATION_PATTERNS) {
      const match = pattern.exec(text);
      if (match) mentions.push({ kind: 'limitation', excerpt: excerptAround(text, match.index, match[0].length) });
    }
    const full = FULL_CODE_PATTERN.exec(text);
    if (full) mentions.push({ kind: 'full_code', excerpt: excerptAround(text, full.index, full[0].length) });
  }
  return mentions;
};

export type NewPatientCodeStatusDecision =
  | { codeStatus: CodeStatus; reason: 'authored' }
  | { codeStatus: KnownCodeStatus; reason: 'default' }
  | { codeStatus: null; reason: 'conflict'; conflicts: CodeStatusMention[] };

/**
 * Code status to store when a NEW simulated patient is created/materialized.
 * authored (non-blank) -> kept (canonical spelling); else explicit non-Full-Code language in the case text -> no
 * default (null + conflicts, for review); else Full Code.
 */
export const resolveNewPatientCodeStatus = (input: {
  authored?: unknown;
  caseTexts?: Array<string | null | undefined>;
} = {}): NewPatientCodeStatusDecision => {
  const authored = normalizeCodeStatus(input.authored);
  if (authored) return { codeStatus: authored, reason: 'authored' };
  const conflicts = findCodeStatusMentions(input.caseTexts ?? []).filter((mention) => mention.kind !== 'full_code');
  if (conflicts.length) return { codeStatus: null, reason: 'conflict', conflicts };
  return { codeStatus: DEFAULT_NEW_PATIENT_CODE_STATUS, reason: 'default' };
};

export interface CodeStatusDisplay {
  label: string;
  documented: boolean;
  /** Anything that is not Full Code (including an undocumented status) is highlighted for the learner. */
  emphasis: boolean;
}

export const codeStatusDisplay = (status: unknown): CodeStatusDisplay => {
  const normalized = normalizeCodeStatus(status);
  if (!normalized) return { label: CODE_STATUS_NOT_DOCUMENTED_LABEL, documented: false, emphasis: false };
  return { label: normalized, documented: true, emphasis: !isFullCode(normalized) };
};

/** Authored room/case fields scanned for explicit code-status language (same list as the preview backfill SQL). */
export const ROOM_CASE_TEXT_FIELDS = [
  'context',
  'nurse_context',
  'emr_context',
  'case_goals',
  'progress_note',
  'example_progress_note',
  'patient_conversation_prompt',
  'objective',
  'bedside_hint',
  'completion_hint',
  'expected_diagnosis',
  'consultant_response_prompt',
  'hospital_timeline',
  'orders_config',
] as const;

/** Case text of one room row (JSON fields serialized) for resolveNewPatientCodeStatus. */
export const roomCaseTexts = (room: Partial<Record<(typeof ROOM_CASE_TEXT_FIELDS)[number], unknown>> | null | undefined): string[] =>
  ROOM_CASE_TEXT_FIELDS.map((field) => {
    const value = room?.[field];
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') return JSON.stringify(value);
    return '';
  }).filter(Boolean);

/** Admin-facing note when a new patient was left without a status because the case text says otherwise. */
export const describeCodeStatusConflict = (conflicts: CodeStatusMention[]): string =>
  `Code status was left undocumented (no Full Code default) because the case text mentions: ${conflicts
    .slice(0, 3)
    .map((mention) => `"${mention.excerpt}"`)
    .join('; ')}. Set it explicitly after review.`;

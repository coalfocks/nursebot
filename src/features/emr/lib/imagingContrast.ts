import type { ImagingStudy } from './types';

// The schema cannot represent mixed protocols. Keep those in the original title.
export function inferContrast(title: string): 'with' | 'without' | null {
  if (/\b(?:with|without)\s*(?:and|or|&|\/)\s*(?:with|without)\b/i.test(title)) return null;
  const without = /\b(?:non[- ]?contrast|(?:without|no)\s+(?:(?:iv|intravenous|oral)\s+)?contrast)\b/i.test(title);
  const withContrast = /\bwith\s+(?:(?:iv|intravenous|oral)\s+)?contrast\b/i.test(title);
  if (without === withContrast) return null;
  return without ? 'without' : 'with';
}

export function contrastSubtitle(title: string, saved: ImagingStudy['contrast']) {
  // Older records may have stored "with" for an explicit "without contrast" title.
  if (/\b(?:non-?)?contrast\b/i.test(title)) return null;
  return saved === 'with' ? 'With contrast' : saved === 'without' ? 'Without contrast' : null;
}

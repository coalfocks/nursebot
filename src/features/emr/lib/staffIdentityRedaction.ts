import type { ClinicalNote } from './types';
import type { Profile } from '../../../lib/roles';
import { hasAdminAccess } from '../../../lib/roles';

/**
 * Display-only masking of STAFF identity (names, emails, signatures) in the learner EMR chart.
 *
 * Nothing here changes stored data, API results, edit forms or audit fields: callers pass the stored text and render
 * the returned string. Admin views (super_admin, school_admin) never call it.
 *
 * What is masked (each match becomes STAFF_PLACEHOLDER):
 *  1. Known staff names taken from structured fields (note authors, attending physician), full name only, any case.
 *  2. Email addresses.
 *  3. "<signature verb> by <Name>" anywhere in a line: signed, electronically signed, e-signed, dictated, authored,
 *     written, documented, cosigned, co-signed, countersigned, attested, transcribed, reviewed, delivered, recorded.
 *  4. Labeled staff headers at the start of a line (or after "|" / ";"): Provider, Nurse, RN, Attending, Physician,
 *     Author, Resident, Midwife, Signature, Signed, ... followed by a name-shaped value (and optionally a time).
 *  5. "Name, RN"-style name + credential anywhere, "Dr. Name" anywhere, and a whole-line "— Name" trailing signature.
 *
 * Deliberately NOT masked: lowercase or non-name-shaped text after a label ("Provider: notified at 1400"), role words
 * on their own ("the nurse", "RN at bedside"), credentials on their own, single surnames without a title or credential
 * (unless they are part of a known full staff name), and anything matching the patient's own name.
 */
export const STAFF_PLACEHOLDER = '[staff]';

/** Learner (student) and sandbox/test-user chart views; anything that is not an admin view fails closed to redacted. */
export const isLearnerChartView = (profile: Profile | null | undefined): boolean => !hasAdminAccess(profile);

/** Structured author labels that are not a person and are kept in learner bylines. */
const SYSTEM_AUTHOR_LABELS = [/^student$/i, /^prior stage \d+ \(authored case\)$/i];

/** Byline text for a learner view: system labels are kept, any person/email/unknown author is hidden (null). */
export const learnerSafeAuthorLabel = (author: string | null | undefined): string | null => {
  const value = (author ?? '').trim();
  if (!value) return null;
  return SYSTEM_AUTHOR_LABELS.some((pattern) => pattern.test(value)) ? value : null;
};

// A fixed pool of fictional bylines keeps a consult stable in the list and the reader.
// Never use stored staff names, email, or the signed-in user as a seed.
const consultantNames = ['Dr. Mira Ellis', 'Dr. Jonah Park', 'Dr. Priya Hale', 'Dr. Lena Ruiz',
  'Dr. Simon Wells', 'Dr. Nina Patel', 'Dr. Daniel Chen', 'Dr. Amara Brooks'];
const consultantByline = (key: string) => {
  let value = 0;
  for (const ch of key) value = (Math.imul(value, 31) + ch.charCodeAt(0)) >>> 0;
  return consultantNames[value % consultantNames.length];
};

type DisplayNote = { id?:string } & Pick<ClinicalNote, 'type' | 'title' | 'author' | 'assignmentId' | 'overrideScope' | 'openingNurseNote' | 'openingHistoryAndPhysical'>;

// Only the rendered byline changes. Protected assignment work keeps its existing learner label.
export const simulationNoteAuthor = (note: DisplayNote): string | null => {
  const safe = learnerSafeAuthorLabel(note.author);
  if (safe) return safe;
  // Authored notes remain case history even when copied into a new attempt.
  if (note.type === 'Nurse' && note.openingNurseNote) return 'Nurse Althea';
  if (note.type === 'H&P' && note.openingHistoryAndPhysical) return 'Dr. Yost';
  if (note.assignmentId || note.overrideScope === 'assignment') return safe;
  const attribution = (note.title + ' ' + note.author).trim();
  if (/\b(?:physical therapy|physiotherapy|occupational therapy|respiratory therapy|speech therapy|therapy note|PT|OT|RT|RRT|SLP|DPT|RD|PharmD|lactation|nutrition|dietitian|social work|case management|pharmac(?:y|ist)|midwife|CNM|NP|APRN|PA-C|student|learner)\b/i.test(attribution)) return null;
  if (note.type === 'Nurse' || /\b(?:nursing|nurse|RN|LPN)\b/i.test(attribution)) return 'Nurse Althea';
  if (note.type === 'Consult') return consultantByline(note.id || note.title);
  return ['H&P', 'Progress', 'Discharge'].includes(note.type) ? 'Dr. Yost' : null;
};

const CREDENTIALS =
  'RNC-OB|RNC|RN|BSN|MSN|DNP|APRN|FNP-BC|FNP|WHNP-BC|WHNP|CNM|CNS|CRNA|NP|PA-C|PA|LPN|LVN|CNA|MD|DO|MBBS|FACOG|PhD|PharmD|RPh|IBCLC|RRT|RT';
const CRED = `(?:${CREDENTIALS})(?![A-Za-z-])\\.?`;
const CRED_TAIL = `(?:\\s*[,/]\\s*${CRED}|\\s+${CRED})*`;
/** A capitalised name word: "Jane", "O'Brien", "McNeil", "Smith-Jones" (not ALL CAPS, not a single letter). */
const WORD = "[A-Z][a-z'’][A-Za-z'’]*(?:-[A-Z][a-z'’][A-Za-z'’]*)?";
const INITIAL = '(?:\\s+[A-Z]\\.)?';
const HONORIFIC = '(?:Dr|Doctor)\\.?\\s+';
/** One to three name words (optional middle initial, optional leading Dr.). */
const NAME = `(?:${HONORIFIC})?${WORD}${INITIAL}(?:\\s+${WORD}){0,2}`;
/** Two or three name words (used where there is no label in front). */
const FULL_NAME = `${WORD}${INITIAL}(?:\\s+${WORD}){1,2}`;
const EMAIL = "[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+";

/** Case-insensitive literal without the i flag (the flag would also make the NAME pattern match lowercase prose). */
const ci = (literal: string) =>
  literal.replace(/[a-z]/gi, (ch) => `[${ch.toLowerCase()}${ch.toUpperCase()}]`).replace(/ /g, '\\s+');

const NOT_A_PERSON = new Set([
  'patient', 'pt', 'none', 'unknown', 'pending', 'self', 'family', 'mother', 'father', 'partner', 'n/a', 'na', 'tbd',
  'same', 'the', 'student', 'system', 'nursing', 'attending', 'admin', 'super admin', 'emr auto', 'staff', 'team',
  'on call', 'anesthesia', 'pharmacy', 'lab', 'obstetrics', 'ob', 'l&d', 'nurse', 'provider', 'physician', 'resident',
]);

const SIGN_VERBS = `(?:${[
  'electronically signed', 'e-signed', 'signed', 'dictated', 'authored', 'written', 'documented', 'cosigned',
  'co-signed', 'countersigned', 'attested', 'transcribed', 'reviewed', 'delivered', 'recorded',
].map(ci).join('|')})`;
const HEADER_LABELS = `(?:${[
  'attending physician', 'attending', 'primary nurse', 'charge nurse', 'delivering provider', 'delivering physician',
  'provider', 'nurse', 'rn', 'physician', 'author', 'resident', 'midwife', 'cnm', 'obstetrician', 'surgeon',
  'anesthesiologist', 'consultant', 'signature', 'signed', 'cosigner', 'clinician', 'staff',
].map(ci).join('|')})`;

const CRED_END = new RegExp(`(?:\\s*[,/]\\s*|\\s+)${CRED}\\s*$`);
const coreName = (value: string): string => {
  let name = value.trim().replace(new RegExp(`^${HONORIFIC}`), '');
  while (CRED_END.test(name)) name = name.replace(CRED_END, '');
  return name.replace(/[,.\s]+$/, '').trim();
};

export interface StaffRedactionOptions {
  /** Staff names from structured fields (note authors, attending). Neutral labels and the patient's name are ignored. */
  staffNames?: ReadonlyArray<string | null | undefined>;
  /** The patient's own name parts (first, last, preferred); never masked. */
  patientNames?: ReadonlyArray<string | null | undefined>;
}

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const tokens = (value: string) => value.toLowerCase().split(/[\s,]+/).filter(Boolean);

const makePatientGuard = (patientNames: ReadonlyArray<string | null | undefined>) => {
  const patientTokens = new Set(patientNames.flatMap((name) => tokens(name ?? '')));
  return (candidate: string): boolean => {
    const parts = tokens(coreName(candidate));
    return parts.length > 0 && parts.every((part) => patientTokens.has(part));
  };
};

const isNeutral = (candidate: string) => NOT_A_PERSON.has(coreName(candidate).toLowerCase());

const knownStaffPatterns = (
  staffNames: ReadonlyArray<string | null | undefined>,
  isPatient: (candidate: string) => boolean,
): RegExp[] => {
  const seen = new Set<string>();
  const patterns: RegExp[] = [];
  for (const raw of staffNames) {
    const name = coreName((raw ?? '').trim());
    if (!name || name.includes('@') || isNeutral(name) || isPatient(name)) continue;
    const parts = name.split(/\s+/);
    // Full names only (two or more words); a lone word is too likely to be ordinary prose.
    if (parts.length < 2 || parts.some((part) => NOT_A_PERSON.has(part.toLowerCase()))) continue;
    const key = parts.join(' ').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // A leading "Dr." and trailing credentials go with the name ("Dr. Jane Doe, MD" -> one placeholder).
    patterns.push(
      new RegExp(
        `(?<![A-Za-z])(?:${HONORIFIC})?${parts.map(escapeRegExp).join('\\s+')}(?![A-Za-z])(?:(?:\\s*,\\s*|\\s+)${CRED}${CRED_TAIL})?`,
        'gi',
      ),
    );
  }
  return patterns;
};

/** Masks staff identity in free text (note titles and bodies, the delivery note). Pure and idempotent. */
export function redactStaffIdentity(text: string | null | undefined, options: StaffRedactionOptions = {}): string {
  if (!text) return text ?? '';
  const isPatient = makePatientGuard(options.patientNames ?? []);
  const keep = (candidate: string) => isPatient(candidate) || isNeutral(candidate);
  let out = text;

  // 1. Known staff names from structured fields.
  for (const pattern of knownStaffPatterns(options.staffNames ?? [], isPatient)) {
    out = out.replace(pattern, STAFF_PLACEHOLDER);
  }

  // 2. Emails.
  out = out.replace(new RegExp(EMAIL, 'g'), STAFF_PLACEHOLDER);

  // 3. "<verb> by <Name, creds>" (the verb and anything after the name, such as the time, stay).
  out = out.replace(
    new RegExp(`(?<![A-Za-z])(${SIGN_VERBS}\\s+${ci('by')}\\s*:?\\s*)(${NAME}${CRED_TAIL})`, 'g'),
    (match, lead: string, name: string) => (keep(name) ? match : `${lead}${STAFF_PLACEHOLDER}`),
  );

  // 4. Labeled staff headers: "Provider: Name[, creds]" at a line start or after | or ;, followed by the end of the
  //    line, a separator, "on"/"at", a time/date or "(".
  out = out.replace(
    new RegExp(
      `((?:^|[|;])[ \\t]*${HEADER_LABELS}[ \\t]*:[ \\t]*)(${NAME}${CRED_TAIL})(?=[ \\t]*$|[ \\t]*[|;]|[ \\t]+(?:on|at)[ \\t]|[ \\t]*,?[ \\t]*\\d|[ \\t]*\\()`,
      'gm',
    ),
    (match, lead: string, name: string) => (keep(name) ? match : `${lead}${STAFF_PLACEHOLDER}`),
  );

  // 5a. "Jane Doe, RN" / "Jane Doe MD" anywhere (a full name AND a credential are required).
  out = out.replace(
    new RegExp(`(?<![A-Za-z])(${FULL_NAME})(?:\\s*,\\s*|\\s+)${CRED}${CRED_TAIL}`, 'g'),
    (match, name: string) => (keep(name) ? match : STAFF_PLACEHOLDER),
  );
  // 5b. "Dr. Name" anywhere.
  out = out.replace(
    new RegExp(`(?<![A-Za-z])${HONORIFIC}${WORD}(?:\\s+${WORD})?`, 'g'),
    (match) => (keep(match) ? match : STAFF_PLACEHOLDER),
  );
  // 5c. Whole-line trailing signature "— Jane Doe" (full name, nothing else on the line).
  out = out.replace(
    new RegExp(`^([ \\t]*(?:--?|–|—|~)[ \\t]*)(${FULL_NAME})[ \\t]*$`, 'gm'),
    (match, lead: string, name: string) => (keep(name) ? match : `${lead}${STAFF_PLACEHOLDER}`),
  );

  return out;
}

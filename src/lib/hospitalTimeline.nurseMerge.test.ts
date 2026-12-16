import { describe, expect, it } from 'vitest';
import {
  HOSPITAL_TIMELINE_NURSE_MARKER as MARKER,
  mergeHospitalTimelineIntoNurseContext,
  renderHospitalTimelineForNurse,
  stripHospitalTimelineFromNurseContext,
  type HospitalTimeline,
} from './hospitalTimeline';
import { findCodeStatusMentions, resolveNewPatientCodeStatus } from '../features/emr/lib/codeStatus';

const timeline = (content = 'Stable overnight.'): HospitalTimeline => ({
  encounterType: 'inpatient',
  stayDays: 2,
  priorContextHours: 12,
  entries: [
    { id: 'admit', kind: 'admission', hospitalDay: 1, relativeHoursBeforeEncounter: 40, title: 'Admission H&P', content: 'Admitted for pneumonia.' },
    { id: 'p1', kind: 'progress_note', hospitalDay: 2, relativeHoursBeforeEncounter: 20, title: 'Progress', content },
    { id: 'lab', kind: 'lab', hospitalDay: 2, relativeHoursBeforeEncounter: 10, title: 'BMP', content: 'K', analyte: 'Potassium', value: '3.1', unit: 'mmol/L' },
    { id: 'page', kind: 'nurse_page', hospitalDay: 2, relativeHoursBeforeEncounter: 2, title: 'Page', content: 'New concern.' },
  ],
});
const EMPTY: HospitalTimeline = { encounterType: 'inpatient', stayDays: 1, priorContextHours: 12, entries: [] };

const BLOCK = renderHospitalTimelineForNurse(timeline());
const NEW_BLOCK = renderHospitalTimelineForNurse(timeline('Worse: new oxygen need.'));
const OPENER = "Hi doctor, it's Jamie, the night nurse on 4 West. I'm calling about Mr. Synthetic in 402.";
const DNR = 'Patient is DNR/DNI per signed POLST. Family at bedside.';
const INLINE = `Sats 91% on 2L. See the ${MARKER} section below only if the learner asks about trends.`;

/** The code at 4ce8a2b: the marker was interpolated into a RegExp unescaped, so `[...]` became a character class. */
function legacyMerge(current: string | null | undefined, t: HospitalTimeline): string {
  const block = renderHospitalTimelineForNurse(t);
  const withoutPrevious = (current ?? '').replace(new RegExp(`\\n?${MARKER}[\\s\\S]*$`), '').trim();
  return [withoutPrevious, block].filter(Boolean).join('\n\n');
}

const standaloneMarkerCount = (text: string) => text.split('\n').filter((line) => line.trim() === MARKER).length;
const save3x = (merge: typeof legacyMerge, text: string, t: HospitalTimeline) => {
  const once = merge(text, t);
  const twice = merge(once, t);
  const thrice = merge(twice, t);
  return { once, twice, thrice };
};

type Case = { name: string; check: (merge: typeof legacyMerge) => boolean };
const cases: Case[] = [
  { name: 'plain nurse text kept, block appended', check: (m) => m(OPENER, timeline()) === `${OPENER}\n\n${BLOCK}` },
  { name: 'DNR/DNI nurse text kept verbatim', check: (m) => m(DNR, timeline()).startsWith(`${DNR}\n\n${MARKER}`) },
  { name: 'DNR/DNI still detectable after merge', check: (m) => findCodeStatusMentions([m(DNR, timeline())]).some((x) => x.kind === 'limitation') },
  { name: 'new patient is not defaulted to Full Code over merged DNR/DNI text', check: (m) => resolveNewPatientCodeStatus({ caseTexts: [m(DNR, timeline())] }).codeStatus === null },
  { name: 'opener kept after a second save', check: (m) => m(m(OPENER, timeline()), timeline()) === `${OPENER}\n\n${BLOCK}` },
  { name: 'old text above heading kept, old block replaced', check: (m) => m(`${OPENER}\n\n${BLOCK}`, timeline('Worse: new oxygen need.')) === `${OPENER}\n\n${NEW_BLOCK}` },
  { name: 'inline mention of the phrase kept', check: (m) => m(INLINE, timeline()) === `${INLINE}\n\n${BLOCK}` },
  { name: 'inline mention kept when a real block is replaced', check: (m) => m(`${INLINE}\n\n${BLOCK}`, timeline()) === `${INLINE}\n\n${BLOCK}` },
  { name: 'standalone heading present exactly once after replace', check: (m) => standaloneMarkerCount(m(`${OPENER}\n\n${BLOCK}`, timeline())) === 1 },
  { name: 'three saves identical (opener)', check: (m) => { const r = save3x(m, OPENER, timeline()); return r.once === r.twice && r.twice === r.thrice; } },
  { name: 'three saves identical (DNR + inline mention)', check: (m) => { const r = save3x(m, `${DNR}\n${INLINE}`, timeline()); return r.once === r.twice && r.twice === r.thrice && r.once.startsWith(`${DNR}\n${INLINE}`); } },
  { name: 'empty text -> block only', check: (m) => m('', timeline()) === BLOCK },
  { name: 'null text -> block only', check: (m) => m(null, timeline()) === BLOCK },
  { name: 'whitespace-only text -> block only', check: (m) => m('  \n \n', timeline()) === BLOCK },
  { name: 'no heading + empty timeline -> text unchanged', check: (m) => m(OPENER, EMPTY) === OPENER },
  { name: 'empty timeline removes the old block, keeps text', check: (m) => m(`${OPENER}\n\n${BLOCK}`, EMPTY) === OPENER },
  { name: 'heading at start (block only) replaced', check: (m) => m(BLOCK, timeline('Worse: new oxygen need.')) === NEW_BLOCK },
  { name: 'bare heading at end removed then one block appended', check: (m) => m(`${OPENER}\n${MARKER}`, timeline()) === `${OPENER}\n\n${BLOCK}` },
  { name: 'Windows line endings above heading kept', check: (m) => m(`Line one.\r\nLine two DNR.\r\n\r\n${BLOCK.replace(/\n/g, '\r\n')}`, timeline()) === `Line one.\r\nLine two DNR.\n\n${BLOCK}` },
  { name: 'Windows line endings idempotent', check: (m) => { const r = save3x(m, `Line one.\r\nLine two.\r\n`, timeline()); return r.once === r.twice && r.twice === r.thrice && r.once.startsWith('Line one.\r\nLine two.'); } },
  { name: 'heading with surrounding spaces recognised', check: (m) => m(`${OPENER}\n\n   ${MARKER}  \nold fact`, timeline()) === `${OPENER}\n\n${BLOCK}` },
  { name: 'section after the block under another heading kept', check: (m) => m(`${OPENER}\n\n${BLOCK}\n[ESCALATION RULES]\nCall rapid response if SBP < 90.`, timeline()) === `${OPENER}\n\n[ESCALATION RULES]\nCall rapid response if SBP < 90.\n\n${BLOCK}` },
  { name: 'duplicate old blocks collapse to one', check: (m) => m(`${OPENER}\n\n${BLOCK}\n\n${BLOCK}`, timeline()) === `${OPENER}\n\n${BLOCK}` },
  { name: 'lower-case look-alike line is not the marker', check: (m) => m('[authored hospital course]\nkeep me', timeline()) === `[authored hospital course]\nkeep me\n\n${BLOCK}` },
  { name: 'text starting with marker letters kept (char-class trap)', check: (m) => m('Sats 88% on RA. HR 120. Comfort care only discussed.', timeline()) === `Sats 88% on RA. HR 120. Comfort care only discussed.\n\n${BLOCK}` },
  { name: 'bracketed non-heading text kept', check: (m) => m('[A] vitals q4h, [B] strict I/O', timeline()) === `[A] vitals q4h, [B] strict I/O\n\n${BLOCK}` },
];

describe('mergeHospitalTimelineIntoNurseContext (literal standalone heading, idempotent)', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    expect(c.check(mergeHospitalTimelineIntoNurseContext)).toBe(true);
  });

  it('the 4ce8a2b regex fails most of these cases (reference copy, character-class bug)', () => {
    const legacyPasses = cases.filter((c) => c.check(legacyMerge)).length;
    const newPasses = cases.filter((c) => c.check(mergeHospitalTimelineIntoNurseContext)).length;
    expect(newPasses).toBe(cases.length);
    expect(legacyPasses).toBeLessThan(cases.length / 2);
    // The exact symptom from review: DNR/DNI nurse text is reduced to an empty prefix.
    expect(legacyMerge(DNR, timeline())).toBe(BLOCK);
  });

  it('strip keeps the text above the heading and is a no-op on text without the heading', () => {
    expect(stripHospitalTimelineFromNurseContext(`${OPENER}\n\n${BLOCK}`)).toBe(OPENER);
    expect(stripHospitalTimelineFromNurseContext(INLINE)).toBe(INLINE);
    expect(stripHospitalTimelineFromNurseContext(undefined)).toBe('');
  });
});

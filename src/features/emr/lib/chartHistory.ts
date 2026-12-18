import type { ClinicalNote } from './types';

export const disciplines = ['Nursing', 'Physical therapy', 'Occupational therapy', 'Respiratory therapy',
  'Social work', 'Case management', 'Speech therapy', 'Nutrition', 'Lactation'] as const;
export type ChartEntry = {
  discipline: typeof disciplines[number];
  phase: string;
  title: string;
  content: string;
  planned: boolean;
  // Omitted for legacy snapshots and entries that predate the linked assessment.
  afterSource?: true;
};

export function parseHistory(input: unknown, linked = false): ChartEntry[] {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 60) throw new Error('Invalid chart history.');
  return input.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).length !== (item.afterSource === true ? 6 : 5) ||
        ('afterSource' in item && (!linked || item.afterSource !== true)) || !disciplines.includes(item.discipline) ||
        typeof item.planned !== 'boolean' || typeof item.phase !== 'string' || typeof item.title !== 'string' ||
        typeof item.content !== 'string' || !item.phase.trim() || item.phase.length > 100 ||
        !item.title.trim() || item.title.length > 160 || !item.content.trim() || item.content.length > 16000)
      throw new Error('Incomplete chart entry.');
    return { discipline: item.discipline, phase: item.phase.trim(), title: item.title.trim(),
      content: item.content.trim(), planned: item.planned, ...(item.afterSource === true && { afterSource: true as const }) };
  });
}

export function validHistory(input: ChartEntry[] | undefined, primary: string, linked = false) {
  try {
    const entries = parseHistory(input, linked);
    return new Set([primary.trim(), ...entries.map(entry => entry.content)]).size === entries.length + 1;
  } catch { return false; }
}

// Project only for reading. The signed opening snapshot remains the sole editable parent in Admin.
export function chartRows(note: ClinicalNote): ClinicalNote[] {
  if (!note.openingNurseNote) return [note];
  const primary = note.nurseSource ? [] : [note];
  if (!note.openingHistory?.length) return primary;
  return [...primary, ...note.openingHistory.map((entry, i): ClinicalNote => ({
    ...note, id: note.id + ':history:' + i, openingHistory: undefined, nurseSource: undefined,
    type: entry.discipline === 'Nursing' ? 'Nurse' : 'Consult',
    historicalEntry: entry,
    title: entry.title, content: entry.content,
    author: [entry.discipline, ...(entry.planned ? ['Plan only'] : []), entry.phase].join(' · '),
  }))];
}

// Leave existing snapshots in their original order. Show a later shift
// immediately above the linked assessment, regardless of charting time.
export function orderChartRows(notes: ClinicalNote[]): ClinicalNote[] {
  const rows = notes.filter(note => !note.nurseSource).flatMap(chartRows);
  for (const group of notes.filter(note => note.nurseSource)) {
    for (const row of chartRows(group)) {
      const index = row.historicalEntry?.afterSource
        ? rows.findIndex(note => note.id === group.nurseSource?.id) : -1;
      if (index >= 0) rows.splice(index, 0, row);
      else rows.push(row);
    }
  }
  return rows;
}

export function chartCategory(item: ClinicalNote) {
  return item.historicalEntry && item.type !== 'Nurse' ? 'Care team' : item.type;
}

// Rendering only. Leave recorded intervals and clinical prose containing "before" intact.
export const authoredNursing = (note: ClinicalNote) => note.type === 'Nurse' &&
  (note.openingNurseNote || (!note.assignmentId && note.overrideScope !== 'assignment' &&
    !/^(student|learner|prior stage\b)/i.test(note.author?.trim() ?? '')));

export function chartHeading(label: string) {
  return label.replace(/(?:^|\s+[-–—|·]\s+|\s+\()(?:before (?:the )?[ae]vents?|pre[- ]?events?)\)?\s*:?\s*$/i, '').trim();
}

export function chartNarrative(note: ClinicalNote) {
  if (!authoredNursing(note)) return note.content;
  return note.content
    .replace(/^(?:before (?:the )?[ae]vents?|pre[- ]?events?)[ \t]*:?[ \t]*\r?\n/i, '')
    .replace(/^At the initial page:[ \t]*/m, '')
    .replace(/^(NURSING MEDICATION ADMINISTRATION — Hospital day 2, evening) \(T[−-]30 minutes\)(?=\r?$)/m, '$1')
    .replace(/^PRE-OPENING NURSING NOTE — T[−-]3 hours, first inpatient night(?=\r?$)/m, 'NURSING NOTE — first inpatient night')
    .replace(/^(Date: \d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2})[ \t]*\|[ \t]*Author:[ \t]*[^|\r\n]+,[ \t]*RN[ \t]*(?=\r?$)/m, '$1');
}

type Pair = NonNullable<ClinicalNote['duplicatePair']>;

export function parsePair(value: unknown): Pair {
  const p = value as Pair;
  if (!p || typeof p !== 'object' || Object.keys(p).length !== 4 ||
      typeof p.nurseId !== 'string' || typeof p.hpId !== 'string' || !p.nurseId || !p.hpId || p.hpId === p.nurseId ||
      !Number.isSafeInteger(p.nurseVersion) || p.nurseVersion < 1 || !Number.isSafeInteger(p.hpVersion) || p.hpVersion < 1)
    throw new Error('Invalid source notes.');
  return { nurseId:p.nurseId, nurseVersion:p.nurseVersion, hpId:p.hpId, hpVersion:p.hpVersion };
}

export function samePair(a?: Pair, b?: Pair) {
  return a?.nurseId === b?.nurseId && a?.hpId === b?.hpId &&
    a?.nurseVersion === b?.nurseVersion && a?.hpVersion === b?.hpVersion;
}

// Only replace an exact, unambiguous copy. Never infer a match from title or patient alone.
export function duplicateAssessment(notes: ClinicalNote[], patientId: string, roomId?: number | null): Pair | undefined {
  if (!roomId) return;
  const sources = notes.filter(n => n.patientId === patientId && !n.assignmentId && !n.openingNurseNote &&
    !n.openingHistoryAndPhysical && n.id && n.recordVersion != null && n.recordVersion > 0 &&
    ((n.overrideScope === 'baseline' && n.roomId == null) || (n.overrideScope === 'room' && n.roomId === roomId)));
  const pairs: Pair[] = [];
  for (const n of sources.filter(n => n.type === 'Nurse')) {
    const a = n.content.replace(/\r\n/g, '\n');
    if (a.length < 500) continue;
    for (const h of sources.filter(h => h.type === 'H&P')) {
      const b = h.content.replace(/\r\n/g, '\n');
      if (a === b || a === b.replace(/^Weight: [0-9]+(?:\.[0-9]+)? kg\.?\n/m, ''))
        pairs.push({ nurseId:n.id!, nurseVersion:n.recordVersion!, hpId:h.id!, hpVersion:h.recordVersion! });
    }
  }
  return pairs.length === 1 ? pairs[0] : undefined;
}

import { describe, expect, it } from 'vitest';
import { filterVitalsVisibleToAttempt } from './flowsheet-visibility';

const legacy = { id: 'legacy', room_id: null };
const roomRow = { id: 'room-row', room_id: 34 };
const corr = { id: 'corr', room_id: 34, corrects_vital_id: 'legacy', effective_from: '2026-12-13T05:00:00Z', flowsheet_exact_room: true };
const corr2 = { id: 'corr2', room_id: 34, corrects_vital_id: 'corr', effective_from: '2026-12-13T07:00:00Z', flowsheet_exact_room: true };
const added = { id: 'added', room_id: 34, effective_from: '2026-12-13T05:30:00Z', flowsheet_exact_room: true };
const otherRoom = { id: 'other', room_id: 35, corrects_vital_id: 'room-row', effective_from: '2026-12-13T04:00:00Z', flowsheet_exact_room: true };
const all = [legacy, roomRow, corr, corr2, added, otherRoom];
const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

describe('filterVitalsVisibleToAttempt', () => {
  it('passes legacy rows through unchanged (no flowsheet columns)', () => {
    expect(ids(filterVitalsVisibleToAttempt([legacy, roomRow], { roomId: 34, caseStartedAt: null }))).toEqual(['legacy', 'room-row']);
  });
  it('attempt started before any edit sees only legacy rows', () => {
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 34, caseStartedAt: '2026-12-13T04:59:59Z' }))).toEqual(['legacy', 'room-row']);
  });
  it('a correction effective at Case Start replaces the original (no double count); later edits are not shown', () => {
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 34, caseStartedAt: '2026-12-13T06:00:00Z' }))).toEqual(['added', 'corr', 'room-row']);
  });
  it('a later attempt sees the chain head only', () => {
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 34, caseStartedAt: '2026-12-13T08:00:00Z' }))).toEqual(['added', 'corr2', 'room-row']);
  });
  it('exact-room rows never leak to another room; that room keeps its own original', () => {
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 35, caseStartedAt: '2026-12-13T08:00:00Z' }))).toEqual(['legacy', 'other']);
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 36, caseStartedAt: '2026-12-13T08:00:00Z' }))).toEqual(['legacy', 'room-row']);
  });
  it('unknown Case Start fails closed for flowsheet rows', () => {
    expect(ids(filterVitalsVisibleToAttempt(all, { roomId: 34, caseStartedAt: null }))).toEqual(['legacy', 'room-row']);
  });
});

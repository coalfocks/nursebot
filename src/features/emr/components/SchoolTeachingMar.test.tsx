import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchoolTeachingMar } from './SchoolTeachingMar';
import type { Patient } from '../lib/types';
const { read, auth } = vi.hoisted(() => ({ read: vi.fn(), auth: { profile: { id: 'admin-a', role: 'school_admin', school_id: 'school-a' } } }));
vi.mock('../lib/teachingMar', () => ({ readTeachingMar: read }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
const patient: Patient = { id: 'p', roomId: 53, mrn: 'QA', firstName: 'Synthetic', lastName: 'Chart', dateOfBirth: '2000-01-01', gender: 'Other', allergies: [] };
const ready = (name = 'Stage A') => ({ status: 'ready', source: 'published', events: [{ medicationName: name, dose: '0', status: 'Given' }] });
beforeEach(() => { read.mockReset(); auth.profile.id = 'admin-a'; });
afterEach(() => vi.useRealTimers());
describe('read-only school teaching MAR', () => {
 it('requires an exact stage and sends no read before one is chosen', () => {
  render(<SchoolTeachingMar patient={{ ...patient, roomId: null }} />);
  expect(screen.getByText(/Select an exact room/)).toBeInTheDocument(); expect(read).not.toHaveBeenCalled();
 });
 it('shows pending, then teaching-only rows without authoring controls', async () => {
  let resolve!: (value: unknown) => void; read.mockReturnValue(new Promise(r => { resolve = r; }));
  render(<SchoolTeachingMar patient={patient} />); expect(screen.getByRole('status')).toHaveTextContent('Loading');
  await act(async () => resolve(ready())); expect(screen.getByText('Stage A')).toBeInTheDocument();
  expect(read).toHaveBeenCalledWith('p', 53); expect(screen.queryByRole('button')).not.toBeInTheDocument();
 });
 it.each(['empty', 'missing'])('distinguishes %s from failures', async status => {
  read.mockResolvedValue({ status, source: status === 'empty' ? 'published' : null, events: [] });
  render(<SchoolTeachingMar patient={patient} />);
  expect(await screen.findByText(status === 'empty' ? 'Confirmed empty teaching history.' : 'No teaching history source is available for this stage.')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
 });
 it('labels saved-only history unpublished', async () => {
  read.mockResolvedValue({ ...ready(), source: 'saved-unpublished' }); render(<SchoolTeachingMar patient={patient} />);
  expect(await screen.findByText(/Unpublished saved history/)).toBeInTheDocument();
 });
 it('failed reads allow retry without an empty claim', async () => {
  read.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(ready()); render(<SchoolTeachingMar patient={patient} />);
  await screen.findByRole('alert'); expect(screen.queryByText(/Confirmed empty/)).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Retry teaching MAR' })); await screen.findByText('Stage A'); expect(read).toHaveBeenCalledTimes(2);
 });
 it('ignores previous-stage and account replies', async () => {
  let old!: (v: unknown) => void; read.mockReturnValueOnce(new Promise(r => { old = r; })).mockResolvedValue(ready('Stage B'));
  const view = render(<SchoolTeachingMar patient={patient} />);
  auth.profile.id = 'admin-b'; view.rerender(<SchoolTeachingMar patient={{ ...patient, roomId: 51 }} />);
  await screen.findByText('Stage B'); await act(async () => old(ready('Old stage')));
  expect(screen.queryByText('Old stage')).not.toBeInTheDocument();
 });
 it('times out after 15s, retries, and ignores the timed-out reply', async () => {
  vi.useFakeTimers(); let old!: (v: unknown) => void;
  read.mockReturnValueOnce(new Promise(r => { old = r; })).mockResolvedValue(ready('Recovered'));
  render(<SchoolTeachingMar patient={patient} />); await act(async () => vi.advanceTimersByTime(15000));
  expect(screen.getByRole('alert')).toBeInTheDocument(); fireEvent.click(screen.getByRole('button'));
  await act(async () => {}); expect(screen.getByText('Recovered')).toBeInTheDocument();
  await act(async () => old(ready('Late'))); expect(screen.queryByText('Late')).not.toBeInTheDocument();
 });
});
it('an invalid source is unavailable, never confirmed empty or partial rows', async () => {
  read.mockResolvedValue({ status: 'unavailable', source: 'published', events: [] });
  render(<SchoolTeachingMar patient={patient} />); await screen.findByRole('alert');
  expect(screen.queryByText(/Confirmed empty/)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Retry teaching MAR' })).toBeInTheDocument();
});
it('shows positive relative offsets as hours prior', async () => {
  read.mockResolvedValue({ status: 'ready', source: 'manual', events: [{ medicationName: 'Synthetic prior care', relativeOffsetHours: 4 }] });
  render(<SchoolTeachingMar patient={patient} />); await screen.findByText('4 h prior');
});

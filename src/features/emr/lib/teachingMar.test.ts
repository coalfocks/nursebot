import { beforeEach, expect, it, vi } from 'vitest';
import { readTeachingMar } from './teachingMar';
const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc } }));
beforeEach(() => rpc.mockReset());
it('requests exactly the selected patient and stage with no assignment or school override', async () => {
 rpc.mockResolvedValue({ data: { status: 'ready', source: 'published', events: [{ medicationName: 'Synthetic' }] }, error: null });
 expect((await readTeachingMar('patient', 51)).status).toBe('ready');
 expect(rpc).toHaveBeenCalledWith('get_school_teaching_mar', { p_patient_id: 'patient', p_room_id: 51 });
});
it.each([null, {}, { status: 'empty', source: 'published', events: null }, { status: 'ready', source: 'published', events: [null] }])('rejects unconfirmed data %j', async data => {
 rpc.mockResolvedValue({ data, error: null }); await expect(readTeachingMar('patient', 51)).rejects.toThrow();
});
it('does not turn server refusals or failures into empty history', async () => {
 rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'denied' } });
 await expect(readTeachingMar('patient', 51)).rejects.toThrow();
});
it('preserves an explicit unavailable response without relabeling it empty', async () => {
 rpc.mockResolvedValue({ data: { status: 'unavailable', source: 'published', events: [] }, error: null });
 expect((await readTeachingMar('patient', 51)).status).toBe('unavailable');
});

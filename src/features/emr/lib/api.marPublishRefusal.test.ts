import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { isMarPublishRefusal, MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE } from '../../../lib/roles';

// PR 93 item 18: publishing MAR is Super Admin only. A server refusal must surface one clear message instead of a
// raw Postgres error (and must not look like a retryable unknown outcome).
const mocks = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: mocks.rpc } }));
import { emrApi } from './api';

const packet = { patientId: 'synthetic-patient', roomId: 119, caseVersion: 'room-119-mar-v1', revision: 1, events: [] };
const refusals = [
  { message: 'MAR_PUBLISH_SUPER_ADMIN_ONLY: only a Super Admin can publish MAR case versions.', code: '42501' },
  { message: 'CASE_READ_ONLY: only a Super Admin can change teaching content (manual_mar_packets).', code: '42501' },
  { message: 'permission denied for function publish_manual_mar_packet_from_history', code: '42501' },
];

beforeEach(() => { vi.clearAllMocks(); });

describe('MAR publish refusals (server: only Super Admin can publish)', () => {
  it.each(refusals)('publish from saved history maps "$message" to the Super Admin message', async (error) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    await expect(emrApi.publishManualMarPacketFromHistory(119, 1, 'room-119-mar-v1', '00000000-0000-4000-8000-000000000181'))
      .resolves.toEqual({ ok: false, error: MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE });
  });

  it.each(refusals)('manual packet save maps "$message" to the Super Admin message', async (error) => {
    mocks.rpc.mockResolvedValue({ data: null, error });
    await expect(emrApi.saveManualMarPacket(packet, '00000000-0000-4000-8000-000000000182')).resolves.toEqual({ ok: false, error: MAR_PUBLISH_SUPER_ADMIN_ONLY_MESSAGE });
  });

  it('keeps every other error code verbatim (conflicts and network errors keep their own handling)', async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'MANUAL_MAR_REVISION_CONFLICT', code: 'P0001' } });
    await expect(emrApi.saveManualMarPacket(packet, '00000000-0000-4000-8000-000000000183')).resolves.toEqual({ ok: false, error: 'MANUAL_MAR_REVISION_CONFLICT' });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } });
    await expect(emrApi.publishManualMarPacketFromHistory(119, 1, 'room-119-mar-v1', '00000000-0000-4000-8000-000000000184')).resolves.toEqual({ ok: false, error: 'Failed to fetch' });
  });

  it('isMarPublishRefusal recognises only role refusals', () => {
    expect(isMarPublishRefusal('MAR_PUBLISH_SUPER_ADMIN_ONLY: x')).toBe(true);
    expect(isMarPublishRefusal('CASE_READ_ONLY: x')).toBe(true);
    expect(isMarPublishRefusal('anything', '42501')).toBe(true);
    expect(isMarPublishRefusal('MAR_ADMIN_REQUIRED', 'P0001')).toBe(false);
    expect(isMarPublishRefusal(null)).toBe(false);
  });
});

describe('no client path publishes authored MAR case versions', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

  it('the app source never calls publish_mar_case_version or publish_mar_case_version_from_manual_packet', () => {
    const callers = files(join(process.cwd(), 'src')).filter((path) => /publish_mar_case_version/.test(readFileSync(path, 'utf8')));
    expect(callers).toEqual([]);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { useState } from 'react';
import { PlaybackReporter, type PlaybackReport, type SendResult } from '../../lib/playbackEvidence';
import { PLAYBACK_RETRY_MS, usePlaybackEvidence } from './usePlaybackEvidence';

// The final interval sent on `ended` must not be stranded when the server
// defers it (accepted:false "too fast", or a network blip): nothing else will
// flush once playback has stopped, so the hook retries a few times.

function Player({ reporter, onFlushed, now }: { reporter: PlaybackReporter; onFlushed: () => void; now: () => number }) {
  const [el, setEl] = useState<HTMLVideoElement | null>(null);
  usePlaybackEvidence(el, { id: 'v1', version: 1 }, reporter, { onFlushed, now });
  return <video ref={setEl} data-testid="v" />;
}

describe('usePlaybackEvidence: final report retry', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('retries a deferred final (ended) report until the server accepts it, then refreshes progress once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const results: SendResult[] = [{ kind: 'ok', accepted: false, acceptedEnd: null, covered: false }, { kind: 'retry' }, { kind: 'retry' }];
    const sent: PlaybackReport[] = [];
    const reporter = new PlaybackReporter(async (report) => { sent.push(report); return results.shift() ?? { kind: 'ok', accepted: true, acceptedEnd: report.end, covered: true }; });
    const onFlushed = vi.fn();
    let wall = 0;
    const view = render(<Player reporter={reporter} onFlushed={onFlushed} now={() => wall} />);
    const el = view.getByTestId('v') as HTMLVideoElement;
    const media = { t: 0, paused: true, ended: false };
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => media.t });
    Object.defineProperty(el, 'paused', { configurable: true, get: () => media.paused });
    Object.defineProperty(el, 'ended', { configurable: true, get: () => media.ended });
    Object.defineProperty(el, 'playbackRate', { configurable: true, get: () => 1 });
    Object.defineProperty(el, 'seeking', { configurable: true, get: () => false });
    const fire = async (type: string) => { await act(async () => { el.dispatchEvent(new Event(type)); }); };

    media.paused = false; await fire('playing');
    for (let i = 1; i <= 12; i += 1) { wall += 250; media.t = i * 0.25; await fire('timeupdate'); }
    wall += 250; media.t = 3.1; media.paused = true; media.ended = true;
    await fire('pause'); await fire('ended');
    // pause (ended=true) sends the final interval; the `ended` event re-drains the deferred queue once.
    expect(sent.map((r) => [r.start, r.end, r.final])).toEqual([[0, 3.1, true], [0, 3.1, true]]);
    expect(reporter.pending).toBe(1);
    expect(onFlushed).not.toHaveBeenCalled();

    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYBACK_RETRY_MS); });
    expect(sent).toHaveLength(3); // network blip: retried again later
    expect(reporter.pending).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYBACK_RETRY_MS); });
    expect(sent).toHaveLength(4);
    expect(reporter.pending).toBe(0);
    expect(onFlushed).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYBACK_RETRY_MS * 5); });
    expect(sent).toHaveLength(4); // nothing pending: no more retries
    view.unmount();
  });

  it('stops retrying when the page unmounts', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const send = vi.fn(async (): Promise<SendResult> => ({ kind: 'retry' }));
    const reporter = new PlaybackReporter(send);
    let wall = 0;
    const view = render(<Player reporter={reporter} onFlushed={() => undefined} now={() => wall} />);
    const el = view.getByTestId('v') as HTMLVideoElement;
    const media = { t: 0, paused: false };
    Object.defineProperty(el, 'currentTime', { configurable: true, get: () => media.t });
    Object.defineProperty(el, 'paused', { configurable: true, get: () => media.paused });
    Object.defineProperty(el, 'playbackRate', { configurable: true, get: () => 1 });
    await act(async () => { el.dispatchEvent(new Event('playing')); });
    for (let i = 1; i <= 8; i += 1) { wall += 250; media.t = i * 0.25; await act(async () => { el.dispatchEvent(new Event('timeupdate')); }); }
    media.paused = true;
    await act(async () => { el.dispatchEvent(new Event('pause')); });
    expect(send).toHaveBeenCalledTimes(1);
    view.unmount();
    const afterUnmount = send.mock.calls.length; // unmount flushes the queue once more
    await act(async () => { await vi.advanceTimersByTimeAsync(PLAYBACK_RETRY_MS * 10); });
    expect(send.mock.calls.length).toBe(afterUnmount);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { PlaybackReporter, PlaybackSegmentTracker, interpretRecordResult, parsePlaybackProgress, type PlaybackReport, type SendResult } from './playbackEvidence';

/** Plays from `from` to `to` in 0.25 s ticks at `rate`, wall clock advancing in real time / rate. */
function playRange(tracker: PlaybackSegmentTracker, from: number, to: number, wall: { t: number }, rate = 1) {
  let due = false;
  for (let t = from + 0.25; t <= to + 1e-9; t += 0.25) {
    wall.t += 250 / rate;
    due = tracker.tick(Math.round(t * 1000) / 1000, rate, wall.t) || due;
  }
  return due;
}

describe('PlaybackSegmentTracker', () => {
  it('accumulates continuous play and signals a flush about every 10 s', () => {
    const tracker = new PlaybackSegmentTracker(); const wall = { t: 0 };
    tracker.play(0, wall.t);
    expect(playRange(tracker, 0, 9.5, wall)).toBe(false);
    expect(playRange(tracker, 9.5, 10, wall)).toBe(true);
    expect(tracker.take()).toEqual([{ start: 0, end: 10 }]);
    // continues from the cut point without a gap
    playRange(tracker, 10, 14, wall);
    tracker.stop(14, 1, wall.t);
    expect(tracker.take()).toEqual([{ start: 10, end: 14 }]);
  });

  it('discards the open segment on a seek and on a timeupdate jump > 1.5 s', () => {
    const tracker = new PlaybackSegmentTracker(); const wall = { t: 0 };
    tracker.play(0, 0);
    playRange(tracker, 0, 4, wall);
    tracker.interrupt(); // seeking
    tracker.play(30, wall.t); // seeked
    playRange(tracker, 30, 33, wall);
    wall.t += 250; tracker.tick(60, 1, wall.t); // silent jump (no seeking event)
    playRange(tracker, 60, 62, wall);
    tracker.stop(62, 1, wall.t);
    // both the pre-seek [0,4] and the segment containing the silent jump [30,33] are discarded
    expect(tracker.take()).toEqual([{ start: 60, end: 62 }]);
  });

  it('ignores playback above 2x and media time racing ahead of the wall clock', () => {
    const tracker = new PlaybackSegmentTracker(); const wall = { t: 0 };
    tracker.play(0, 0);
    playRange(tracker, 0, 6, wall, 4);
    tracker.stop(6, 4, wall.t);
    expect(tracker.take()).toEqual([]);
    tracker.play(10, wall.t);
    // rate reports 1x but media advances 1 s per 100 ms of wall clock
    for (let t = 11; t <= 20; t += 1) { wall.t += 100; tracker.tick(t, 1, wall.t); }
    tracker.stop(20, 1, wall.t);
    expect(tracker.take()).toEqual([]);
    tracker.play(20, wall.t);
    playRange(tracker, 20, 26, wall, 2);
    tracker.stop(26, 2, wall.t);
    expect(tracker.take()).toEqual([{ start: 20, end: 26 }]);
  });

  it('caps each reported interval at 30 s', () => {
    const tracker = new PlaybackSegmentTracker(); const wall = { t: 0 };
    tracker.play(0, 0);
    playRange(tracker, 0, 70, wall);
    tracker.stop(70, 1, wall.t);
    expect(tracker.take()).toEqual([{ start: 0, end: 30 }, { start: 30, end: 60 }, { start: 60, end: 70 }]);
  });
});

const report = (start: number, end: number): PlaybackReport => ({ videoId: 'v', videoVersion: 1, start, end });
const ok = (acceptedEnd: number): SendResult => ({ kind: 'ok', accepted: true, acceptedEnd, covered: false });

describe('PlaybackReporter', () => {
  it('missing RPC (preview DB before the migration): disables itself and warns once', async () => {
    const send = vi.fn(async () => ({ kind: 'missing' }) as SendResult);
    const warn = vi.fn();
    const reporter = new PlaybackReporter(send, undefined, warn);
    reporter.enqueue([report(0, 10), report(10, 20)]);
    await reporter.flush();
    reporter.enqueue([report(20, 30)]);
    await reporter.flush();
    expect(send).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(reporter.isDisabled).toBe(true);
  });

  it('retries transient failures on the next flush and continues a truncated report from acceptedEnd', async () => {
    const results: SendResult[] = [{ kind: 'retry' }, ok(4), ok(10)];
    const send = vi.fn(async (sent: PlaybackReport) => { void sent; return results.shift() ?? ok(99); });
    const reporter = new PlaybackReporter(send);
    reporter.enqueue([report(0, 10)]);
    await reporter.flush();
    expect(reporter.pending).toBe(1);
    await reporter.flush();
    expect(reporter.pending).toBe(1); // [4,10] left after truncation
    await reporter.flush();
    expect(send.mock.calls.map((call) => [call[0].start, call[0].end])).toEqual([[0, 10], [0, 10], [4, 10]]);
    expect(reporter.pending).toBe(0);
    expect(reporter.recorded).toBe(2);
  });

  it('drops permanently rejected reports and keepalive-fires everything on pagehide', async () => {
    expect(interpretRecordResult(null, { message: 'PLAYBACK_DURATION_UNKNOWN' }).kind).toBe('rejected');
    expect(interpretRecordResult(null, { message: 'x', code: 'PGRST202' }).kind).toBe('missing');
    expect(interpretRecordResult(null, { message: 'network' }).kind).toBe('retry');
    const send = vi.fn(async (sent: PlaybackReport, options: { keepalive: boolean }) => { void sent; void options; return ok(10); });
    const reporter = new PlaybackReporter(send);
    reporter.enqueue([report(0, 5), report(5, 10)]);
    await reporter.flush({ keepalive: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.every((call) => call[1].keepalive)).toBe(true);
  });
});

describe('parsePlaybackProgress', () => {
  it('parses the contract shape defensively', () => {
    expect(parsePlaybackProgress({ covered: 6, total: 7, complete: false, videos: [{ videoId: 'a', videoVersion: 1, title: 'A', required: false, covered: false }, null] }))
      .toEqual({ covered: 6, total: 7, complete: false, videos: [{ videoId: 'a', videoVersion: 1, title: 'A', required: false, covered: false }] });
    expect(parsePlaybackProgress(null)).toEqual({ covered: 0, total: 0, complete: false, videos: [] });
    expect(parsePlaybackProgress({ covered: 0, total: 0, complete: true }).complete).toBe(false);
  });
});

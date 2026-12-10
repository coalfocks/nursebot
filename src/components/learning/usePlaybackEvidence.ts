import { useEffect, useRef } from 'react';
import { MAX_PLAYBACK_RATE, PlaybackSegmentTracker, type PlaybackReporter } from '../../lib/playbackEvidence';

type VideoKey = { id: string; version: number } | null;

/** Reports the server deferred (too fast / network) are retried this often, a few times, even after playback stopped. */
export const PLAYBACK_RETRY_MS = 3000;
const MAX_RETRIES = 5;

/**
 * Instruments a <video> element so only genuine continuous playback is
 * reported (see PlaybackSegmentTracker). Flushes about every 10 s of play and
 * on pause, ended, tab hide and pagehide; when the video changes or the page
 * unmounts the open segment is flushed too. Listeners only observe: they never
 * call play/pause/seek or touch the element's state, so reporting can never
 * break playback.
 */
export function usePlaybackEvidence(
  element: HTMLVideoElement | null,
  video: VideoKey,
  reporter: PlaybackReporter | null,
  options: { onFlushed?: () => void; now?: () => number } = {},
) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const retry = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempts: number; stopped: boolean }>({ timer: null, attempts: 0, stopped: false });

  // Retries outlive a video change (they only drain the page-level queue) but not the page.
  useEffect(() => {
    const state = retry.current;
    state.stopped = false;
    return () => { if (state.timer) clearTimeout(state.timer); state.timer = null; state.attempts = 0; state.stopped = true; };
  }, [reporter]);
  const videoId = video?.id ?? null;
  const videoVersion = video?.version ?? null;

  useEffect(() => {
    if (!element || !videoId || videoVersion === null || !reporter) return undefined;
    const now = () => (optionsRef.current.now ?? Date.now)();
    const tracker = new PlaybackSegmentTracker();
    const time = () => (Number.isFinite(element.currentTime) ? element.currentTime : null);

    const flush = (keepalive = false) => {
      try {
        const segments = tracker.take();
        if (reporter.isDisabled) return;
        reporter.enqueue(segments.map((segment) => ({ ...segment, videoId, videoVersion })));
        if (reporter.pending === 0) return;
        send(keepalive);
      } catch (error) {
        console.warn('Playback evidence flush failed', error);
      }
    };
    const send = (keepalive: boolean) => {
      const before = reporter.recorded;
      void reporter.flush({ keepalive }).then(() => {
        if (keepalive) return;
        if (reporter.recorded > before) optionsRef.current.onFlushed?.();
        scheduleRetry();
      }, () => undefined);
    };
    const scheduleRetry = () => {
      const state = retry.current;
      if (reporter.isDisabled || reporter.pending === 0) { state.attempts = 0; return; }
      if (state.stopped || state.timer || state.attempts >= MAX_RETRIES) return;
      state.attempts += 1;
      state.timer = setTimeout(() => {
        state.timer = null;
        try { send(false); } catch (error) { console.warn('Playback evidence retry failed', error); }
      }, PLAYBACK_RETRY_MS);
    };
    const guard = (handler: () => void) => () => { try { handler(); } catch (error) { console.warn('Playback evidence handler failed', error); } };

    const onPlaying = guard(() => { const t = time(); if (t !== null) tracker.play(t, now()); });
    const onTimeUpdate = guard(() => {
      if (element.paused || element.seeking) return;
      const t = time();
      if (t !== null && tracker.tick(t, element.playbackRate, now())) flush();
    });
    const onSeeking = guard(() => tracker.interrupt());
    const onSeeked = guard(() => { const t = time(); if (!element.paused && t !== null) tracker.play(t, now()); });
    const onRateChange = guard(() => { if (element.playbackRate > MAX_PLAYBACK_RATE) tracker.interrupt(); });
    const onStop = guard(() => { tracker.stop(time(), element.playbackRate, now()); flush(); });
    // Reaching the end: browsers fire pause (with ended=true) and then ended.
    // Either one closes the last interval at currentTime, keeping a short tail.
    const onEnd = guard(() => { tracker.end(time(), element.playbackRate, now()); flush(); });
    const onPause = guard(() => (element.ended ? onEnd() : onStop()));
    // Keepalive flush; if the media keeps playing (background tab, bfcache) continue from here.
    const flushNow = () => { tracker.stop(time(), element.playbackRate, now()); flush(true); const t = time(); if (!element.paused && t !== null) tracker.play(t, now()); };
    const onHide = guard(() => { if (document.visibilityState === 'hidden') flushNow(); });
    const onPageHide = guard(flushNow);

    const mediaEvents: Array<[string, () => void]> = [
      ['playing', onPlaying], ['timeupdate', onTimeUpdate], ['seeking', onSeeking], ['seeked', onSeeked],
      ['ratechange', onRateChange], ['pause', onPause], ['ended', onEnd],
    ];
    for (const [name, handler] of mediaEvents) element.addEventListener(name, handler);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      for (const [name, handler] of mediaEvents) element.removeEventListener(name, handler);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      try { tracker.stop(time(), element.playbackRate, now()); flush(); } catch { /* never break unmount */ }
    };
  }, [element, videoId, videoVersion, reporter]);
}

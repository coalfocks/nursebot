import { useEffect, useRef } from 'react';
import { MAX_PLAYBACK_RATE, PlaybackSegmentTracker, type PlaybackReporter } from '../../lib/playbackEvidence';

type VideoKey = { id: string; version: number } | null;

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
        const before = reporter.recorded;
        void reporter.flush({ keepalive }).then(() => {
          if (!keepalive && reporter.recorded > before) optionsRef.current.onFlushed?.();
        }, () => undefined);
      } catch (error) {
        console.warn('Playback evidence flush failed', error);
      }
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
    // Keepalive flush; if the media keeps playing (background tab, bfcache) continue from here.
    const flushNow = () => { tracker.stop(time(), element.playbackRate, now()); flush(true); const t = time(); if (!element.paused && t !== null) tracker.play(t, now()); };
    const onHide = guard(() => { if (document.visibilityState === 'hidden') flushNow(); });
    const onPageHide = guard(flushNow);

    const mediaEvents: Array<[string, () => void]> = [
      ['playing', onPlaying], ['timeupdate', onTimeUpdate], ['seeking', onSeeking], ['seeked', onSeeked],
      ['ratechange', onRateChange], ['pause', onStop], ['ended', onStop],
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

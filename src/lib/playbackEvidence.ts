/**
 * Real playback evidence for the Learning Library practice gate
 * (docs/learning-library-playback-gate-db.md).
 *
 * Only genuine, continuous playback is reported: a segment is accumulated from
 * `timeupdate` while the video plays at normal flow and is DISCARDED entirely if
 * it contains a seek, a jump (> ~1.5 s of media time between ticks, or faster
 * than the wall clock allows) or a playback rate above 2x. Acknowledging a video
 * ("I understand — mark complete") is never playback evidence.
 *
 * Reporting must never break playback: a missing RPC (preview DB before the
 * migration) disables reporting for the page with one console warning.
 */

/** `final`: the segment ends where playback reached the end of the video; kept even if very short. */
export type PlaybackSegment = { start: number; end: number; final?: boolean };
export type PlaybackReport = PlaybackSegment & { videoId: string; videoVersion: number };

export const MAX_JUMP_SECONDS = 1.5;
export const MAX_PLAYBACK_RATE = 2;
export const MAX_REPORT_SECONDS = 30;
export const FLUSH_EVERY_SECONDS = 10;
const MIN_SEGMENT_SECONDS = 0.25;
/** A final (reached-the-end) segment only needs to be a real, positive interval. */
const MIN_FINAL_SECONDS = 0.001;
const longEnough = (segment: PlaybackSegment) => segment.end - segment.start >= (segment.final ? MIN_FINAL_SECONDS : MIN_SEGMENT_SECONDS);
/** Slack for coarse timeupdate cadence when comparing media time to wall clock. */
const WALL_SLACK_SECONDS = 0.75;

const round = (value: number) => Math.round(value * 1000) / 1000;

/** Pure segment accumulator (no DOM). Wall-clock values are in milliseconds. */
export class PlaybackSegmentTracker {
  private open: { start: number; last: number; lastWall: number } | null = null;
  private done: PlaybackSegment[] = [];
  private unflushed = 0;

  /** Playback (re)started at media time `t`. */
  play(t: number, wall: number) {
    this.open = Number.isFinite(t) && t >= 0 ? { start: t, last: t, lastWall: wall } : null;
  }

  /** A timeupdate while playing. Returns true when a flush is due (~every 10 s of play). */
  tick(t: number, rate: number, wall: number): boolean {
    if (!Number.isFinite(t) || t < 0) { this.open = null; return false; }
    if (!(rate > 0) || rate > MAX_PLAYBACK_RATE) { this.open = null; return false; }
    if (!this.open) { this.open = { start: t, last: t, lastWall: wall }; return false; }
    const delta = t - this.open.last;
    const wallDelta = Math.max(0, (wall - this.open.lastWall) / 1000);
    if (delta < -0.05 || delta > MAX_JUMP_SECONDS || delta > wallDelta * MAX_PLAYBACK_RATE + WALL_SLACK_SECONDS) {
      // The open segment includes a jump: discard it and restart from here.
      this.open = { start: t, last: t, lastWall: wall };
      return false;
    }
    if (delta > 0) { this.open.last = t; this.unflushed += delta; }
    this.open.lastWall = wall;
    return this.unflushed >= FLUSH_EVERY_SECONDS;
  }

  /** Seeking / rate abuse: the open segment is discarded, not reported. */
  interrupt() {
    this.open = null;
  }

  /** Pause: credit up to `t` (if it is a normal continuation) and close the segment. */
  stop(t: number | null, rate: number, wall: number) {
    if (this.open && t !== null) this.tick(t, rate, wall);
    this.close(false);
  }

  /**
   * Ended: credit up to `t` (= currentTime at the end) and close the segment,
   * keeping even a very short tail so the server sees playback reach the end.
   * A jump into the end is still discarded (tick restarts the segment there).
   */
  end(t: number | null, rate: number, wall: number) {
    if (this.open && t !== null) this.tick(t, rate, wall);
    this.close(false, true);
  }

  private close(reopen: boolean, final = false) {
    const open = this.open;
    if (open) {
      const segment: PlaybackSegment = final ? { start: open.start, end: open.last, final } : { start: open.start, end: open.last };
      if (longEnough(segment)) this.done.push(segment);
    }
    this.open = reopen && open ? { start: open.last, last: open.last, lastWall: open.lastWall } : null;
  }

  /**
   * Takes everything playable so far, splitting into ≤30 s intervals. A still
   * playing segment is cut at its last good position and continues from there.
   */
  take(): PlaybackSegment[] {
    this.close(true);
    const out: PlaybackSegment[] = [];
    for (const segment of this.done) {
      for (let start = segment.start; start < segment.end; start += MAX_REPORT_SECONDS) {
        const end = Math.min(segment.end, start + MAX_REPORT_SECONDS);
        const piece: PlaybackSegment = segment.final && end === segment.end ? { start: round(start), end: round(end), final: true } : { start: round(start), end: round(end) };
        if (longEnough(piece)) out.push(piece);
      }
    }
    this.done = [];
    this.unflushed = 0;
    return out;
  }
}

export type SendResult =
  | { kind: 'ok'; acceptedEnd: number | null; accepted: boolean; covered: boolean }
  | { kind: 'missing' }
  | { kind: 'rejected' }
  | { kind: 'retry' };

export type PlaybackSender = (report: PlaybackReport, options: { keepalive: boolean }) => Promise<SendResult>;

type RpcError = { message?: string; code?: string } | null;

export const isMissingRpc = (error: RpcError) =>
  Boolean(error && (error.code === 'PGRST202' || error.code === '42883' || /could not find the function|does not exist/i.test(error.message ?? '')));

/** Errors that will never succeed on retry (bad args, video not current, duration unknown). */
const isPermanent = (error: RpcError) =>
  /PLAYBACK_(REQUEST_INVALID|VIDEO_NOT_AVAILABLE|DURATION_UNKNOWN)/.test(error?.message ?? '');

export function interpretRecordResult(data: unknown, error: RpcError): SendResult {
  if (error) {
    if (isMissingRpc(error)) return { kind: 'missing' };
    if (isPermanent(error)) return { kind: 'rejected' };
    return { kind: 'retry' };
  }
  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const acceptedEnd = typeof row.acceptedEnd === 'number' && Number.isFinite(row.acceptedEnd) ? row.acceptedEnd : null;
  return { kind: 'ok', accepted: row.accepted !== false, acceptedEnd, covered: row.covered === true };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;

const rpcArgs = (report: PlaybackReport) => ({
  p_video_id: report.videoId, p_video_version: report.videoVersion, p_start: report.start, p_end: report.end,
});

/**
 * Default sender: supabase.rpc normally; for pagehide/visibility flushes a
 * best-effort `fetch(..., { keepalive: true })` to the same PostgREST RPC when
 * the project URL, anon key and a session token are known.
 */
export function supabasePlaybackSender(client: Client, keepaliveAuth: () => { url: string; apiKey: string; token: string } | null): PlaybackSender {
  return async (report, { keepalive }) => {
    const auth = keepalive ? keepaliveAuth() : null;
    if (auth && typeof fetch === 'function') {
      try {
        const response = await fetch(`${auth.url.replace(/\/$/, '')}/rest/v1/rpc/record_walkthrough_playback`, {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', apikey: auth.apiKey, Authorization: `Bearer ${auth.token}` },
          body: JSON.stringify(rpcArgs(report)),
        });
        if (response.ok) return interpretRecordResult(await response.json().catch(() => null), null);
        const body = await response.json().catch(() => ({})) as { message?: string; code?: string };
        return interpretRecordResult(null, { message: body.message ?? `HTTP ${response.status}`, code: body.code });
      } catch {
        return { kind: 'retry' };
      }
    }
    try {
      const result = await client.rpc('record_walkthrough_playback', rpcArgs(report));
      return interpretRecordResult(result?.data, result?.error ?? null);
    } catch {
      return { kind: 'retry' };
    }
  };
}

const MAX_QUEUE = 40;

/**
 * Light queue around a sender: one request at a time, failed reports retried
 * on the next flush, truncated reports continued from `acceptedEnd`, and a
 * missing RPC disables reporting (logged once).
 */
export class PlaybackReporter {
  private queue: PlaybackReport[] = [];
  private inFlight: Promise<void> | null = null;
  private disabled = false;
  private warned = false;
  /** Number of reports the server credited (monotonic). */
  recorded = 0;

  constructor(private send: PlaybackSender, private onRecorded?: (report: PlaybackReport) => void, private warn: (message: string) => void = (message) => console.warn(message)) {}

  get isDisabled() { return this.disabled; }
  get pending() { return this.queue.length; }

  enqueue(reports: PlaybackReport[]) {
    if (this.disabled) return;
    this.queue.push(...reports.filter(longEnough));
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
  }

  /** Sends what is queued. With keepalive (pagehide) everything is fired at once, best effort. */
  flush(options: { keepalive?: boolean } = {}): Promise<void> {
    if (this.disabled || this.queue.length === 0) return this.inFlight ?? Promise.resolve();
    if (options.keepalive) {
      const batch = this.queue.splice(0);
      for (const report of batch) void this.send(report, { keepalive: true }).then((result) => this.handle(report, result, []), () => undefined);
      return Promise.resolve();
    }
    if (this.inFlight) return this.inFlight.then(() => this.flush());
    this.inFlight = this.drain().finally(() => { this.inFlight = null; });
    return this.inFlight;
  }

  private async drain() {
    const retry: PlaybackReport[] = [];
    while (this.queue.length && !this.disabled) {
      const report = this.queue.shift() as PlaybackReport;
      let result: SendResult;
      try { result = await this.send(report, { keepalive: false }); } catch { result = { kind: 'retry' }; }
      this.handle(report, result, retry);
    }
    if (!this.disabled) this.queue.unshift(...retry);
  }

  private handle(report: PlaybackReport, result: SendResult, retry: PlaybackReport[]) {
    if (result.kind === 'missing') {
      this.disabled = true;
      this.queue = [];
      if (!this.warned) { this.warned = true; this.warn('Learning Library playback reporting is not available on this server; playback is not being recorded.'); }
      return;
    }
    if (result.kind === 'rejected') return;
    if (result.kind === 'retry' || (result.kind === 'ok' && !result.accepted)) { retry.push(report); return; }
    if (result.acceptedEnd !== null && result.acceptedEnd < report.end - (report.final ? MIN_FINAL_SECONDS : MIN_SEGMENT_SECONDS)) {
      retry.push({ ...report, start: Math.max(report.start, result.acceptedEnd) });
    }
    this.recorded += 1;
    this.onRecorded?.(report);
  }
}

export type VideoPlaybackProgress = {
  videoId: string; videoVersion: number; title: string | null; required: boolean; covered: boolean;
  /** Server: playback reached the end (null = older server that does not report it). */
  reachedEnd: boolean | null;
  /** Counts toward the gate: covered and, when the server reports it, reached the end. */
  watchedToEnd: boolean;
};
export type PlaybackProgress = { covered: number; total: number; complete: boolean; videos: VideoPlaybackProgress[] };

/** Defensive parse of get_walkthrough_playback_progress(). */
export function parsePlaybackProgress(data: unknown): PlaybackProgress {
  const row = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const videos: VideoPlaybackProgress[] = [];
  for (const raw of Array.isArray(row.videos) ? row.videos : []) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Record<string, unknown>;
    if (typeof entry.videoId !== 'string') continue;
    const covered = entry.covered === true;
    const reachedEnd = typeof entry.reachedEnd === 'boolean' ? entry.reachedEnd : null;
    videos.push({
      videoId: entry.videoId, videoVersion: Number(entry.videoVersion) || 0,
      title: typeof entry.title === 'string' ? entry.title : null, required: entry.required !== false, covered,
      reachedEnd, watchedToEnd: covered && reachedEnd !== false,
    });
  }
  const total = Number.isInteger(row.total) ? (row.total as number) : videos.length;
  const covered = Number.isInteger(row.covered) ? (row.covered as number) : videos.filter((video) => video.watchedToEnd).length;
  return { covered, total, complete: row.complete === true && total > 0 && covered >= total, videos };
}

/** null = the RPC is not deployed (preview DB before the migration). Throws on other errors. */
export async function loadPlaybackProgress(client: Client): Promise<PlaybackProgress | null> {
  const result = await client.rpc('get_walkthrough_playback_progress', {});
  if (result?.error) {
    if (isMissingRpc(result.error)) return null;
    throw new Error(result.error.message || 'Video progress could not be checked.');
  }
  return parsePlaybackProgress(result?.data);
}

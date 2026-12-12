// EMR Monitoring (fetal heart rate / TOCO / maternal pulse). All values here are synthetic
// authoring inputs; the learner view never receives AuthorConfig, only a LearnerWindow.

export type MonitoringChannel = 'fhr' | 'toco' | 'maternal';
export type GapChannel = MonitoringChannel | 'all';

export type Variability = 'absent' | 'minimal' | 'moderate' | 'marked';
/** Peak-to-trough amplitude of FHR variability in bpm (absent 0, minimal <=5, moderate 6-25, marked >25). */
export const VARIABILITY_AMPLITUDE_BPM: Record<Variability, number> = { absent: 0, minimal: 3, moderate: 14, marked: 32 };

export type MonitoringEventKind = 'acceleration' | 'early_decel' | 'late_decel' | 'variable_decel' | 'prolonged_decel';

export interface MonitoringEvent {
  id: string;
  kind: MonitoringEventKind;
  /** Seconds from stage start. Ignored when contractionIndex is set (see resolveEventStart). */
  startSec: number;
  /** Total event length in seconds. */
  durationSec: number;
  /** Decel depth below baseline, or acceleration height above baseline, in bpm. */
  amplitudeBpm: number;
  /** 0-based contraction this event is tied to. Early/late decels follow that contraction; others start at its onset. */
  contractionIndex?: number | null;
}

export interface ContractionPattern {
  firstStartSec: number;
  intervalSec: number;
  durationSec: number;
  /** External TOCO reads relative activity, not pressure: units are 0-100 on the strip, not mmHg.
   *  mmHg is reserved for a true internal-pressure (IUPC) channel, which this module does not have. */
  /** Peak height above the resting level, in relative TOCO units. */
  peakActivity: number;
  /** Resting level, in relative TOCO units. */
  restingActivity: number;
  /** Stop after this many contractions; null = keep going for the whole stage. */
  count: number | null;
}

export interface SignalGap {
  id: string;
  channel: GapChannel;
  startSec: number;
  durationSec: number;
}

export interface AuthorConfig {
  version: 1;
  enabled: boolean;
  /** Postpartum rooms turn this off: FHR and TOCO are not shown or generated. Maternal pulse stays. */
  fetalChannelsEnabled: boolean;
  /** Fixes the noise pattern so every learner sees the same tracing. */
  seed: number;
  stageDurationSec: number;
  fhr: { baselineBpm: number; variability: Variability };
  maternal: { baselineBpm: number; variabilityBpm: number };
  contractions: ContractionPattern | null;
  events: MonitoringEvent[];
  gaps: SignalGap[];
}

/** Everything a learner is allowed to know about a stage. No events, baselines or schedule. */
export interface LearnerMeta {
  enabled: boolean;
  fetalChannelsEnabled: boolean;
}

export interface LearnerWindow {
  /** Window actually returned, clamped to [0, nowSec]. */
  fromSec: number;
  toSec: number;
  stepSec: number;
  /** Set only once the attempt clock has passed the end of the stage: the last sample time. Nothing is recorded after it. */
  traceEndedAtSec?: number;
  /** One value per step starting at fromSec; null = signal loss. fhr/toco are empty when fetal channels are off. toco is relative activity (0-100), not mmHg. */
  fhr: (number | null)[];
  toco: (number | null)[];
  maternal: (number | null)[];
}

/** The only door the learner component uses. Production implements this with a server call that clamps to the attempt clock. */
export interface LearnerMonitoringSource {
  getMeta(): Promise<LearnerMeta>;
  getWindow(request: { fromSec: number; toSec: number }): Promise<LearnerWindow>;
}

export interface AttemptClock {
  attemptId: string;
  /** Seconds elapsed in this stage attempt, from wall-clock time (never from counting ticks). */
  elapsedSec(): number;
}

export interface LearnerMark {
  id: string;
  atSec: number;
  label: string;
}

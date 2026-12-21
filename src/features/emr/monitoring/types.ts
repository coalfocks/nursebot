// EMR Monitoring (fetal heart rate / TOCO / maternal pulse). All values here are synthetic
// authoring inputs; the learner view never receives AuthorConfig, only a LearnerWindow.

export type MonitoringChannel = 'fhr' | 'toco' | 'maternal' | 'spo2';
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

/* ---------- pulse oximetry and oxygen support ---------- */
export type SupportDevice = 'nasal_cannula' | 'simple_mask' | 'non_rebreather' | 'venturi_mask' | 'high_flow' | 'other';

/**
 * What the patient is actually receiving at a point in time. Flow and FiO2 are only ever what was documented:
 * null means "not documented", and nothing is inferred from the device or from the other number.
 */
export type SupportState =
  | { kind: 'room_air' }
  | { kind: 'unknown' }
  | { kind: 'device'; device: SupportDevice; flowLpm: number | null; fio2Pct: number | null };

/** A trend anchor: the saturation the monitor reads at this time. Values between anchors are interpolated. */
export interface Spo2Point { id: string; atSec: number; spo2: number }

/** APPLIED: support actually in place from this time. The only thing that changes support in the learner view. */
export interface SupportChange { id: string; atSec: number; support: SupportState }

/** ORDERED: a request placed at this time. It never changes support or SpO2 and implies no response. */
export interface OxygenOrder { id: string; atSec: number; support: SupportState }

export interface OximetryConfig {
  /**
   * Off keeps every authored value (samples, support changes, orders) saved but hidden and inactive: learners get no SpO₂,
   * support or oxygen timeline. Turning it back on restores them. Absent means on, for configs saved before this existed.
   */
  enabled?: boolean;
  startSpo2: number;
  startSupport: SupportState;
  points: Spo2Point[];
  supportChanges: SupportChange[];
  orders: OxygenOrder[];
}

import type { FetalStartTiming } from './fetalConnection';

export interface AuthorConfig {
  telemetry?: import('./telemetry').Telemetry;
  version: 1;
  enabled: boolean;
  /** Postpartum rooms turn this off: FHR and TOCO are not shown or generated. Maternal pulse stays. */
  fetalChannelsEnabled: boolean;
  /** When the fetal strip begins for a learner. Absent = connected from the start. Only used while fetalChannelsEnabled is on; kept when it is switched off. */
  fetalStart?: FetalStartTiming;
  /** Fixes the noise pattern so every learner sees the same tracing. */
  seed: number;
  stageDurationSec: number;
  fhr: { baselineBpm: number; variability: Variability };
  maternal: { baselineBpm: number; variabilityBpm: number };
  contractions: ContractionPattern | null;
  /** Pulse oximetry and oxygen support. Independent of the fetal channels, so postpartum rooms can use it. Absent/null = not used. */
  oximetry?: OximetryConfig | null;
  events: MonitoringEvent[];
  gaps: SignalGap[];
}

/** Everything a learner is allowed to know about a stage. No events, baselines or schedule. */
export interface LearnerMeta {
  telemetryEnabled?: boolean;
  enabled: boolean;
  fetalChannelsEnabled: boolean;
  oximetryEnabled: boolean;
}

/** Support in place over [startSec, endSec], as documented as applied. Clipped to the returned window. */
export interface SupportSegment { startSec: number; endSec: number; support: SupportState }

/** One row of the vitals timeline. 'ordered' and 'applied' are different facts and are never merged. */
export interface OxygenTimelineEntry {
  id: string;
  atSec: number;
  kind: 'ordered' | 'applied';
  support: SupportState;
  /** True for the state the attempt started in (an applied row at 0:00). */
  isStart?: boolean;
}

/** Samples only (what the chart draws). Authors get this for the whole stage; learners get it clamped by the clock. */
export interface StageSamples {
  ecg?: import('./telemetry').Strip;
  /**
   * Second the fetal strip began, or null when there is none (off, or not connected yet): then fhr and toco are empty.
   * Values before this second are null ("not connected"), never backfilled.
   */
  fetalConnectedAtSec: number | null;
  /** Window actually returned, clamped to [0, nowSec]. */
  fromSec: number;
  toSec: number;
  stepSec: number;
  /** Set only once the attempt clock has passed the end of the stage: the last sample time. Nothing is recorded after it. */
  traceEndedAtSec?: number;
  /** Why the trace ended, when it was not the end of the stage: the learner's case was completed, so the monitor stopped there. */
  endReason?: 'completed';
  /** One value per step starting at fromSec; null = signal loss. fhr/toco are empty when fetal channels are off. toco is relative activity (0-100), not mmHg. */
  fhr: (number | null)[];
  toco: (number | null)[];
  maternal: (number | null)[];
  /** Oxygen saturation %, one per step; null = signal loss. Empty when oximetry is not used. */
  spo2: (number | null)[];
  /** Applied support across the window. Empty when oximetry is not used. */
  supportSegments: SupportSegment[];
}

export interface LearnerWindow extends StageSamples {
  /** Orders and applied support changes that have already happened (up to the attempt clock). */
  oxygenTimeline: OxygenTimelineEntry[];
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

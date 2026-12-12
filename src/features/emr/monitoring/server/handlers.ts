/**
 * Server-side monitoring logic, kept free of any framework so the same module can run in a Node gateway (the isolated
 * preview) or an edge function. The caller authenticates the user and asks the database for the attempt context
 * (database functions re-check role, school and assignment); everything here only turns that context into answers.
 *
 * What a learner can ever receive from here: meta flags, and samples up to the SERVER clock. The config, schedule,
 * events, baselines and orders never leave this module.
 */
import { buildLearnerWindow } from '../engine';
import { applyFetalEvent, emptyFetalState, fetalStartMode, type FetalConnectionState, type FetalEvent } from '../fetalConnection';
import { validateConfig } from '../config';
import { activeOximetry } from '../oximetry';
import type { AuthorConfig, LearnerMeta, LearnerWindow } from '../types';

/** What the database returns for an attempt that is open (see emr_monitoring_open_attempt). */
export interface AttemptContext {
  enabled: boolean;
  config?: AuthorConfig;
  fetalState?: FetalConnectionState;
  /** Seconds since the attempt started, by the database clock. Frozen at completion once the case is completed. */
  elapsedSec?: number;
  /** The assignment was completed: the clock has stopped and the trace ends at elapsedSec. */
  ended?: boolean;
}

export interface MetaResponse extends LearnerMeta { elapsedSec: number; ended: boolean }
export interface WindowResponse extends LearnerWindow { elapsedSec: number; ended: boolean }

export const DISABLED_META: MetaResponse = { enabled: false, fetalChannelsEnabled: false, oximetryEnabled: false, elapsedSec: 0, ended: false };

export function metaResponse(ctx: AttemptContext): MetaResponse {
  if (!ctx.enabled || !ctx.config) return DISABLED_META;
  const c = ctx.config;
  return {
    enabled: c.enabled,
    fetalChannelsEnabled: c.enabled && fetalStartMode(c) === 'connected',
    oximetryEnabled: c.enabled && !!activeOximetry(c),
    elapsedSec: ctx.elapsedSec ?? 0,
    ended: ctx.ended === true,
  };
}

export type WindowRequestResult = { ok: true; fromSec: number; toSec: number } | { ok: false; error: string };

/** Accepts only two finite numbers. Anything the client sends beyond them (including a "now") is ignored. */
export function parseWindowRequest(body: unknown): WindowRequestResult {
  const b = body as { fromSec?: unknown; toSec?: unknown } | null;
  const from = Number(b?.fromSec); const to = Number(b?.toSec);
  if (!b || typeof b !== 'object' || !Number.isFinite(from) || !Number.isFinite(to)) return { ok: false, error: 'fromSec and toSec must be numbers' };
  return { ok: true, fromSec: from, toSec: to };
}

/** Samples up to the server clock, never beyond, whatever range was asked for. */
export function windowResponse(ctx: AttemptContext, request: { fromSec: number; toSec: number }): WindowResponse {
  const elapsedSec = ctx.elapsedSec ?? 0;
  if (!ctx.enabled || !ctx.config) {
    return { fromSec: 0, toSec: 0, stepSec: 1, fhr: [], toco: [], maternal: [], spo2: [], supportSegments: [], oxygenTimeline: [], fetalConnectedAtSec: null, elapsedSec, ended: false };
  }
  const w = buildLearnerWindow(ctx.config, elapsedSec, request, ctx.fetalState ?? emptyFetalState());
  if (!ctx.ended) return { ...w, elapsedSec, ended: false };
  // The case was completed: the clock stopped at elapsedSec. History up to that second is still served; nothing after it exists.
  const endedSec = Math.floor(elapsedSec);
  const stageEnd = w.traceEndedAtSec;
  return { ...w, traceEndedAtSec: stageEnd != null ? Math.min(stageEnd, endedSec) : endedSec, endReason: stageEnd != null && stageEnd <= endedSec ? undefined : 'completed', elapsedSec, ended: true };
}

/** Full validation before a Super Admin save is accepted. The browser also validates, but the server does not trust it. */
export function validateConfigForSave(config: unknown): string[] {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return ['The config must be an object.'];
  const c = config as AuthorConfig;
  try { return validateConfig(c); } catch { return ['The config is not in a form the monitor understands.']; }
}

export interface HarnessResult { ok: boolean; applied: boolean; message: string; from?: FetalConnectionState; to?: FetalConnectionState }

/** Applies one synthetic fetal event on top of the saved state. The caller saves with compare-and-set so repeats are safe. */
export function harnessFetalEvent(state: { config: AuthorConfig; fetalState: FetalConnectionState; elapsedSec: number; ended?: boolean }, event: FetalEvent): HarnessResult {
  if (state.ended) return { ok: true, applied: false, message: 'The case is completed, so this attempt takes no more events.' };
  if (!['prerequisite', 'order', 'connect'].includes(event)) return { ok: false, applied: false, message: 'Unknown event.' };
  const result = applyFetalEvent(fetalStartMode(state.config), state.fetalState, event, state.elapsedSec);
  return { ok: true, applied: result.applied, message: result.message, from: state.fetalState, to: result.state };
}

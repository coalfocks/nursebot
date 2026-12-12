import type { AuthorConfig } from '../features/emr/monitoring/types';

export const STAGE_KEY = 'emr-monitoring-preview:stage';

/** The selected stage survives a reload. Each stage keeps its own attempt clock (keyed by its attempt id). */
export const readStoredStage = (storage: { getItem(k: string): string | null }, stages: { id: string }[]): string => {
  const saved = storage.getItem(STAGE_KEY);
  return stages.some((s) => s.id === saved) ? (saved as string) : stages[0].id;
};

/** Configs saved by the first preview build used mmHg field names for TOCO; carry them over as relative activity. */
export const migrateLegacy = (c: AuthorConfig): AuthorConfig => {
  const p = c.contractions as (AuthorConfig['contractions'] & { peakMmHg?: number; restingToneMmHg?: number }) | null;
  if (!p || (p.peakMmHg == null && p.restingToneMmHg == null)) return c;
  const { peakMmHg, restingToneMmHg, ...rest } = p;
  return { ...c, contractions: { ...rest, peakActivity: rest.peakActivity ?? peakMmHg ?? 60, restingActivity: rest.restingActivity ?? restingToneMmHg ?? 10 } };
};

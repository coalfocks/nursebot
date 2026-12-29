const contextObject = (raw: unknown): Record<string, unknown> => {
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
};

/** Freeze only grading settings, not prompts, chart content or case wording. */
export function assignmentGradingRoom(room: Record<string, unknown>, baseline: unknown): Record<string, unknown> {
  if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) return room;
  const snapshot = baseline as Record<string, unknown>;
  const liveContext = contextObject(room.emr_context);
  const liveEvaluation = contextObject(liveContext.evaluation);
  const frozenEvaluation = contextObject(contextObject(snapshot.emr_context).evaluation);
  const otherEvaluation = { ...liveEvaluation };
  delete otherEvaluation.leniencyMultiplier;
  delete otherEvaluation.noteElements;
  return {
    ...room,
    difficulty_level: snapshot.difficulty_level ?? null,
    emr_context: JSON.stringify({ ...liveContext, evaluation: {
      ...otherEvaluation,
      ...(Object.prototype.hasOwnProperty.call(frozenEvaluation, 'leniencyMultiplier') ? { leniencyMultiplier: frozenEvaluation.leniencyMultiplier } : {}),
      ...(Object.prototype.hasOwnProperty.call(frozenEvaluation, 'noteElements') ? { noteElements: frozenEvaluation.noteElements } : {}),
    } }),
  };
}

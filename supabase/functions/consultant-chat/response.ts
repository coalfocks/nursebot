export type ConsultantReply = { message: string; disposition: 'routine_review' | 'assumes_care' };
export type CompletionResult = { choices: { finish_reason?: string | null; message: { content?: string | null } }[] };

export class ConsultantResponseUnavailable extends Error {
  constructor() {
    super('The consultant could not generate a complete reply. Please try sending again.');
    this.name = 'ConsultantResponseUnavailable';
  }
}

/** Never persist a truncated, missing, or invalid clinical response. */
export function parseConsultantReply(completion: CompletionResult): ConsultantReply | null {
  const choice = completion.choices[0];
  if (!choice || choice.finish_reason !== 'stop' || !choice.message.content) return null;
  try {
    const reply = JSON.parse(choice.message.content);
    if (!reply || typeof reply !== 'object' || Array.isArray(reply) ||
      typeof reply.message !== 'string' || !reply.message.trim() ||
      !['routine_review', 'assumes_care'].includes(reply.disposition) ||
      Object.keys(reply).some((key) => !['message', 'disposition'].includes(key))) return null;
    return { message: reply.message.trim(), disposition: reply.disposition };
  } catch { return null; }
}

/** One bounded regeneration; never retry transport/auth/rate-limit failures here. */
export async function generateConsultantReply(
  complete: (maxCompletionTokens: number) => Promise<CompletionResult>,
): Promise<ConsultantReply> {
  for (const budget of [2048, 4096]) {
    const reply = parseConsultantReply(await complete(budget));
    if (reply) return reply;
  }
  throw new ConsultantResponseUnavailable();
}

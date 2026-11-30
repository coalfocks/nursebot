/** Retry the response step without persisting an already-saved student turn twice. */
export async function runRecoverableNurseTurn<T>(options: {
  alreadySaved: boolean;
  isCurrent?: () => boolean;
  save: () => Promise<void>;
  reply: () => Promise<T>;
  onSaved: () => void;
}): Promise<T | undefined> {
  if (options.isCurrent && !options.isCurrent()) return;
  if (!options.alreadySaved) {
    await options.save();
    if (options.isCurrent && !options.isCurrent()) return;
    options.onSaved();
  }
  return options.reply();
}

export function findPersistedNurseReply<T extends { id: string; role: string }>(
  timeline: T[], studentMessageId: string | undefined,
): T | null {
  const turnIndex = timeline.findIndex(message => message.id === studentMessageId);
  const nextMessage = turnIndex >= 0 ? timeline[turnIndex + 1] : null;
  return nextMessage?.role === 'assistant' ? nextMessage : null;
}

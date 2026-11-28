export type ThreadRow = { role: string; content: string };
export type ThreadMessage = { role: 'user' | 'assistant'; content: string };

/** Input is newest-first, already scoped by assignment, service and audience. */
export function consultantHistory(rows: ThreadRow[]): ThreadMessage[] {
  const messages: ThreadMessage[] = [];
  let remaining = 24000;
  for (const row of rows) {
    if (!['student', 'consultant'].includes(row.role) || typeof row.content !== 'string') continue;
    // Keep complete messages; never turn a clipped clinical statement into evidence.
    if (row.content.length > remaining) break;
    remaining -= row.content.length;
    messages.push({ role: row.role === 'student' ? 'user' : 'assistant', content: row.content });
  }
  return messages.reverse();
}

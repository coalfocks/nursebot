const problem = 'The complete roster could not be verified. Reload to see the current totals.';
type ResponsePage = { data: unknown; error: unknown; count: number | null };

// The server can cap replies below the requested range. Never infer completeness from page length.
export async function completeRoster<T extends { id: string; school_id: string | null }>(
  read: (from: number, through: number) => PromiseLike<ResponsePage>,
  schoolId: string | null,
  allowed: (item:T) => boolean,
  signal: AbortSignal,
) {
  const rows: T[] = [];
  const identifiers = new Set<string>();
  let expected: number | undefined;
  do {
    if (signal.aborted) throw new Error('Roster read cancelled.');
    const {data,error,count} = await read(rows.length, rows.length + 499);
    if (error) throw error;
    if (signal.aborted || !Array.isArray(data) || count === null || !Number.isSafeInteger(count)
      || count < 0 || (expected !== undefined && count !== expected)) throw new Error(problem);
    expected = count;
    if ((!data.length && rows.length < count) || rows.length + data.length > count) throw new Error(problem);
    for (const row of data as T[]) {
      if (typeof row?.id !== 'string' || !row.id || identifiers.has(row.id)
        || (schoolId !== null && row.school_id !== schoolId) || !allowed(row)) throw new Error(problem);
      identifiers.add(row.id);
      rows.push(row);
    }
  } while (rows.length < expected);
  return rows;
}

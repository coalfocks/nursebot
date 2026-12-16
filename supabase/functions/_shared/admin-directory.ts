type Entry = { id: string };
type Page<T> = { data: T[] | null; error: unknown; count: number | null };

const incomplete = 'The directory changed or could not be fully loaded. Refresh to try again.';

// The API can return fewer rows than requested, even on the first page.
// Stable ordering, exact counts and unique IDs keep partial data out of the directory.
export async function directoryRows<T extends Entry>(
  read: (first: number, last: number) => PromiseLike<Page<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  const ids = new Set<string>();
  let total: number | undefined;
  do {
    const { data, error, count } = await read(rows.length, rows.length + 499);
    if (error) throw error;
    if (!data || count === null || !Number.isSafeInteger(count) || count < 0 ||
      (total !== undefined && count !== total) || rows.length + data.length > count ||
      (!data.length && rows.length !== count)) throw new Error(incomplete);
    for (const row of data) {
      if (!row?.id || ids.has(row.id)) throw new Error(incomplete);
      ids.add(row.id);
      rows.push(row);
    }
    total = count;
  } while (rows.length < total);
  return rows;
}

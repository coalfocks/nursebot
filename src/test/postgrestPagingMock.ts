// TEST-ONLY PostgREST-like paging mock for student_room_assignments. Models the behaviors that matter for paging:
// a server max-rows cap, exact counts, and Postgres' freedom to return rows that tie on the sort key in any order
// (re-shuffled per request, as a parallel/changed plan may do). Inserts can be injected between requests.
import type { AnalyticsFetchClient, AnalyticsQuery, AnalyticsQueryResult } from '../lib/analyticsFetch';

export type MockRow = { id: string; created_at: string | null; school_id: string | null; is_sandbox: boolean } & Record<string, unknown>;
type Order = { column: string; ascending: boolean; nullsFirst: boolean };
type Predicate = (row: MockRow) => boolean;

export type PagingMockOptions = {
  rows: MockRow[];
  /** Server max-rows (PostgREST db-max-rows). */
  maxRows?: number;
  /** Seed for tie shuffling; `false` returns ties in insertion order every time (a perfectly stable server). */
  tieSeed?: number | false;
  /** Called before each request is answered with the 0-based request number; may mutate `rows` (insert/delete). */
  beforeRequest?: (request: number, rows: MockRow[]) => void;
  pageError?: (request: number, limit: number | null) => unknown;
  /** Rows visible to the caller (RLS). */
  visible?: Predicate;
  /** Columns that do not exist (pre-migration). */
  missingColumns?: string[];
};

const mulberry32 = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const unquote = (value: string) => value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/g, '$1') : value;
const cmpValue = (a: unknown, b: unknown) => (a as string) < (b as string) ? -1 : (a as string) > (b as string) ? 1 : 0;
const ts = (value: unknown) => (value == null ? null : new Date(String(value)).getTime());

/** Parses the subset of PostgREST `or=(...)` syntax the analytics keyset filter emits. */
export const parseOr = (filter: string): Predicate => {
  const parts: string[] = [];
  let depth = 0; let inQuote = false; let current = '';
  for (const ch of filter) {
    if (ch === '"') inQuote = !inQuote;
    if (!inQuote && ch === '(') depth += 1;
    if (!inQuote && ch === ')') depth -= 1;
    if (!inQuote && depth === 0 && ch === ',') { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  const atoms = parts.map((part): Predicate => {
    if (part.startsWith('and(')) {
      const inner = parseOr(part.slice(4, -1));
      const innerAtoms = (inner as Predicate & { atoms?: Predicate[] }).atoms ?? [inner];
      return (row) => innerAtoms.every((atom) => atom(row));
    }
    const match = /^([a-z_]+)\.(not\.)?(lt|gt|eq|is)\.(.*)$/.exec(part);
    if (!match) throw new Error(`mock: unsupported filter ${part}`);
    const [, column, negate, op, raw] = match;
    const value = unquote(raw);
    const test: Predicate = (row) => {
      const cell = row[column];
      if (op === 'is') return value === 'null' ? cell == null : false;
      if (cell == null) return false;
      const [a, b] = column === 'created_at' ? [ts(cell)!, ts(value)!] : [cell, value];
      const c = typeof a === 'number' ? Math.sign(a - (b as number)) : cmpValue(a, b);
      return op === 'lt' ? c < 0 : op === 'gt' ? c > 0 : c === 0;
    };
    return negate ? (row) => !test(row) : test;
  });
  const predicate: Predicate & { atoms?: Predicate[] } = (row) => atoms.some((atom) => atom(row));
  predicate.atoms = atoms;
  return predicate;
};

export function createPagingMock(options: PagingMockOptions) {
  const rows = options.rows;
  const log: Array<{ select: string; count: boolean; or: string | null; orders: string[]; range: [number, number] | null; limit: number | null; returned: number }> = [];
  let request = 0;
  const client: AnalyticsFetchClient = {
    from: () => ({
      select: (columns: string, selectOptions?: { count?: 'exact' }) => {
        const filters: Predicate[] = [];
        const orders: Order[] = [];
        let orFilter: string | null = null;
        let range: [number, number] | null = null;
        let limit: number | null = null;
        const run = (): AnalyticsQueryResult => {
          const n = request++;
          options.beforeRequest?.(n, rows);
          const error = options.pageError?.(n, limit);
          if (error) {
            log.push({ select: columns, count: Boolean(selectOptions?.count), or: orFilter, orders: orders.map((o) => o.column), range, limit, returned: 0 });
            return { data: null, error, count: null };
          }
          const missing = (options.missingColumns ?? []).find((column) => new RegExp(`\\b${column}\\b`).test(columns));
          if (missing) {
            log.push({ select: columns, count: Boolean(selectOptions?.count), or: orFilter, orders: orders.map((o) => o.column), range, limit, returned: 0 });
            return { data: null, error: { code: '42703', message: `column student_room_assignments.${missing} does not exist` }, count: null };
          }
          let matched = rows.filter((row) => (options.visible ?? (() => true))(row) && filters.every((f) => f(row)));
          if (options.tieSeed !== false) {
            const random = mulberry32((options.tieSeed ?? 1) * 7919 + n);
            matched = matched.map((row) => ({ row, key: random() })).sort((a, b) => a.key - b.key).map((item) => item.row);
          }
          matched.sort((a, b) => {
            for (const order of orders) {
              const x = a[order.column]; const y = b[order.column];
              if (x == null || y == null) {
                if (x == null && y == null) continue;
                return (x == null) === order.nullsFirst ? -1 : 1;
              }
              const c = order.column === 'created_at' ? Math.sign(ts(x)! - ts(y)!) : cmpValue(x, y);
              if (c) return order.ascending ? c : -c;
            }
            return 0;
          });
          const total = matched.length;
          const from = range ? range[0] : 0;
          const wanted = range ? range[1] - range[0] + 1 : limit ?? Infinity;
          const page = matched.slice(from, from + Math.min(wanted, options.maxRows ?? Infinity));
          log.push({ select: columns, count: Boolean(selectOptions?.count), or: orFilter, orders: orders.map((o) => `${o.column}.${o.ascending ? 'asc' : 'desc'}`), range, limit, returned: page.length });
          return { data: page.map((row) => ({ ...row })), error: null, count: selectOptions?.count ? total : null };
        };
        const query: AnalyticsQuery = {
          eq: (column, value) => { filters.push((row) => row[column] === value); return query; },
          or: (filter) => { orFilter = filter; filters.push(parseOr(filter)); return query; },
          order: (column, { ascending, nullsFirst }) => { orders.push({ column, ascending, nullsFirst: nullsFirst ?? !ascending }); return query; },
          range: (from, to) => { range = [from, to]; return query; },
          limit: (count) => { limit = count; return query; },
          then: (resolve, reject) => Promise.resolve().then(run).then(resolve, reject),
        };
        return query;
      },
    }),
  };
  return { client, log, rows };
}

const pad = (n: number) => n.toString(16).padStart(12, '0');
export const mockId = (n: number) => `00000000-0000-4000-8000-${pad(n)}`;

/**
 * Synthetic attempts: `total` rows for `schoolId`, newest first, where `tieSize` rows share one created_at placed so the
 * tie group straddles offset `tieAt` (e.g. a 1000-row page boundary).
 */
export const syntheticAttempts = ({ total, schoolId, tieSize, tieAt, idOffset = 0, sandboxEvery = 0 }: { total: number; schoolId: string; tieSize: number; tieAt: number; idOffset?: number; sandboxEvery?: number }): MockRow[] => {
  const base = Date.UTC(2026, 10, 1);
  const tieStart = Math.max(0, tieAt - Math.floor(tieSize / 2));
  return Array.from({ length: total }, (_, i) => {
    // position i in newest-first order; tied positions share one timestamp
    const minutes = i < tieStart ? total - i : i < tieStart + tieSize ? total - tieStart : total - i;
    return {
      id: mockId(idOffset + ((i * 7919) % total) + 1), // ids not correlated with time order
      created_at: new Date(base + minutes * 60_000).toISOString().replace('Z', '+00:00'),
      school_id: schoolId,
      is_sandbox: sandboxEvery > 0 && i % sandboxEvery === 0,
    };
  });
};

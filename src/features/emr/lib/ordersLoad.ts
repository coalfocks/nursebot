// Loading the saved orders of one chart. A failed read is UNAVAILABLE, never "no orders": showing "No orders yet",
// zero counts, or dropping saved rows after a failed/timed-out/null response would hide real care and invite duplicates.
export const ORDERS_LOAD_TIMEOUT_MS = 15_000;

export class OrdersLoadError extends Error {
  readonly cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'OrdersLoadError';
    this.cause = cause;
  }
}

export type OrdersLoadState = 'loading' | 'ready' | 'unavailable';

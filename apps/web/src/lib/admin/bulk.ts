/**
 * Doing one thing to many ticked rows (December 2026): what the browser and
 * the server agree on. The server half is lib/admin/bulk-rows.ts.
 *
 * The browser sends the rows a few at a time (BULK_CHUNK), so a slow
 * operation never outlives a proxy timeout and the person sees progress.
 */

/** Rows per request, from the browser. */
export const BULK_CHUNK = 10;
/** Most rows one request may name. */
export const BULK_MAX = 50;

export interface BulkFailure {
  readonly id: string;
  readonly message: string;
}

export interface BulkOutcome {
  readonly done: number;
  readonly failed: readonly BulkFailure[];
}

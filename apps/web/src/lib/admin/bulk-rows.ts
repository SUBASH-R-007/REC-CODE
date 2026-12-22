import "server-only";
import { z } from "zod";
import { BULK_MAX, type BulkFailure, type BulkOutcome } from "@/lib/admin/bulk";
import type { ActionResult } from "@/lib/errors";

/**
 * The server half of a bulk action (December 2026). It runs the SAME
 * single-row action once per row, so every rule, guard and audit row is the
 * one that already exists: fifty rows are fifty audited changes, not one
 * opaque statement. A row that is refused stays as it was and comes back
 * with its reason; the others go through.
 */

export const bulkIdsSchema = z
  .array(z.string().trim().min(1).max(64))
  .min(1, "Tick at least one row.")
  .max(BULK_MAX, `At most ${BULK_MAX} rows at a time.`)
  .transform((ids) => [...new Set(ids)]);

/** Run a single-row action for each id in turn. A refusal is recorded, never thrown. */
export async function forEachRow(
  ids: readonly string[],
  act: (id: string) => Promise<ActionResult<unknown>>,
): Promise<BulkOutcome> {
  let done = 0;
  const failed: BulkFailure[] = [];
  for (const id of ids) {
    const result = await act(id);
    if (result.ok) done += 1;
    else failed.push({ id, message: result.error });
  }
  return { done, failed };
}

/**
 * Named cohorts, the pure half (December 2026). No database access, so the
 * forms, the actions and the tests share one reading of a name and of a
 * pasted list.
 */

/** At most this many students in one "add" (a pasted list or a class). */
export const MAX_MEMBERS_PER_ADD = 2000;

/** A cohort's name as stored: trimmed, inner runs of spaces collapsed. */
export function normaliseCohortName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** The unique key: the stored name, lower-cased ("Placement Batch 1" = "placement batch 1"). */
export function cohortNameKey(name: string): string {
  return normaliseCohortName(name).toLowerCase();
}

/**
 * Roll numbers and emails, pasted one per line or separated by commas,
 * semicolons or spaces. Duplicates (case-insensitive) are dropped, keeping
 * the first spelling; anything over 254 characters cannot be either and is
 * dropped too.
 */
export function parseMemberIdentifiers(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const value = raw.trim();
    if (value === "" || value.length > 254) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/**
 * A `datetime-local` value is timezone-naive, and an author on these pages
 * means CAMPUS time (IST). Sent bare, the server would parse it in its own
 * zone -- on a UTC host "10:00" would become 15:30 IST, which for an exam
 * window is not a cosmetic bug. So it leaves the browser as an absolute
 * instant with an explicit +05:30, the convention the contest and
 * announcement forms already keep.
 *
 * Anything that is not a datetime-local value (an empty field, a browser
 * without the picker) is passed through unchanged, so the server's own
 * validation message is what the author reads rather than a RangeError.
 */
export function campusInputToIso(local: string): string {
  const value = local.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return value;
  const at = new Date(`${value.length === 16 ? `${value}:00` : value}+05:30`);
  return Number.isNaN(at.getTime()) ? value : at.toISOString();
}

/** Small formatting helpers for the course pages (December 2026). */

/** "12 min", "1 h 05 min", "45 s". */
export function clockLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
}

/** A course slug as createCourse makes them; anything else is not a course. */
export function courseSlugOk(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(slug);
}

/** A cuid-shaped id. */
export function idOk(id: string): boolean {
  return /^[a-z0-9]{1,64}$/.test(id);
}

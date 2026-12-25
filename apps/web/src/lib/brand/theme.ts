import "server-only";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { cache } from "react";
import { db } from "@/lib/db";
import { brandFromRow, FALLBACK_BRAND, PLATFORM_THEME_ID, type Brand } from "@/lib/brand/fallback";

export type { Brand } from "@/lib/brand/fallback";

let lastWarnAt = 0;

/** What this process last read. Used only while the database cannot be read. */
let lastRead: Brand | null = null;

/**
 * The active brand for the root layout and generateViewport(). Deduplicated
 * per request; derivation never runs here — the row stores finished css.
 *
 * Read on every request, and never cached across them. It used to be, until
 * a save revalidated the tag; but Next keeps that cache per process and the
 * site runs two web replicas, so only the one that handled the save heard.
 * The other kept the old colours for good, and every refresh could land on
 * either (2026-12-25). One primary-key read is what being right costs.
 *
 * When the database is unreachable the last brand read stands; with none
 * yet, or no row (e.g. `next build` without a database), REC purple.
 */
export const getBrand = cache(async (): Promise<Brand> => {
  // Every page is dynamic (the root layout reads headers()), so a build-time
  // render is only Next probing for static output; don't touch the database
  // (or wait out its connect timeout) for that.
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) return FALLBACK_BRAND;
  try {
    const row = await db.platformTheme.findUnique({
      where: { id: PLATFORM_THEME_ID },
      select: { palette: true, css: true },
    });
    return (lastRead = brandFromRow(row));
  } catch (error) {
    const now = Date.now();
    if (now - lastWarnAt > 60_000) {
      lastWarnAt = now;
      console.warn(
        `[brand] PlatformTheme unavailable; using the ${lastRead ? "last theme read" : "REC purple fallback"}:`,
        error instanceof Error ? error.message : error,
      );
    }
    return lastRead ?? FALLBACK_BRAND;
  }
});

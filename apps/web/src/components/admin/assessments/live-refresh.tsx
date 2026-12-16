"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { formatCampusClock } from "@recx/shared";

/**
 * Keeps a staff page current while candidates are sitting (trial-run fix).
 *
 * "When a student submits code it should immediately reflect to admin
 * while the test is ongoing." The page is server-rendered, so this asks
 * the server for a fresh copy every `seconds` -- only while the tab is
 * visible, and only while `active` says somebody is still sitting, so a
 * finished paper's results page is not re-queried for nobody. It can be
 * paused, because a member of staff reading a row should not have it move
 * under them.
 */
export function LiveRefresh({ active, seconds = 15 }: { readonly active: boolean; readonly seconds?: number }) {
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  const [refreshedAt, setRefreshedAt] = useState(() => new Date());

  useEffect(() => {
    if (!active || paused) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      router.refresh();
      setRefreshedAt(new Date());
    }, seconds * 1000);
    return () => window.clearInterval(timer);
  }, [active, paused, seconds, router]);

  if (!active) return null;
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-muted" aria-live="polite">
      <span>
        {paused ? "Live updates paused." : `Updating every ${seconds} seconds while candidates are sitting.`} Last
        updated {formatCampusClock(refreshedAt)}.
      </span>
      <button
        type="button"
        onClick={() => setPaused((p) => !p)}
        className="rounded-md border border-border px-2 py-0.5 font-medium text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        {paused ? "Resume" : "Pause"}
      </button>
      <button
        type="button"
        onClick={() => {
          router.refresh();
          setRefreshedAt(new Date());
        }}
        className="rounded-md border border-border px-2 py-0.5 font-medium text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        Refresh now
      </button>
    </p>
  );
}

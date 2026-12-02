"use client";

import { useEffect } from "react";

const RELOADED_FLAG = "recx-seb-worker-reset";

/**
 * Rendered on the readiness page when the request came from Safe Exam
 * Browser (its user agent says so) but carried none of SEB's key headers.
 *
 * The cause is a service worker left in SEB's profile by an earlier build:
 * SEB adds its keys only to requests the browser window makes, never to a
 * worker's own fetch, so a worker answering the page strips them. This
 * build neither registers a worker inside SEB nor lets one answer the
 * readiness page (components/pwa/sw-routes.ts), but a worker already
 * installed answers the very first load before any of that can run. So:
 * remove every worker and load the page once more, straight from the
 * network. Once only, so a genuinely key-less SEB setup shows the panel
 * instead of reloading for ever.
 */
export function SebWorkerReset() {
  useEffect(() => {
    let alreadyReloaded = false;
    try {
      alreadyReloaded = sessionStorage.getItem(RELOADED_FLAG) === "1";
    } catch {
      // Storage unavailable: still worth the one reload below.
    }
    if (alreadyReloaded || !("serviceWorker" in navigator)) return;
    void (async () => {
      try {
        const registrations = await navigator.serviceWorker.getRegistrations();
        if (registrations.length === 0) return;
        await Promise.all(registrations.map((registration) => registration.unregister()));
        try {
          sessionStorage.setItem(RELOADED_FLAG, "1");
        } catch {
          // Without the flag a second miss would reload again; the worker is gone, so it will not miss.
        }
        window.location.reload();
      } catch {
        // Nothing to undo: the panel below stays, with its download link.
      }
    })();
  }, []);
  return null;
}

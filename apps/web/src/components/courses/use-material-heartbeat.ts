"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MATERIAL_POLICY } from "@recx/shared/courses";

const ENDPOINT = "/api/courses/progress";

export interface HeartbeatState {
  /** Seconds the server has credited so far. */
  readonly activeSeconds: number;
  /** Pages the server has recorded as seen. */
  readonly pagesSeen: number;
  readonly done: boolean;
  /** Reporting stopped: signed out, not theirs, or a staff preview. */
  readonly stopped: boolean;
}

/**
 * The meter half of a learning material (December 2026): collects the
 * seconds and pages a viewer counted and reports them to
 * POST /api/courses/progress every MATERIAL_POLICY.pingIntervalMs, and with
 * sendBeacon when the page is hidden or left. The server decides what is
 * credited and when the material is done (lib/courses/progress.ts); this
 * only reports. When the server says done, the page is refreshed so the
 * course outline shows the tick.
 */
export function useMaterialHeartbeat(args: {
  itemId: string;
  initial: { activeSeconds: number; pagesSeen: number; done: boolean };
  /** Staff preview: count nothing, send nothing. */
  preview: boolean;
}) {
  const { itemId, preview } = args;
  const router = useRouter();
  const [state, setState] = useState<HeartbeatState>({ ...args.initial, stopped: preview });
  const pendingSeconds = useRef(0);
  const pendingPages = useRef(new Set<number>());
  const inFlight = useRef(false);
  const stopped = useRef(preview);
  const wasDone = useRef(args.initial.done);

  const addSeconds = useCallback((seconds: number) => {
    if (stopped.current) return;
    pendingSeconds.current = Math.min(pendingSeconds.current + seconds, MATERIAL_POLICY.maxCreditSeconds * 4);
  }, []);

  const addPage = useCallback((page: number) => {
    if (stopped.current) return;
    pendingPages.current.add(page);
  }, []);

  useEffect(() => {
    if (preview) return;
    const body = () =>
      JSON.stringify({
        itemId,
        seconds: Math.floor(Math.min(pendingSeconds.current, MATERIAL_POLICY.maxCreditSeconds)),
        pages: [...pendingPages.current].slice(0, 1_000),
      });

    const ping = async () => {
      if (inFlight.current || stopped.current) return;
      if (pendingSeconds.current < 1 && pendingPages.current.size === 0) return;
      inFlight.current = true;
      const sentSeconds = Math.floor(Math.min(pendingSeconds.current, MATERIAL_POLICY.maxCreditSeconds));
      const sentPages = [...pendingPages.current];
      try {
        const response = await fetch(ENDPOINT, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          keepalive: true,
          body: body(),
        });
        if (response.status === 200) {
          const data = (await response.json().catch(() => null)) as
            | { activeSeconds?: number; pagesSeen?: number; done?: boolean }
            | null;
          pendingSeconds.current = Math.max(0, pendingSeconds.current - sentSeconds);
          for (const p of sentPages) pendingPages.current.delete(p);
          if (data) {
            setState((s) => ({
              ...s,
              activeSeconds: typeof data.activeSeconds === "number" ? data.activeSeconds : s.activeSeconds,
              pagesSeen: typeof data.pagesSeen === "number" ? data.pagesSeen : s.pagesSeen,
              done: data.done === true || s.done,
            }));
            if (data.done === true && !wasDone.current) {
              wasDone.current = true;
              router.refresh();
            }
          }
        } else if (response.status === 204 || response.status === 401 || response.status === 403 || response.status === 404) {
          stopped.current = true;
          setState((s) => ({ ...s, stopped: true }));
        }
        // 202 deferred or 5xx: keep everything for the next ping.
      } catch {
        // Offline: keep everything for the next ping.
      } finally {
        inFlight.current = false;
      }
    };

    const timer = window.setInterval(() => void ping(), MATERIAL_POLICY.pingIntervalMs);
    const flush = () => {
      if (stopped.current) return;
      if (pendingSeconds.current < 1 && pendingPages.current.size === 0) return;
      // Text, not JSON: a beacon with a JSON type needs a preflight it cannot make.
      navigator.sendBeacon?.(ENDPOINT, body());
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [itemId, preview, router]);

  return { state, addSeconds, addPage };
}

/** "1:05" from seconds. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

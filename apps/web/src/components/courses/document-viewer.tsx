"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock, FileText } from "lucide-react";
import { ProgressBar } from "@recx/design";
import { clock, useMaterialHeartbeat } from "@/components/courses/use-material-heartbeat";

/**
 * A course document, page by page (December 2026).
 *
 * The server rendered the document to page images; this draws each one onto
 * a canvas as it nears the screen, so there is no file to save and no
 * download control. Right-click, drag, select and the browser's save and
 * print shortcuts are turned off inside the viewer, and it prints blank.
 * None of that stops a determined person photographing a screen, and the
 * page does not pretend otherwise; what it does is make "keep a copy" not a
 * button.
 *
 * Two things make it done, both decided by the server from what this
 * reports: every page seen (most of the page on screen at once), and the
 * minimum time spent with the viewer in front and focused.
 */
export function DocumentViewer(props: {
  itemId: string;
  title: string;
  pageCount: number;
  minSeconds: number;
  initial: { activeSeconds: number; pagesSeen: readonly number[]; done: boolean };
  preview: boolean;
}) {
  const { itemId, pageCount, minSeconds, preview } = props;
  const { state, addSeconds, addPage } = useMaterialHeartbeat({
    itemId,
    preview,
    initial: { activeSeconds: props.initial.activeSeconds, pagesSeen: props.initial.pagesSeen.length, done: props.initial.done },
  });
  const scroller = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState<ReadonlySet<number>>(() => new Set(props.initial.pagesSeen));
  const [localSeconds, setLocalSeconds] = useState(0);
  const [active, setActive] = useState(false);

  // Time: one-second ticks while the tab is in front and the window focused.
  useEffect(() => {
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const dt = Math.min(Math.max(0, now - last), 2_000) / 1000;
      last = now;
      const isActive = document.visibilityState === "visible" && document.hasFocus();
      setActive(isActive);
      if (isActive) {
        addSeconds(dt);
        setLocalSeconds((s) => s + dt);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [addSeconds]);

  // Save and print shortcuts do nothing while the viewer is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === "s" || e.key === "S" || e.key === "p" || e.key === "P")) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const markSeen = useCallback(
    (page: number) => {
      addPage(page);
      setSeen((prev) => {
        if (prev.has(page)) return prev;
        const next = new Set(prev);
        next.add(page);
        return next;
      });
    },
    [addPage],
  );

  const seconds = Math.max(state.activeSeconds, props.initial.activeSeconds + Math.floor(localSeconds));
  const shownSeconds = Math.min(seconds, minSeconds);
  const done = state.done;

  return (
    <div className="print:hidden">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-surface/95 px-4 py-3 text-sm backdrop-blur">
        {done ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Completed
          </span>
        ) : preview ? (
          <span className="text-text-secondary">Staff preview: nothing is recorded.</span>
        ) : (
          <span className="text-text-secondary">Read every page and stay in the viewer for {clock(minSeconds)} to complete this.</span>
        )}
        <span className="inline-flex items-center gap-1.5 tabular-nums text-text-secondary">
          <FileText className="h-4 w-4" aria-hidden />
          Pages seen {Math.min(seen.size, pageCount)} of {pageCount}
        </span>
        {minSeconds > 0 ? (
          <span className="inline-flex items-center gap-1.5 tabular-nums text-text-secondary">
            <Clock className="h-4 w-4" aria-hidden />
            {clock(shownSeconds)} of {clock(minSeconds)}
            {!done && !preview && !active ? <span className="text-warning">(paused: viewer not in front)</span> : null}
          </span>
        ) : null}
        <ProgressBar
          className="min-w-[8rem] flex-1"
          size="sm"
          tone={done ? "success" : "primary"}
          value={Math.min(seen.size, pageCount)}
          max={pageCount}
          label={`Pages seen of ${props.title}`}
        />
      </div>
      <div
        ref={scroller}
        role="document"
        aria-label={props.title}
        tabIndex={0}
        className="mt-3 h-[calc(100vh-14rem)] min-h-[24rem] select-none overflow-y-auto rounded-xl border border-border bg-background p-3"
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
        onCopy={(e) => e.preventDefault()}
      >
        <ol className="mx-auto flex max-w-4xl flex-col gap-3">
          {Array.from({ length: pageCount }, (_, i) => (
            <PageCanvas key={i + 1} itemId={itemId} page={i + 1} pageCount={pageCount} root={scroller} onSeen={markSeen} />
          ))}
        </ol>
      </div>
    </div>
  );
}

/**
 * One page: fetched when it nears the viewport, drawn on a canvas, and
 * reported as seen once at least 60% of it (or 60% of the viewport, for a
 * page taller than that) has been on screen for a moment.
 */
function PageCanvas(props: {
  itemId: string;
  page: number;
  pageCount: number;
  root: React.RefObject<HTMLDivElement | null>;
  onSeen: (page: number) => void;
}) {
  const { itemId, page, root, onSeen } = props;
  const holder = useRef<HTMLLIElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [ratio, setRatio] = useState(1.414);

  // Load when within a screen or two of the viewport.
  useEffect(() => {
    const el = holder.current;
    if (!el || status !== "idle") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          setStatus("loading");
        }
      },
      { root: root.current, rootMargin: "1200px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [root, status]);

  useEffect(() => {
    if (status !== "loading") return;
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch(`/api/courses/materials/${itemId}/pages/${page}`, { credentials: "same-origin", cache: "no-store" });
        if (!response.ok) throw new Error(String(response.status));
        const bitmap = await createImageBitmap(await response.blob());
        if (cancelled || !canvas.current) return;
        canvas.current.width = bitmap.width;
        canvas.current.height = bitmap.height;
        canvas.current.getContext("2d")?.drawImage(bitmap, 0, 0);
        bitmap.close();
        setRatio(bitmap.height / Math.max(1, bitmap.width));
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [itemId, page, status]);

  // Seen: most of the page on screen for at least 600 ms.
  useEffect(() => {
    const el = holder.current;
    if (!el || status !== "ready") return;
    let timer: number | undefined;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const viewport = entry.rootBounds?.height ?? window.innerHeight;
          const enough = entry.intersectionRatio >= 0.6 || entry.intersectionRect.height >= viewport * 0.6;
          if (enough && document.visibilityState === "visible") {
            if (timer === undefined) timer = window.setTimeout(() => onSeen(page), 600);
          } else if (timer !== undefined) {
            window.clearTimeout(timer);
            timer = undefined;
          }
        }
      },
      { root: root.current, threshold: [0, 0.25, 0.5, 0.6, 0.75, 1] },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [onSeen, page, root, status]);

  return (
    <li ref={holder} className="relative overflow-hidden rounded-lg bg-surface shadow-card" style={{ aspectRatio: `1 / ${ratio}` }}>
      <canvas
        ref={canvas}
        className={status === "ready" ? "block h-full w-full" : "hidden"}
        aria-label={`Page ${page} of ${props.pageCount}`}
        role="img"
      />
      {status !== "ready" ? (
        <div className="absolute inset-0 flex items-center justify-center text-sm text-muted">
          {status === "error" ? `Page ${page} could not be loaded. Scroll away and back to try again.` : `Page ${page}`}
        </div>
      ) : null}
      {status === "error" ? (
        <button type="button" className="absolute inset-0 opacity-0" aria-label={`Load page ${page} again`} onClick={() => setStatus("idle")} />
      ) : null}
    </li>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock } from "lucide-react";
import { ProgressBar } from "@recx/design";
import { videoSecondsRequired } from "@recx/shared/courses";
import { clock, useMaterialHeartbeat } from "@/components/courses/use-material-heartbeat";

/**
 * A course video (December 2026). The browser's own player, with its
 * download and picture-in-picture controls turned off and no right-click
 * menu. Done once the student has watched 90% of its length: seconds count
 * only while it plays with the tab in front, and in real time whatever the
 * playback speed, so skipping to the end does not finish it.
 */
export function VideoPlayer(props: {
  itemId: string;
  title: string;
  durationSeconds: number;
  initial: { activeSeconds: number; done: boolean };
  preview: boolean;
}) {
  const { itemId, durationSeconds, preview } = props;
  const { state, addSeconds } = useMaterialHeartbeat({
    itemId,
    preview,
    initial: { activeSeconds: props.initial.activeSeconds, pagesSeen: 0, done: props.initial.done },
  });
  const video = useRef<HTMLVideoElement>(null);
  const [localSeconds, setLocalSeconds] = useState(0);
  const required = videoSecondsRequired(durationSeconds);

  useEffect(() => {
    let last = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const dt = Math.min(Math.max(0, now - last), 2_000) / 1000;
      last = now;
      const v = video.current;
      if (v && !v.paused && !v.ended && v.readyState >= 3 && document.visibilityState === "visible") {
        addSeconds(dt);
        setLocalSeconds((s) => s + dt);
      }
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [addSeconds]);

  const watched = Math.max(state.activeSeconds, props.initial.activeSeconds + Math.floor(localSeconds));
  const done = state.done;

  return (
    <div className="print:hidden">
      <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-surface px-4 py-3 text-sm">
        {done ? (
          <span className="inline-flex items-center gap-1.5 font-medium text-success">
            <CheckCircle2 className="h-4 w-4" aria-hidden /> Completed
          </span>
        ) : preview ? (
          <span className="text-text-secondary">Staff preview: nothing is recorded.</span>
        ) : (
          <span className="text-text-secondary">Watch {clock(required)} of this {clock(durationSeconds)} video to complete it.</span>
        )}
        <span className="inline-flex items-center gap-1.5 tabular-nums text-text-secondary">
          <Clock className="h-4 w-4" aria-hidden />
          Watched {clock(Math.min(watched, required))} of {clock(required)}
        </span>
        <ProgressBar
          className="min-w-[8rem] flex-1"
          size="sm"
          tone={done ? "success" : "primary"}
          value={Math.min(watched, required)}
          max={required}
          label={`Watched of ${props.title}`}
        />
      </div>
      <video
        ref={video}
        src={`/api/courses/materials/${itemId}/video`}
        controls
        controlsList="nodownload noremoteplayback"
        disablePictureInPicture
        disableRemotePlayback
        playsInline
        preload="metadata"
        className="w-full rounded-xl border border-border bg-black"
        onContextMenu={(e) => e.preventDefault()}
        aria-label={props.title}
      >
        Your browser cannot play this video.
      </video>
    </div>
  );
}

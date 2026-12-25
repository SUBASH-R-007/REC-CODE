"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Maximize, ShieldAlert } from "lucide-react";
import { Button } from "@recx/design";

/**
 * Restricted mode (December 2026), wherever an admin has turned it on: a
 * practice problem whose lockdown is RESTRICTED, an aptitude topic, a full
 * mock or an aptitude quiz.
 *
 *   * Full screen is required. Until the page is full screen, and whenever
 *     it stops being, the workspace is covered and nothing can be typed,
 *     run or submitted.
 *   * Leaving the window (another tab, another application) covers it too,
 *     until the student comes back and says so.
 *   * Copy, cut, paste, drag-and-drop and the right-click menu are refused
 *     on the whole page, in capture phase, before either editor sees them.
 *
 * Honest about what it is: this is the page asking. A browser's developer
 * tools or a second device get round it, which is what Safe Exam Browser
 * and REC Exam Browser are for -- those two the server checks. This mode is
 * for a supervised lab where the invigilator can see the screens.
 */

type Cover = "enter" | "exited" | "left" | null;

const BLOCKED_EVENTS = ["copy", "cut", "paste", "drop", "dragstart", "contextmenu"] as const;

export interface RestrictedModeProps {
  /** What is restricted, as the start of a sentence. */
  readonly subject?: string;
  /** What is waiting behind the cover. */
  readonly keptText?: string;
  /** Said under both, such as how many leaves are left. */
  readonly note?: string | null;
  /** Called once each time a student who was working leaves full screen or the window. */
  readonly onLeave?: () => void;
  /** Whether the cover is up, each time that changes. */
  readonly onCover?: (covered: boolean) => void;
}

export function RestrictedMode({
  subject = "This problem",
  keptText = "Your code is still here.",
  note = null,
  onLeave,
  onCover,
}: RestrictedModeProps = {}) {
  const [cover, setCover] = useState<Cover>("enter");
  const [supported, setSupported] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [leaves, setLeaves] = useState(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The cover as the listeners see it, so a leave is counted once, outside a state updater.
  const coverRef = useRef<Cover>("enter");
  useEffect(() => {
    coverRef.current = cover;
  }, [cover]);
  const onLeaveRef = useRef(onLeave);
  useEffect(() => {
    onLeaveRef.current = onLeave;
  }, [onLeave]);
  const covered = cover !== null;
  useEffect(() => onCover?.(covered), [covered, onCover]);

  const say = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 3000);
  }, []);

  // Full screen, and leaving the window.
  useEffect(() => {
    setSupported(typeof document.documentElement.requestFullscreen === "function" && document.fullscreenEnabled);
    if (document.fullscreenElement) setCover(null);

    const onFullscreen = () => {
      if (document.fullscreenElement) {
        setCover((current) => (current === "enter" || current === "exited" ? null : current));
      } else if (coverRef.current === null) {
        coverRef.current = "exited";
        setCover("exited");
        onLeaveRef.current?.();
      }
    };
    const leftWindow = () => {
      // Only a student already working can leave; any cover already up stays as it is.
      if (coverRef.current !== null) return;
      coverRef.current = "left";
      setLeaves((n) => n + 1);
      setCover("left");
      onLeaveRef.current?.();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") leftWindow();
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", leftWindow);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", leftWindow);
    };
  }, []);

  // Copy, cut, paste, drag-and-drop and the context menu.
  useEffect(() => {
    const refuse = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "dragstart") return;
      say(
        event.type === "contextmenu"
          ? "The right-click menu is turned off here."
          : "Copy and paste are turned off here.",
      );
    };
    for (const type of BLOCKED_EVENTS) window.addEventListener(type, refuse, { capture: true });
    return () => {
      for (const type of BLOCKED_EVENTS) window.removeEventListener(type, refuse, { capture: true });
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    };
  }, [say]);

  const enterFullscreen = async () => {
    try {
      await document.documentElement.requestFullscreen();
      setCover(null);
    } catch {
      say("The browser did not allow full screen. Try the button again.");
    }
  };

  const resume = () => {
    if (document.fullscreenElement) setCover(null);
    else void enterFullscreen();
  };

  return (
    <>
      {notice ? (
        <p
          role="status"
          className="fixed bottom-4 left-1/2 z-[60] -translate-x-1/2 rounded-xl border border-warning/30 bg-surface px-4 py-2 text-sm text-text shadow-lg"
        >
          {notice}
        </p>
      ) : null}
      {cover !== null ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="restricted-mode-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/95 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 text-center shadow-xl">
            <span className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-xl bg-primary-subtle text-primary">
              <ShieldAlert className="h-5 w-5" aria-hidden />
            </span>
            <h2 id="restricted-mode-title" className="mt-3 font-display text-lg font-semibold text-text">
              {cover === "enter"
                ? `${subject} is in restricted mode`
                : cover === "exited"
                  ? "You left full screen"
                  : "You left this window"}
            </h2>
            <p className="mt-2 text-sm text-text-secondary">
              {!supported
                ? "It has to be done in full screen, and this browser cannot go full screen. Use Chrome, Edge or Firefox on a computer."
                : cover === "enter"
                  ? "It is done in full screen, with copy, paste and the right-click menu turned off. Leaving full screen or switching to another window covers your work until you come back."
                  : `${keptText} Go back to full screen to carry on.`}
            </p>
            {note ? <p className="mt-2 text-sm font-medium text-warning">{note}</p> : null}
            {leaves > 0 && cover === "left" ? (
              <p className="mt-2 text-xs text-text-secondary">
                You have left this window {leaves} {leaves === 1 ? "time" : "times"}.
              </p>
            ) : null}
            {supported ? (
              <Button type="button" className="mt-5" onClick={resume}>
                <Maximize className="h-4 w-4" aria-hidden /> {cover === "enter" ? "Start in full screen" : "Continue in full screen"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

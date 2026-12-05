"use client";

import { useState } from "react";
import { CheckCircle2, LogOut } from "lucide-react";
import { ATTEMPT_REVOKE_MESSAGES, type AttemptRevokeReason } from "@recx/shared";
import { finishExamBrowser } from "@/lib/exam/client/exam-browser-bridge";

/**
 * What a candidate sees once the sitting is over: their own hand-in, the
 * deadline, or a refusal.
 *
 * It REPLACES the exam screen rather than sitting under it. The old footer
 * left the palette, the editor and the header mounted, so the save pill
 * beside the clock kept spinning "Saving…" over a paper that was already
 * in, and the editor still looked editable. Nothing about the sitting is
 * left to interact with except the one thing a candidate needs next:
 * closing it.
 *
 * "Close test" does what the browser the paper is sat in allows:
 *
 *   * REC Exam Browser: `finish()`, which ends the sitting and quits.
 *   * Safe Exam Browser: navigating to the paper's quit URL
 *     (`quitURL` in the .seb file is `<origin>/assessments`), which is how
 *     SEB is told to quit; it asks the candidate to confirm.
 *   * A popup window this page opened: `window.close()`.
 *   * Anything else: back to the candidate's assessments page.
 */
export function ExamFinished({
  handedIn,
  revoked,
  status,
}: {
  /** True when THIS page handed the paper in, rather than being refused. */
  readonly handedIn: boolean;
  readonly revoked: string;
  readonly status: string;
}) {
  const [closing, setClosing] = useState(false);
  /**
   * `ATTEMPT_REVOKE_MESSAGES.submitted` is "This attempt has already been
   * submitted." -- right for a request arriving against a finished
   * sitting, and the wrong sentence for the person who just pressed Submit:
   * "already" reads as though something had gone wrong at the one moment a
   * candidate most needs to be told plainly that they are done.
   */
  const message = handedIn
    ? "Handed in. Your answers are saved — you can close this window."
    : (ATTEMPT_REVOKE_MESSAGES[revoked as AttemptRevokeReason] ?? "This sitting has ended.");

  const close = () => {
    setClosing(true);
    // Safe Exam Browser asks before it quits, and a candidate who answers
    // "no" must get the button back.
    window.setTimeout(() => setClosing(false), 4_000);
    if (finishExamBrowser()) return;
    const quitUrl = `${window.location.origin}/assessments`;
    if (/\bSEB\//.test(navigator.userAgent)) {
      window.location.assign(quitUrl);
      return;
    }
    if (window.opener) {
      window.close();
      // A window the browser will not close stays open; fall through after
      // a moment so the button is never a dead end.
      window.setTimeout(() => window.location.assign(quitUrl), 300);
      return;
    }
    window.location.assign(quitUrl);
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-6">
      <section
        aria-labelledby="exam-finished-heading"
        className="w-full max-w-md rounded-xl border border-border bg-elevated p-8 text-center shadow-sm"
      >
        <CheckCircle2 aria-hidden className="mx-auto h-12 w-12 text-success" />
        <h1 id="exam-finished-heading" className="mt-4 text-xl font-semibold text-text">
          {handedIn ? "Test submitted" : "This sitting has ended"}
        </h1>
        <p role="status" aria-live="assertive" className="mt-2 text-sm text-text">
          {message}
        </p>
        <p className="mt-1 text-xs tabular-nums text-text-secondary">{status.replace(/_/g, " ").toLowerCase()}</p>
        <button
          type="button"
          onClick={close}
          disabled={closing}
          className="mt-6 inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-fg disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <LogOut aria-hidden className="h-4 w-4" />
          {closing ? "Closing…" : "Close test"}
        </button>
      </section>
    </main>
  );
}

"use client";

import dynamic from "next/dynamic";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useVerdictStream } from "@/hooks/use-verdict-stream";

/**
 * The results panel, fetched when the drawer is first opened (Phase 13a).
 *
 * The panel and the view layer under it are some 650 lines that NOTHING
 * can need until a run has been asked for -- and asking for one is a
 * network request, so a candidate who could not fetch this chunk could not
 * have run anything either. Keeping it in the sitting's first load spent
 * the exam page's size budget on a drawer that opens closed.
 *
 * The stream hook stays eager, so the collapsed header still shows the
 * verdict, and the drawer is opened by `runSamples` the moment a run is
 * asked for -- which is well before there is anything to show in it.
 */
const ResultPanel = dynamic(
  () => import("@/components/workspace/result-panel").then((m) => ({ default: m.ResultPanel })),
  {
    ssr: false,
    loading: () => <p className="py-2 text-sm text-text-secondary">Loading the results panel…</p>,
  },
);

/**
 * The results console, in a sitting (Phase 12q, slice 5).
 *
 * A candidate used to have an editor, a clock and a Submit button, and no
 * way to learn whether their program compiled — while the practice
 * workspace they revised in has had a Run button and a console since Phase
 * 1. Submit was the first time anybody found out, and in a proctored exam
 * that is the worst possible moment: a missing semicolon became a zero.
 *
 * It is the SAME console. `ResultPanel` and `useVerdictStream` are the
 * practice components, pointed at a run made through
 * `/api/exam/[attemptId]/run`, which reads back through the owner-scoped
 * `/api/runs/[id]` like any other. A candidate under exam conditions
 * should not have to learn a second one, and anything written only for the
 * exam surface is a second thing to keep right (Phase 12k's lesson about
 * an instrument written for one engine).
 *
 * A run is samples only, so every case it shows is one already printed on
 * the question. A "Submit code" check (`/api/exam/[attemptId]/check`) is
 * every test, and reads back through the owner-scoped
 * `/api/submissions/[id]` as a practice Submit does: verdicts and how many
 * passed, never a hidden test's input, expected output or message — the
 * judge's result is stored without them.
 */
export function ExamConsole({
  job,
  sending,
  sampleIndexes,
  open,
  onToggle,
  error,
}: {
  /** What the console shows: a sample run, or a check against every test. */
  readonly job: { readonly kind: "run" | "submission"; readonly id: string } | null;
  /** Something has been asked for and has no id yet. */
  readonly sending: "run" | "submission" | null;
  /**
   * The indexes of this question's sample tests. A run reports only
   * samples; a check reports every test, and these say which are which.
   */
  readonly sampleIndexes: readonly number[];
  readonly open: boolean;
  readonly onToggle: () => void;
  /**
   * Why the last run or check was refused, in the route's own words. It
   * refuses for reasons a candidate can act on — one already going, a
   * question with no samples, the wrong language — and those belong on
   * screen, not in a console nobody opened.
   */
  readonly error?: string | null;
}) {
  const stream = useVerdictStream(job);

  return (
    <section
      aria-label={job?.kind === "submission" ? "Submission results" : "Run results"}
      className="shrink-0 border-t border-border bg-elevated/60"
      data-exam-console={open ? "open" : "closed"}
    >
      <h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex w-full items-center gap-2 px-4 py-2 text-left text-sm font-medium text-text hover:bg-primary-subtle"
        >
          {open ? <ChevronDown className="h-4 w-4" aria-hidden /> : <ChevronUp className="h-4 w-4" aria-hidden />}
          {job?.kind === "submission" ? "Submission results (all tests)" : "Run results"}
          {/* The verdict in the header, so a collapsed console still says
              how it went. */}
          {stream.view?.verdict ? (
            <span className="ml-1 font-mono text-xs text-text-secondary">{stream.view.verdict}</span>
          ) : null}
        </button>
      </h2>
      {error ? (
        <p role="status" aria-live="polite" className="px-4 pb-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {open ? (
        /**
         * Focusable, because it scrolls (Phase 12u).
         *
         * axe's `scrollable-region-focusable`, serious: a region that
         * scrolls and cannot be focused is a region a keyboard-only
         * candidate cannot read the bottom of — and what is at the bottom
         * here is the output of their own run. Phase 3 fixed exactly this
         * on the practice workspace; the exam surface had never been
         * scanned, which is why its copy of the same drawer kept the
         * defect. `role="region"` with a name so it is announced as
         * something you can step into rather than an unlabelled box.
         */
        <div
          role="region"
          aria-label="Run output"
          tabIndex={0}
          className="scroll-thin max-h-64 overflow-y-auto px-4 pb-4"
        >
          <ResultPanel
            target={job}
            sending={sending}
            stream={stream}
            sampleIndexes={sampleIndexes}
            examPaper
          />
        </div>
      ) : null}
    </section>
  );
}

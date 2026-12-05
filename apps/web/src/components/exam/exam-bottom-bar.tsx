"use client";

import { useEffect, useId, useRef, useState } from "react";
import { EXAM_BOTTOM_BAR_ACTIONS, SUBMIT_TEST_CONFIRMATION, isSubmitTestConfirmation } from "@recx/shared";

/**
 * The 56px bottom bar (Phase 6c).
 *
 * SPEC §5 fixes the order and will not have it rearranged: "Previous · Mark
 * for review & next · Clear response · Save & next in that order — TCS iON /
 * AMCAT muscle memory, because an exam is the worst possible place to teach
 * new UI."
 *
 * The order is read from `EXAM_BOTTOM_BAR_ACTIONS` in @recx/shared and
 * asserted by a unit test there, so a later tidy-up cannot reorder these for
 * visual balance without the test saying so.
 *
 * "Run samples" and "Submit code" are not here any more: they act on the
 * code in the editor, so they sit on the editor's own toolbar
 * (`ExamQuestion`), next to the code they run, instead of at the bottom of
 * the screen between the navigation and the hand-in.
 *
 * "Submit test" is separate and to the right, behind a typed confirmation,
 * because it is the one irreversible button on the screen and it sits next
 * to buttons a candidate presses dozens of times.
 *
 * When the sitting is over the whole exam screen is replaced by
 * `ExamFinished`, so this bar only ever renders a live sitting.
 */
export function ExamBottomBar({
  canGoPrevious,
  onPrevious,
  onMarkAndNext,
  onClear,
  onSaveAndNext,
  onSubmit,
  submitting = false,
  submitError = null,
  answered,
  total,
}: {
  readonly canGoPrevious: boolean;
  readonly onPrevious: () => void;
  readonly onMarkAndNext: () => void;
  /** An editor's action. Absent on a multiple-choice question (Phase 12r). */
  readonly onClear?: () => void;
  readonly onSaveAndNext: () => void;
  readonly onSubmit?: () => void;
  /** The hand-in is on its way to the server. */
  readonly submitting?: boolean;
  /** Why the last hand-in was refused, in the server's words. */
  readonly submitError?: string | null;
  readonly answered: number;
  readonly total: number;
}) {
  const [confirming, setConfirming] = useState(false);

  const handlers: Readonly<Record<string, () => void>> = {
    previous: onPrevious,
    markAndNext: onMarkAndNext,
    clear: onClear ?? (() => undefined),
    saveAndNext: onSaveAndNext,
  };

  return (
    <>
      {/*
        It WRAPS (Phase 12u). `h-14` with every control in a row does not
        fit a 375 px phone, and a Submit that has scrolled out of sight is a
        worse answer than a taller bar.
      */}
      <footer className="flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-t border-border bg-elevated px-4 py-2">
        {EXAM_BOTTOM_BAR_ACTIONS.filter((action) => action.id !== "clear" || onClear !== undefined).map((action) => (
          <button
            key={action.id}
            type="button"
            disabled={action.id === "previous" && !canGoPrevious}
            onClick={handlers[action.id]}
            className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {action.label}
          </button>
        ))}

        <p className="ml-auto text-xs tabular-nums text-text-secondary">
          {answered} of {total} answered
        </p>

        {submitError ? (
          <p role="alert" className="basis-full text-right text-xs font-medium text-danger">
            {submitError}
          </p>
        ) : null}

        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={submitting}
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-fg disabled:opacity-60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          {submitting ? "Submitting…" : "Submit test"}
        </button>
      </footer>

      {confirming ? (
        <SubmitTestDialog
          unanswered={Math.max(0, total - answered)}
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            onSubmit?.();
          }}
        />
      ) : null}
    </>
  );
}

/**
 * "Type SUBMIT TEST to hand in."
 *
 * A modal rather than an inline row: the inline "Yes, submit" sat in the
 * same bar as the navigation, one mis-click from ending the sitting. Typing
 * the words is an act no mis-click performs. Escape and "Keep working"
 * close it, and focus starts in the box so the keyboard path is short.
 */
function SubmitTestDialog({
  unanswered,
  onCancel,
  onConfirm,
}: {
  readonly unanswered: number;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}) {
  const [typed, setTyped] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const inputId = useId();
  const hintId = useId();
  const ready = isSubmitTestConfirmation(typed);

  useEffect(() => {
    inputRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={hintId}
        className="w-full max-w-md rounded-xl border border-border bg-elevated p-6 shadow-lg"
      >
        <h2 id={headingId} className="text-lg font-semibold text-text">
          Submit your test?
        </h2>
        <p id={hintId} className="mt-2 text-sm text-text-secondary">
          {unanswered > 0
            ? `${unanswered} question${unanswered === 1 ? " is" : "s are"} still unanswered. `
            : "Every question has an answer. "}
          Once submitted you cannot change any answer. Type <strong className="text-text">{SUBMIT_TEST_CONFIRMATION}</strong>{" "}
          to confirm.
        </p>
        <form
          className="mt-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) onConfirm();
          }}
        >
          <label htmlFor={inputId} className="text-xs font-medium text-text">
            Type {SUBMIT_TEST_CONFIRMATION}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="mt-1 w-full rounded-md border border-border bg-surface px-3 py-2 font-mono text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          />
          <div className="mt-4 flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Keep working
            </button>
            <button
              type="submit"
              disabled={!ready}
              className="rounded-md bg-danger px-3 py-1.5 text-sm font-semibold text-background disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Yes, submit
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

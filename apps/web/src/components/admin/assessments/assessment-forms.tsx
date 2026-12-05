"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, ListPlus, Play, Plus, Trash2 } from "lucide-react";
import { ASSESSMENT_PROCTOR_MODES, FOCUS_LIMIT_ACTIONS } from "@recx/shared";
import { Button, Field, Input, Textarea, useToast } from "@recx/design";
import {
  addAssessmentMcq,
  addAssessmentProblem,
  createAssessment,
  removeAssessmentMcq,
  removeAssessmentProblem,
  removeAssessmentProblemAlternative,
  scheduleExamSession,
  setAssessmentStatus,
} from "@/server/actions/admin-assessments";
import { campusInputToIso } from "./campus-time";

/**
 * The assessment admin's forms (Phase 12a).
 *
 * The proctor mode is a required choice with no default and no "none"
 * option, which is the point: an assessment is always proctored, and the
 * person creating one decides how closely rather than inheriting it.
 */

const MODE_LABEL: Record<string, string> = {
  ADVISORY: "Advisory — watched and recorded, sat anywhere",
  REMOTE_MONITORED: "Remote monitored — a registered device, sat anywhere",
  KIOSK_SEB: "Kiosk (Safe Exam Browser) — the kiosk build, verified per request",
  KIOSK_RECX:
    "Kiosk (REC Exam Browser) — our own app, with a key per sitting",
  LAB_SUPERVISED: "Lab supervised — a college hall, on the hall's network",
};

function Problem({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
      {error}
    </p>
  );
}

/**
 * Each form on this page says which one it is (Phase 15p).
 *
 * An assessment's page carries four of them — create, add a coding
 * question, add an MCQ, schedule a hall — and a copy form arrived later
 * besides. Until now every one was a bare `<form>`: no accessible name, so
 * no `form` landmark, so a screen-reader user moving by landmark found
 * nothing to move between and a reader of the page's structure could not
 * tell the four apart. They share field names too — "Opens" and "Closes"
 * belong to the assessment, to the hall and to the copy.
 *
 * That cost something measurable. `invigilate-journey` reached for the
 * hall's dates with `.last()`, which was true when it was written and
 * stopped being true the day the copy form was added below: the dates went
 * into the copy, the hall's own fields stayed empty, and the browser
 * refused the submit with "Please fill out this field" — a journey that
 * had silently stopped covering anything.
 *
 * A name is the fix for both. The names are distinct, because two
 * landmarks with the same name are worse than none.
 */
export function CreateAssessmentForm({ cohorts = [] }: { cohorts?: ReadonlyArray<{ id: string; name: string }> }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<string>("LAB_SUPERVISED");
  const [placement, setPlacement] = useState(false);
  const [pending, start] = useTransition();

  return (
    <form
      aria-label="New assessment"
      className="space-y-4"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await createAssessment({
            slug: String(data.get("slug") ?? ""),
            title: String(data.get("title") ?? ""),
            instructions: String(data.get("instructions") ?? ""),
            proctorMode: mode,
            affectsPlacementEligibility: placement,
            opensAt: campusInputToIso(String(data.get("opensAt") ?? "")),
            closesAt: campusInputToIso(String(data.get("closesAt") ?? "")),
            durationMinutes: String(data.get("durationMinutes") ?? ""),
            maxAttempts: String(data.get("maxAttempts") ?? "1"),
            maxFocusWarnings: String(data.get("maxFocusWarnings") ?? "3"),
            onLimit: String(data.get("onLimit") ?? "AUTOSUBMIT") as (typeof FOCUS_LIMIT_ACTIONS)[number],
            strictMode: data.get("strictMode") === "on",
            refuseOutsidePaste: data.get("refuseOutsidePaste") === "on",
            sitInPopup: data.get("sitInPopup") === "on",
            audienceBatchYear: String(data.get("audienceBatchYear") ?? "") || null,
            audienceDepartmentCode: String(data.get("audienceDepartmentCode") ?? "") || null,
            audienceSection: String(data.get("audienceSection") ?? "") || null,
            audienceCohortIds: data.getAll("audienceCohortIds").map(String),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("The assessment is a draft. Add its questions next.", "success");
          router.push(`/admin/assessments/${result.data.id}`);
        })
      }
    >
      <Problem error={error} />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Title" htmlFor="title">
          <Input id="title" name="title" required maxLength={160} />
        </Field>
        <Field label="Address" htmlFor="slug" hint="Lower-case words joined by hyphens, e.g. cse-2027-midsem.">
          <Input id="slug" name="slug" required maxLength={80} spellCheck={false} />
        </Field>
      </div>

      <Field label="Instructions" htmlFor="instructions" hint="Markdown. Candidates read this before the clock starts.">
        <textarea
          id="instructions"
          name="instructions"
          required
          rows={4}
          maxLength={20_000}
          className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
      </Field>

      <fieldset className="rounded-xl border border-border bg-elevated p-4">
        <legend className="px-1 text-sm font-semibold text-text">How closely it is watched</legend>
        <p className="mb-3 text-xs text-text-secondary">
          Only a lab-supervised result can count towards placement eligibility.
        </p>
        <div className="space-y-2">
          {ASSESSMENT_PROCTOR_MODES.map((value) => (
            <label key={value} className="flex items-start gap-2 text-sm text-text">
              <input
                type="radio"
                name="proctorMode"
                value={value}
                checked={mode === value}
                onChange={() => {
                  setMode(value);
                  if (value !== "LAB_SUPERVISED") setPlacement(false);
                }}
                className="mt-1"
              />
              <span>{MODE_LABEL[value] ?? value}</span>
            </label>
          ))}
        </div>
        <label className="mt-4 flex items-start gap-2 text-sm text-text">
          <input
            type="checkbox"
            name="affectsPlacementEligibility"
            checked={placement}
            disabled={mode !== "LAB_SUPERVISED"}
            onChange={(event) => setPlacement(event.target.checked)}
            className="mt-1"
          />
          <span>
            This result may count towards placement eligibility
            {mode !== "LAB_SUPERVISED" ? " (lab-supervised only)" : ""}
          </span>
        </label>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Opens" htmlFor="opensAt" hint="Campus time (IST).">
          <Input id="opensAt" name="opensAt" type="datetime-local" required />
        </Field>
        <Field label="Closes" htmlFor="closesAt">
          <Input id="closesAt" name="closesAt" type="datetime-local" required />
        </Field>
        <Field label="Duration (minutes)" htmlFor="durationMinutes" hint="1 to 360.">
          <Input id="durationMinutes" name="durationMinutes" inputMode="numeric" defaultValue="60" required />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Attempts allowed" htmlFor="maxAttempts">
          <Input id="maxAttempts" name="maxAttempts" inputMode="numeric" defaultValue="1" />
        </Field>
        <Field label="Focus warnings" htmlFor="maxFocusWarnings" hint="Before the limit action.">
          <Input id="maxFocusWarnings" name="maxFocusWarnings" inputMode="numeric" defaultValue="3" />
        </Field>
        <Field label="At the limit" htmlFor="onLimit" hint="Neither voids a result.">
          <select
            id="onLimit"
            name="onLimit"
            defaultValue="AUTOSUBMIT"
            className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <option value="AUTOSUBMIT">Submit what they have</option>
            <option value="FLAG_ONLY">Flag it for a reviewer</option>
          </select>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Batch (optional)" htmlFor="audienceBatchYear">
          <Input id="audienceBatchYear" name="audienceBatchYear" inputMode="numeric" placeholder="2027" />
        </Field>
        <Field label="Department (optional)" htmlFor="audienceDepartmentCode">
          <Input id="audienceDepartmentCode" name="audienceDepartmentCode" maxLength={16} placeholder="CSE" />
        </Field>
        <Field label="Section (optional)" htmlFor="audienceSection" hint="Needs a batch and a department.">
          <Input id="audienceSection" name="audienceSection" maxLength={4} placeholder="A" />
        </Field>
      </div>

      {/*
        Named cohorts (December 2026). Ticking any sets the paper for those
        cohorts -- and the class above, if one is given -- instead of a
        class alone. Leaving the class and every cohort empty is everybody.
        All of it can be changed on the paper's page, under "Who sits it".
      */}
      {cohorts.length > 0 ? (
        <fieldset className="space-y-2 rounded-xl border border-border p-4">
          <legend className="px-1 text-sm font-medium text-text">Only these cohorts (optional)</legend>
          <p className="text-xs text-text-secondary">
            Leave the class and every cohort empty to set it for everyone. A candidate in any ticked cohort, or in the
            class above, may sit it.
          </p>
          <ul className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
            {cohorts.map((c) => (
              <li key={c.id}>
                <label className="flex items-start gap-2 text-sm text-text">
                  <input type="checkbox" name="audienceCohortIds" value={c.id} className="mt-1" />
                  <span>{c.name}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}

      <label className="flex items-start gap-2 text-sm text-text">
        <input type="checkbox" name="strictMode" className="mt-1" />
        <span>Strict mode (full screen required throughout)</span>
      </label>

      <label className="flex items-start gap-2 text-sm text-text">
        <input type="checkbox" name="sitInPopup" className="mt-1" />
        <span>
          Open the sitting in its own window
          <span className="mt-0.5 block text-xs text-text-secondary">
            A window sized to the screen, with no address bar and no tabs. If the browser blocks it the sitting opens
            in the tab as usual, and Esc still leaves full screen — it is one fewer thing to wander into, not a lock.
          </span>
        </span>
      </label>

      {/**
        * Phase 12s. Off by default on purpose: the engine's standing
        * decision is that paste is instrumented rather than blocked. The
        * sentence says what it does and what it does not, because an
        * invigilator choosing it should not read it as a wall.
        */}
      <label className="flex items-start gap-2 text-sm text-text">
        <input type="checkbox" name="refuseOutsidePaste" className="mt-1" />
        <span>
          Accept only text copied inside the sitting
          <span className="mt-0.5 block text-xs text-text-secondary">
            A paste into the editor is refused unless the candidate copied that text within this sitting, and the
            refusal is still recorded. It does not stop a tool that types the clipboard as keystrokes, and copy, cut
            and the right-click menu are left alone.
          </span>
        </span>
      </label>

      <Button type="submit" loading={pending}>
        {!pending && <Plus className="h-4 w-4" aria-hidden />}
        Create the draft
      </Button>
    </form>
  );
}

export function AddQuestionForm({ assessmentId, nextPosition }: { assessmentId: string; nextPosition: number }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      aria-label="Add a coding question"
      className="flex flex-wrap items-end gap-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await addAssessmentProblem({
            assessmentId,
            problemSlug: String(data.get("problemSlug") ?? ""),
            position: String(data.get("position") ?? ""),
            points: String(data.get("points") ?? "1"),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(
            result.data.pooled
              ? `Added to question ${result.data.position}'s pool at revision ${result.data.revision}: each candidate gets one of its ${result.data.poolSize} problems, worth the question's ${result.data.points} point${result.data.points === 1 ? "" : "s"}.`
              : `Question ${result.data.position} pinned at revision ${result.data.revision}.`,
            "success",
          );
          router.refresh();
        })
      }
    >
      <Field label="Position" htmlFor="position" className="w-24">
        <Input id="position" name="position" inputMode="numeric" defaultValue={String(nextPosition)} required />
      </Field>
      <Field label="Problem address" htmlFor="problemSlug" className="w-64">
        <Input id="problemSlug" name="problemSlug" required autoComplete="off" spellCheck={false} />
      </Field>
      <Field label="Points" htmlFor="points" className="w-24">
        <Input id="points" name="points" inputMode="numeric" defaultValue="1" />
      </Field>
      <Button type="submit" loading={pending}>
        {!pending && <ListPlus className="h-4 w-4" aria-hidden />}
        Add
      </Button>
      {/* Question pools: said where the author types the number, because
          reusing a number is the whole gesture. */}
      <p className="w-full text-xs text-text-secondary">
        To give candidates different problems for one question, add another problem at the same number. Each candidate
        gets one at random.
      </p>
      {error ? <p role="alert" className="w-full text-sm text-danger">{error}</p> : null}
    </form>
  );
}

/**
 * Add a multiple-choice question to a draft paper (Phase 12r).
 *
 * The options are a textarea, one per line, because that is how somebody
 * writes four options — a repeating set of fields for a thing with no
 * fixed count is a form nobody enjoys, and the aptitude importer already
 * takes them this way. Blank lines are dropped by the action, so a
 * trailing newline is not an error message.
 *
 * The answer is a NUMBER an author counts off the list they just typed,
 * which is 1-based for exactly that reason; the action converts it once at
 * the boundary. Asking for the answer's text instead would mean matching
 * strings, and a typo would then be a question with no right answer.
 */
export function AddMcqForm({ assessmentId, nextPosition }: { assessmentId: string; nextPosition: number }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      aria-label="Add a multiple-choice question"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await addAssessmentMcq({
            assessmentId,
            position: String(data.get("mcqPosition") ?? ""),
            points: String(data.get("mcqPoints") ?? "1"),
            stem: String(data.get("stem") ?? ""),
            options: String(data.get("options") ?? ""),
            answer: String(data.get("answer") ?? "1"),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(`Question ${result.data.position} added with ${result.data.options} options.`, "success");
          router.refresh();
        })
      }
    >
      <Field label="Question" htmlFor="stem">
        <Textarea id="stem" name="stem" rows={3} required placeholder="Which of these is a stable sort?" />
      </Field>
      <Field label="Options, one per line" htmlFor="options">
        <Textarea
          id="options"
          name="options"
          rows={4}
          required
          spellCheck={false}
          placeholder={["Quicksort", "Merge sort", "Heapsort"].join(String.fromCharCode(10))}
        />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Position" htmlFor="mcqPosition" className="w-24">
          <Input id="mcqPosition" name="mcqPosition" inputMode="numeric" defaultValue={String(nextPosition)} required />
        </Field>
        <Field label="Answer (line number)" htmlFor="answer" className="w-40">
          <Input id="answer" name="answer" inputMode="numeric" defaultValue="1" required />
        </Field>
        <Field label="Marks" htmlFor="mcqPoints" className="w-24">
          <Input id="mcqPoints" name="mcqPoints" inputMode="numeric" defaultValue="1" />
        </Field>
        <Button type="submit" loading={pending}>
          {!pending && <ListPlus className="h-4 w-4" aria-hidden />}
          Add question
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function RemoveMcqButton({ assessmentMcqId }: { assessmentMcqId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await removeAssessmentMcq({ assessmentMcqId });
          toast(result.ok ? `Question ${result.data.position} removed.` : result.error, result.ok ? "success" : "error");
          router.refresh();
        })
      }
    >
      Remove
    </Button>
  );
}

export function RemoveQuestionButton({ assessmentProblemId }: { assessmentProblemId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await removeAssessmentProblem({ assessmentProblemId });
          toast(
            !result.ok
              ? result.error
              : result.data.promoted
                ? `Problem removed. The next problem in question ${result.data.position}'s pool takes its place.`
                : `Question ${result.data.position} removed.`,
            result.ok ? "success" : "error",
          );
          router.refresh();
        })
      }
    >
      {!pending && <Trash2 className="h-3.5 w-3.5" aria-hidden />}
      Remove
    </Button>
  );
}

/** Take one problem out of a question's pool (question pools). */
export function RemoveAlternativeButton({ alternativeId }: { alternativeId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await removeAssessmentProblemAlternative({ alternativeId });
          toast(
            !result.ok
              ? result.error
              : result.data.poolSize > 1
                ? `Removed from question ${result.data.position}'s pool, which now has ${result.data.poolSize} problems.`
                : `Removed. Question ${result.data.position} is an ordinary question again.`,
            result.ok ? "success" : "error",
          );
          router.refresh();
        })
      }
    >
      {!pending && <Trash2 className="h-3.5 w-3.5" aria-hidden />}
      Remove
    </Button>
  );
}

export function ScheduleHallForm({ assessmentId, needsAllowlist }: { assessmentId: string; needsAllowlist: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      aria-label="Schedule a hall"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const cidrs = String(data.get("allowedCidrs") ?? "")
            .split(/[\s,]+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const result = await scheduleExamSession({
            assessmentId,
            label: String(data.get("label") ?? ""),
            room: String(data.get("room") ?? "") || null,
            startsAt: campusInputToIso(String(data.get("startsAt") ?? "")),
            endsAt: campusInputToIso(String(data.get("endsAt") ?? "")),
            capacity: String(data.get("capacity") ?? "60"),
            allowedCidrs: cidrs,
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(`${result.data.label} scheduled.`, "success");
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Label" htmlFor="label" hint="What the invigilator calls it.">
          <Input id="label" name="label" required maxLength={80} placeholder="Lab 3, morning" />
        </Field>
        <Field label="Room (optional)" htmlFor="room">
          <Input id="room" name="room" maxLength={80} placeholder="AB1-304" />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Opens" htmlFor="sessionStartsAt">
          <Input id="sessionStartsAt" name="startsAt" type="datetime-local" required />
        </Field>
        <Field label="Closes" htmlFor="sessionEndsAt">
          <Input id="sessionEndsAt" name="endsAt" type="datetime-local" required />
        </Field>
        <Field label="Seats" htmlFor="capacity">
          <Input id="capacity" name="capacity" inputMode="numeric" defaultValue="60" />
        </Field>
      </div>
      <Field
        label={needsAllowlist ? "Allowed networks (required)" : "Allowed networks (optional)"}
        htmlFor="allowedCidrs"
        hint={
          needsAllowlist
            ? "CIDR blocks, one per line or comma-separated. Machines outside these networks are refused."
            : "CIDR blocks, one per line. Machines outside these networks are refused, on every save and heartbeat. Leave blank to accept any network."
        }
      >
        <textarea
          id="allowedCidrs"
          name="allowedCidrs"
          rows={2}
          placeholder="10.21.0.0/16"
          className="w-full rounded-xl border border-border bg-surface px-3 py-2 font-mono text-xs text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
      </Field>
      <Button type="submit" loading={pending}>
        {!pending && <CalendarPlus className="h-4 w-4" aria-hidden />}
        Schedule the hall
      </Button>
    </form>
  );
}

export function StatusButtons({ assessmentId, status }: { assessmentId: string; status: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const NEXT: Record<string, Array<{ to: string; label: string }>> = {
    DRAFT: [{ to: "PUBLISHED", label: "Publish" }],
    // Questions stay editable after publishing, until this: once anybody
    // can sit the paper, what they are asked is fixed.
    PUBLISHED: [{ to: "OPEN", label: "Open it for candidates (questions are fixed from then on)" }],
    OPEN: [{ to: "CLOSED", label: "Close it" }],
    // Reopening: a paper closed too early, or one a cohort has to sit
    // again, need not become a new paper.
    CLOSED: [
      { to: "OPEN", label: "Reopen it for candidates" },
      { to: "ARCHIVED", label: "Archive it" },
    ],
    ARCHIVED: [],
  };

  const moves = NEXT[status] ?? [];
  if (moves.length === 0) return <p className="text-sm text-text-secondary">This assessment is finished.</p>;

  return (
    <div className="space-y-2">
      <Problem error={error} />
      <div className="flex flex-wrap gap-2">
        {moves.map((move) => (
          <Button
            key={move.to}
            loading={pending}
            onClick={() =>
              start(async () => {
                setError(null);
                const result = await setAssessmentStatus({ assessmentId, to: move.to as "OPEN" });
                if (!result.ok) {
                  setError(result.error);
                  return;
                }
                toast(`Now ${result.data.status}.`, "success");
                router.refresh();
              })
            }
          >
            {!pending && <Play className="h-4 w-4" aria-hidden />}
            {move.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

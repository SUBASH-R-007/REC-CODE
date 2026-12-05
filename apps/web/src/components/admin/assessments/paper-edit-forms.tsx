"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Eye, EyeOff, KeyRound, Layers, RefreshCw, Save, Split } from "lucide-react";
import { ASSESSMENT_PROCTOR_MODES, FOCUS_LIMIT_ACTIONS } from "@recx/shared";
import { Button, Field, Input, Textarea, useToast } from "@recx/design";
import {
  makeRandomSet,
  setAssessmentProctorCode,
  setQuestionPoints,
  splitRandomSet,
  updateAssessmentMcq,
  updateAssessmentTerms,
} from "@/server/actions/admin-assessments";
import { campusInputToIso } from "./campus-time";

/**
 * The trial-run editing controls for one paper: the proctor code, the
 * terms, a multiple-choice question in place, a coding question's marks,
 * and random sets. Every one calls a server action that re-checks the
 * paper's status itself; what this file hides or disables is a courtesy,
 * never the rule.
 */

const SELECT =
  "w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

const MODE_LABEL: Record<string, string> = {
  ADVISORY: "Advisory — watched and recorded, sat anywhere",
  REMOTE_MONITORED: "Remote monitored — a registered device, sat anywhere",
  KIOSK_SEB: "Kiosk (Safe Exam Browser) — the kiosk build, verified per request",
  KIOSK_RECX: "Kiosk (REC Exam Browser) — our own app, with a key per sitting",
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

// ── Proctor code ───────────────────────────────────────────────────────

/**
 * The code an invigilator reads out in the room. Hidden until asked for,
 * because this page is often on a projector or a shared screen in a hall;
 * a new one can be made at any time, which is how a code that left the
 * room is withdrawn (candidates already sitting are not asked again).
 */
export function ProctorCodePanel({
  assessmentId,
  code,
  archived,
}: {
  assessmentId: string;
  code: string | null;
  archived: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [shown, setShown] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (mode: "on" | "off" | "regenerate") =>
    start(async () => {
      setError(null);
      const result = await setAssessmentProctorCode({ assessmentId, mode });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.data.proctorCode !== null) setShown(true);
      toast(
        mode === "off"
          ? "Proctor code turned off. Candidates start without one."
          : mode === "regenerate"
            ? "A new proctor code is in force. The old one no longer works."
            : "Proctor code turned on.",
        "success",
      );
      router.refresh();
    });

  return (
    <div className="space-y-3">
      <Problem error={error} />
      {code === null ? (
        <p className="text-sm text-text-secondary">
          Off. Candidates start from the readiness page without a code.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <span
            className="rounded-lg border border-border bg-elevated px-3 py-1.5 font-mono text-xl font-semibold tracking-[0.3em] text-text"
            aria-label={shown ? `Proctor code ${code.split("").join(" ")}` : "Proctor code hidden"}
          >
            {shown ? code : "••••••"}
          </span>
          <Button size="sm" variant="outline" type="button" onClick={() => setShown((s) => !s)}>
            {shown ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            {shown ? "Hide" : "Show"}
          </Button>
        </div>
      )}
      {archived ? null : (
        <div className="flex flex-wrap gap-2">
          {code === null ? (
            <Button size="sm" type="button" loading={pending} onClick={() => run("on")}>
              {!pending && <KeyRound className="h-4 w-4" aria-hidden />}
              Turn on a proctor code
            </Button>
          ) : (
            <>
              <Button size="sm" variant="outline" type="button" loading={pending} onClick={() => run("regenerate")}>
                {!pending && <RefreshCw className="h-4 w-4" aria-hidden />}
                Make a new code
              </Button>
              <Button size="sm" variant="outline" type="button" loading={pending} onClick={() => run("off")}>
                Turn it off
              </Button>
            </>
          )}
        </div>
      )}
      <p className="text-xs text-text-secondary">
        Read it out in the room when candidates are seated. Each candidate types it on the readiness page before the
        clock starts; ten wrong tries lock that candidate out of this paper for five minutes.
      </p>
    </div>
  );
}

// ── Terms ──────────────────────────────────────────────────────────────

export interface EditableTerms {
  title: string;
  instructions: string;
  proctorMode: string;
  affectsPlacementEligibility: boolean;
  /** datetime-local values in campus time, worked out on the server. */
  opensAtLocal: string;
  closesAtLocal: string;
  durationMinutes: number;
  maxAttempts: number;
  maxFocusWarnings: number;
  onLimit: string;
  strictMode: boolean;
  refuseOutsidePaste: boolean;
  sitInPopup: boolean;
  audienceBatchYear: number | null;
  audienceDepartmentCode: string | null;
  audienceSection: string | null;
}

/**
 * Change a paper's terms until it is closed. While it is OPEN the proctor
 * mode and the placement flag are shown but cannot be changed: candidates
 * may be sitting under them. A new window, clock or attempt limit reaches
 * sittings that start afterwards; one in progress keeps the deadline it
 * started with.
 */
export function EditTermsForm({
  assessmentId,
  status,
  terms,
}: {
  assessmentId: string;
  status: string;
  terms: EditableTerms;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState(terms.proctorMode);
  const [placement, setPlacement] = useState(terms.affectsPlacementEligibility);
  const [pending, start] = useTransition();
  const open = status === "OPEN";

  return (
    <form
      aria-label="Edit the terms"
      className="space-y-4"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await updateAssessmentTerms({
            assessmentId,
            title: String(data.get("editTitle") ?? ""),
            instructions: String(data.get("editInstructions") ?? ""),
            proctorMode: mode,
            affectsPlacementEligibility: placement,
            opensAt: campusInputToIso(String(data.get("editOpensAt") ?? "")),
            closesAt: campusInputToIso(String(data.get("editClosesAt") ?? "")),
            durationMinutes: String(data.get("editDurationMinutes") ?? ""),
            maxAttempts: String(data.get("editMaxAttempts") ?? ""),
            maxFocusWarnings: String(data.get("editMaxFocusWarnings") ?? ""),
            onLimit: String(data.get("editOnLimit") ?? "AUTOSUBMIT") as (typeof FOCUS_LIMIT_ACTIONS)[number],
            strictMode: data.get("editStrictMode") === "on",
            refuseOutsidePaste: data.get("editRefuseOutsidePaste") === "on",
            sitInPopup: data.get("editSitInPopup") === "on",
            audienceBatchYear: String(data.get("editAudienceBatchYear") ?? "") || null,
            audienceDepartmentCode: String(data.get("editAudienceDepartmentCode") ?? "") || null,
            audienceSection: String(data.get("editAudienceSection") ?? "") || null,
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(
            result.data.changed.length === 0 ? "Nothing had changed." : `Saved: ${result.data.changed.join(", ")}.`,
            "success",
          );
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      {open ? (
        <p className="rounded-xl border border-warning/40 bg-warning-subtle px-3.5 py-2.5 text-sm text-warning">
          This paper is open. Changes reach sittings that start from now on; anybody sitting keeps the deadline they
          started with. The proctor mode and placement setting stay as they are while it is open.
        </p>
      ) : null}

      <Field label="Title" htmlFor="editTitle">
        <Input id="editTitle" name="editTitle" required maxLength={160} defaultValue={terms.title} />
      </Field>
      <Field label="Instructions" htmlFor="editInstructions" hint="Markdown. Candidates read this before the clock starts.">
        <Textarea
          id="editInstructions"
          name="editInstructions"
          rows={4}
          required
          maxLength={20_000}
          defaultValue={terms.instructions}
        />
      </Field>

      <fieldset className="rounded-xl border border-border bg-elevated p-4" disabled={open}>
        <legend className="px-1 text-sm font-semibold text-text">How closely it is watched</legend>
        <div className="space-y-2">
          {ASSESSMENT_PROCTOR_MODES.map((value) => (
            <label key={value} className="flex items-start gap-2 text-sm text-text">
              <input
                type="radio"
                name="editProctorMode"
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
            name="editPlacement"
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
        <Field label="Opens" htmlFor="editOpensAt" hint="Campus time (IST).">
          <Input id="editOpensAt" name="editOpensAt" type="datetime-local" required defaultValue={terms.opensAtLocal} />
        </Field>
        <Field label="Closes" htmlFor="editClosesAt">
          <Input
            id="editClosesAt"
            name="editClosesAt"
            type="datetime-local"
            required
            defaultValue={terms.closesAtLocal}
          />
        </Field>
        <Field label="Duration (minutes)" htmlFor="editDurationMinutes">
          <Input
            id="editDurationMinutes"
            name="editDurationMinutes"
            inputMode="numeric"
            required
            defaultValue={String(terms.durationMinutes)}
          />
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Attempts allowed" htmlFor="editMaxAttempts">
          <Input id="editMaxAttempts" name="editMaxAttempts" inputMode="numeric" defaultValue={String(terms.maxAttempts)} />
        </Field>
        <Field label="Focus warnings" htmlFor="editMaxFocusWarnings" hint="Before the limit action.">
          <Input
            id="editMaxFocusWarnings"
            name="editMaxFocusWarnings"
            inputMode="numeric"
            defaultValue={String(terms.maxFocusWarnings)}
          />
        </Field>
        <Field label="At the limit" htmlFor="editOnLimit">
          <select id="editOnLimit" name="editOnLimit" defaultValue={terms.onLimit} className={SELECT}>
            <option value="AUTOSUBMIT">Submit what they have</option>
            <option value="FLAG_ONLY">Flag it for a reviewer</option>
          </select>
        </Field>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Batch (optional)" htmlFor="editAudienceBatchYear">
          <Input
            id="editAudienceBatchYear"
            name="editAudienceBatchYear"
            inputMode="numeric"
            defaultValue={terms.audienceBatchYear === null ? "" : String(terms.audienceBatchYear)}
          />
        </Field>
        <Field label="Department (optional)" htmlFor="editAudienceDepartmentCode">
          <Input
            id="editAudienceDepartmentCode"
            name="editAudienceDepartmentCode"
            maxLength={16}
            defaultValue={terms.audienceDepartmentCode ?? ""}
          />
        </Field>
        <Field label="Section (optional)" htmlFor="editAudienceSection" hint="Needs a batch and a department.">
          <Input
            id="editAudienceSection"
            name="editAudienceSection"
            maxLength={4}
            defaultValue={terms.audienceSection ?? ""}
          />
        </Field>
      </div>

      <label className="flex items-start gap-2 text-sm text-text">
        <input type="checkbox" name="editStrictMode" defaultChecked={terms.strictMode} className="mt-1" />
        <span>Strict mode (full screen required throughout)</span>
      </label>
      <label className="flex items-start gap-2 text-sm text-text">
        <input type="checkbox" name="editSitInPopup" defaultChecked={terms.sitInPopup} className="mt-1" />
        <span>Open the sitting in its own window</span>
      </label>
      <label className="flex items-start gap-2 text-sm text-text">
        <input
          type="checkbox"
          name="editRefuseOutsidePaste"
          defaultChecked={terms.refuseOutsidePaste}
          className="mt-1"
        />
        <span>Accept only text copied inside the sitting</span>
      </label>

      <Button type="submit" loading={pending}>
        {!pending && <Save className="h-4 w-4" aria-hidden />}
        Save the terms
      </Button>
    </form>
  );
}

// ── A multiple-choice question in place ────────────────────────────────

export function EditMcqForm({
  mcq,
}: {
  mcq: {
    id: string;
    position: number;
    points: number;
    stem: string;
    options: string[];
    correctIndex: number;
    explanation: string | null;
  };
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const id = (name: string) => `mcq-${mcq.id}-${name}`;

  return (
    <form
      aria-label={`Edit question ${mcq.position}`}
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await updateAssessmentMcq({
            assessmentMcqId: mcq.id,
            stem: String(data.get("stem") ?? ""),
            options: String(data.get("options") ?? ""),
            answer: String(data.get("answer") ?? ""),
            points: String(data.get("points") ?? ""),
            explanation: String(data.get("explanation") ?? "") || null,
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(`Question ${result.data.position} saved.`, "success");
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <Field label="Question" htmlFor={id("stem")}>
        <Textarea id={id("stem")} name="stem" rows={3} required defaultValue={mcq.stem} />
      </Field>
      <Field label="Options, one per line" htmlFor={id("options")}>
        <Textarea
          id={id("options")}
          name="options"
          rows={Math.max(3, mcq.options.length)}
          required
          spellCheck={false}
          defaultValue={mcq.options.join("\n")}
        />
      </Field>
      <Field label="Author's note (optional)" htmlFor={id("explanation")} hint="Staff only: shown beside this question on each script.">
        <Textarea id={id("explanation")} name="explanation" rows={2} defaultValue={mcq.explanation ?? ""} />
      </Field>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Answer (line number)" htmlFor={id("answer")} className="w-40">
          <Input id={id("answer")} name="answer" inputMode="numeric" required defaultValue={String(mcq.correctIndex + 1)} />
        </Field>
        <Field label="Marks" htmlFor={id("points")} className="w-24">
          <Input id={id("points")} name="points" inputMode="numeric" required defaultValue={String(mcq.points)} />
        </Field>
        <Button type="submit" size="sm" loading={pending}>
          {!pending && <Save className="h-4 w-4" aria-hidden />}
          Save question
        </Button>
      </div>
    </form>
  );
}

// ── A coding question's marks ──────────────────────────────────────────

export function QuestionPointsForm({
  assessmentProblemId,
  position,
  points,
  inSet,
}: {
  assessmentProblemId: string;
  position: number;
  points: number;
  inSet: boolean;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [value, setValue] = useState(String(points));
  const [pending, start] = useTransition();
  const fieldId = `points-${assessmentProblemId}`;

  return (
    <form
      aria-label={`Marks for question ${position}`}
      className="flex items-center gap-1.5"
      action={() =>
        start(async () => {
          const result = await setQuestionPoints({ assessmentProblemId, points: value });
          if (!result.ok) {
            toast(result.error, "error");
            setValue(String(points));
            return;
          }
          toast(
            result.data.questions > 1
              ? `Every question of the set is now worth ${result.data.points}.`
              : `Question ${result.data.position} is now worth ${result.data.points}.`,
            "success",
          );
          router.refresh();
        })
      }
    >
      <label htmlFor={fieldId} className="sr-only">
        Marks for question {position}
        {inSet ? " (and the rest of its set)" : ""}
      </label>
      <input
        id={fieldId}
        inputMode="numeric"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        className="w-16 rounded-lg border border-border bg-surface px-2 py-1 text-sm tabular-nums text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      />
      {value.trim() !== String(points) ? (
        <Button type="submit" size="sm" variant="outline" loading={pending}>
          Save
        </Button>
      ) : null}
    </form>
  );
}

// ── Random sets ────────────────────────────────────────────────────────

/**
 * Gather coding questions into a random set: "give each candidate n of
 * these, never one twice". The set keeps the n lowest numbers ticked; the
 * other problems ticked become problems those numbers draw from.
 */
export function MakeRandomSetForm({
  assessmentId,
  questions,
}: {
  assessmentId: string;
  questions: Array<{ id: string; position: number; label: string; problems: number; points: number }>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);
  const [pending, start] = useTransition();

  const chosen = questions.filter((question) => ticked.includes(question.id));
  const problems = chosen.reduce((sum, question) => sum + question.problems, 0);

  if (questions.length < 2) {
    return (
      <p className="text-sm text-text-secondary">
        Add at least two coding questions first. A set is made from questions already on the paper.
      </p>
    );
  }

  return (
    <form
      aria-label="Make a random set"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await makeRandomSet({
            assessmentId,
            questionIds: ticked,
            count: String(data.get("setCount") ?? ""),
            points: String(data.get("setPoints") ?? ""),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(
            `Each candidate now gets ${result.data.count} of ${result.data.problems} problems, at questions ${result.data.positions.join(", ")}.`,
            "success",
          );
          setTicked([]);
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <fieldset>
        <legend className="mb-2 text-sm font-medium text-text">The questions to draw from</legend>
        <div className="grid gap-1.5 sm:grid-cols-2">
          {questions.map((question) => (
            <label key={question.id} className="flex items-start gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={ticked.includes(question.id)}
                onChange={(event) =>
                  setTicked((now) =>
                    event.target.checked ? [...now, question.id] : now.filter((id) => id !== question.id),
                  )
                }
                className="mt-1"
              />
              <span>
                <span className="tabular-nums">Q{question.position}</span> {question.label}
                {question.problems > 1 ? (
                  <span className="text-xs text-text-secondary"> (pool of {question.problems})</span>
                ) : null}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Each candidate gets" htmlFor="setCount" className="w-40">
          <Input id="setCount" name="setCount" inputMode="numeric" required placeholder="2" />
        </Field>
        <Field label="Marks each" htmlFor="setPoints" className="w-28">
          <Input
            id="setPoints"
            name="setPoints"
            inputMode="numeric"
            required
            defaultValue={String(chosen[0]?.points ?? questions[0]?.points ?? 100)}
            key={chosen[0]?.id ?? "none"}
          />
        </Field>
        <Button type="submit" loading={pending} disabled={chosen.length < 2}>
          {!pending && <Layers className="h-4 w-4" aria-hidden />}
          Make the set
        </Button>
      </div>
      <p className="text-xs text-text-secondary">
        {chosen.length < 2
          ? "Tick two or more questions."
          : `${problems} problems ticked. The set keeps the lowest question numbers, one per problem a candidate is given; candidates who start one after the other get different problems while there are enough to go round.`}
      </p>
    </form>
  );
}

export function SplitRandomSetButton({ assessmentProblemId }: { assessmentProblemId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      type="button"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await splitRandomSet({ assessmentProblemId });
          toast(
            result.ok
              ? `The set is split: its ${result.data.questions} questions are ordinary pools again.`
              : result.error,
            result.ok ? "success" : "error",
          );
          router.refresh();
        })
      }
    >
      {!pending && <Split className="h-4 w-4" aria-hidden />}
      Split the set
    </Button>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Copy, DoorClosed, Plus, Save, Send, Shuffle, Trash2, Undo2 } from "lucide-react";
import { Button, Dialog, DifficultyBadge, Field, Input, Select, Textarea } from "@recx/design";
import { APTITUDE_AREAS, APTITUDE_AREA_LABEL, APTITUDE_TOPICS, APTITUDE_TOPIC_LABEL, type AptitudeArea, type AptitudeTopic } from "@recx/shared";
import { APTITUDE_QUIZ_LIMITS, type AptitudeQuizReveal, type AptitudeQuizStatus } from "@recx/shared/aptitude-quiz";
import {
  addAptitudeQuizDraw,
  addQuestionCodesToAptitudeQuiz,
  createAptitudeQuiz,
  deleteAptitudeQuiz,
  duplicateAptitudeQuiz,
  moveAptitudeQuizQuestion,
  removeAptitudeQuizDraw,
  removeQuestionFromAptitudeQuiz,
  resetAptitudeQuizAttempts,
  setAptitudeQuizAudience,
  setAptitudeQuizStatus,
  updateAptitudeQuiz,
} from "@/server/actions/admin-aptitude-quizzes";
import { AudienceEditor, type AudienceFormValue } from "@/components/admin/assessments/audience-form";
import { campusInputToIso } from "@/components/admin/assessments/campus-time";
import { FormProblem } from "@/components/admin/courses/course-forms";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { ReasonDialog } from "@/components/admin/reason-dialog";

/** The forms of one aptitude quiz (December 2026). Every one calls an action that checks again. */

export function CreateQuizForm() {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState("");
  return (
    <form
      aria-label="New quiz"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createAptitudeQuiz({ title }), {
          success: "Quiz created as a draft.",
          refresh: false,
          onSuccess: (data) => router.push(`/admin/aptitude/quizzes/${data.id}`),
        });
      }}
    >
      <FormProblem error={error} />
      <div className="flex flex-wrap items-end gap-3">
        <Field label="New quiz" htmlFor="quiz-title" className="min-w-[16rem] flex-1">
          <Input id="quiz-title" value={title} maxLength={APTITUDE_QUIZ_LIMITS.titleMax} placeholder="Percentages and ratios, week 1" onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Button type="submit" disabled={pending || title.trim().length < 3}>
          <Plus className="h-4 w-4" aria-hidden /> {pending ? "Creating…" : "Create quiz"}
        </Button>
      </div>
    </form>
  );
}

export function QuizStatusActions({
  quizId,
  status,
  attempts,
  ready,
  running,
}: {
  quizId: string;
  status: AptitudeQuizStatus;
  attempts: number;
  ready: boolean;
  /** Whether students may be in it right now. */
  running: boolean;
}) {
  const router = useRouter();
  const { run, pending } = useActionRunner();
  const [asking, setAsking] = useState<"close" | "delete" | null>(null);
  const to = (next: AptitudeQuizStatus, success: string) => run(() => setAptitudeQuizStatus({ quizId, status: next }), { success, onSuccess: () => setAsking(null) });

  return (
    <>
      {status === "DRAFT" ? (
        <Button size="sm" disabled={pending || !ready} onClick={() => to("PUBLISHED", "Published. Students see it now.")}>
          <Send className="h-4 w-4" aria-hidden /> Publish
        </Button>
      ) : null}
      {status === "PUBLISHED" ? (
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => setAsking("close")}>
          <DoorClosed className="h-4 w-4" aria-hidden /> Close now
        </Button>
      ) : null}
      {status === "CLOSED" ? (
        <Button size="sm" disabled={pending} onClick={() => to("PUBLISHED", "Reopened.")}>
          <Undo2 className="h-4 w-4" aria-hidden /> Reopen
        </Button>
      ) : null}
      {status !== "DRAFT" && attempts === 0 ? (
        <Button size="sm" variant="secondary" disabled={pending} onClick={() => to("DRAFT", "Back to draft. Students no longer see it.")}>
          <Undo2 className="h-4 w-4" aria-hidden /> Back to draft
        </Button>
      ) : null}
      <Button
        size="sm"
        variant="secondary"
        disabled={pending}
        onClick={() =>
          run(() => duplicateAptitudeQuiz({ quizId }), {
            success: "Copied to a new draft.",
            refresh: false,
            onSuccess: (data) => router.push(`/admin/aptitude/quizzes/${data.id}`),
          })
        }
      >
        <Copy className="h-4 w-4" aria-hidden /> Duplicate
      </Button>
      {attempts === 0 ? (
        <Button size="sm" variant="ghost" disabled={pending} onClick={() => setAsking("delete")}>
          <Trash2 className="h-4 w-4" aria-hidden /> Delete
        </Button>
      ) : null}

      <Dialog open={asking === "close"} onClose={() => setAsking(null)} title="Close this quiz now?">
        <p className="text-sm text-text-secondary">
          Nobody can start it any more{running ? ", and every attempt still running is handed in with the answers saved so far" : ""}. You can reopen it later; attempts already
          handed in stay as they are.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" disabled={pending} onClick={() => setAsking(null)}>
            Keep it open
          </Button>
          <Button disabled={pending} onClick={() => to("CLOSED", "Closed.")}>
            Close the quiz
          </Button>
        </div>
      </Dialog>
      <Dialog open={asking === "delete"} onClose={() => setAsking(null)} title="Delete this quiz?">
        <p className="text-sm text-text-secondary">Nobody has taken it. Its questions stay in the bank; its settings and list of questions cannot be brought back.</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="secondary" disabled={pending} onClick={() => setAsking(null)}>
            Keep it
          </Button>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() =>
              run(() => deleteAptitudeQuiz({ quizId }), { success: "Quiz deleted.", refresh: false, onSuccess: () => router.push("/admin/aptitude/quizzes") })
            }
          >
            Delete the quiz
          </Button>
        </div>
      </Dialog>
    </>
  );
}

export interface QuizSettingsValue {
  title: string;
  instructions: string;
  /** datetime-local values, campus time; "" = none. */
  opensAt: string;
  closesAt: string;
  timeLimitMinutes: string;
  maxAttempts: string;
  passPercent: string;
  marksPerCorrect: string;
  negativePercent: string;
  shuffleQuestions: boolean;
  shuffleOptions: boolean;
  showMarks: AptitudeQuizReveal;
  showAnswers: AptitudeQuizReveal;
  restricted: boolean;
  maxLeaves: string;
  accessCode: string;
}

const REVEALS: ReadonlyArray<{ value: AptitudeQuizReveal; label: string }> = [
  { value: "AFTER_SUBMIT", label: "As soon as they hand in" },
  { value: "AFTER_CLOSE", label: "Once the quiz has closed" },
  { value: "NEVER", label: "Never" },
];
const LATER: Record<AptitudeQuizReveal, number> = { AFTER_SUBMIT: 0, AFTER_CLOSE: 1, NEVER: 2 };
const orNull = (raw: string) => (raw.trim() === "" ? null : Number(raw));
/** No 0/O, 1/I/L: these are read out in a room. */
const CODE_LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const makeCode = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), (n) => CODE_LETTERS[n % CODE_LETTERS.length]).join("");

export function QuizSettingsForm({ quizId, initial, marksFixed }: { quizId: string; initial: QuizSettingsValue; marksFixed: boolean }) {
  const { run, pending, error } = useActionRunner();
  const [v, setV] = useState(initial);
  const set = (patch: Partial<QuizSettingsValue>) => setV((current) => ({ ...current, ...patch }));
  const number = (key: "timeLimitMinutes" | "maxAttempts" | "passPercent" | "marksPerCorrect" | "negativePercent" | "maxLeaves", label: string, hint: string, disabled = false) => (
    <Field label={label} htmlFor={`quiz-${key}`} hint={hint}>
      <Input
        id={`quiz-${key}`}
        inputMode="decimal"
        value={v[key]}
        disabled={disabled}
        onChange={(e) => set({ [key]: e.target.value.replace(/[^\d.]/g, "").slice(0, 6) })}
      />
    </Field>
  );
  const tick = (key: "shuffleQuestions" | "shuffleOptions", label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" className="h-4 w-4 accent-primary" checked={v[key]} onChange={(e) => set({ [key]: e.target.checked })} />
      {label}
    </label>
  );

  return (
    <form
      aria-label="Quiz settings"
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () =>
            updateAptitudeQuiz({
              quizId,
              settings: {
                title: v.title,
                instructions: v.instructions,
                opensAt: v.opensAt === "" ? null : (campusInputToIso(v.opensAt) as unknown as Date),
                closesAt: v.closesAt === "" ? null : (campusInputToIso(v.closesAt) as unknown as Date),
                timeLimitMinutes: orNull(v.timeLimitMinutes),
                maxAttempts: orNull(v.maxAttempts),
                passPercent: Number(v.passPercent || 0),
                marksPerCorrect: Number(v.marksPerCorrect || 0),
                negativePercent: Number(v.negativePercent || 0),
                shuffleQuestions: v.shuffleQuestions,
                shuffleOptions: v.shuffleOptions,
                showMarks: v.showMarks,
                showAnswers: v.showAnswers,
                restricted: v.restricted,
                maxLeaves: v.restricted ? orNull(v.maxLeaves) : null,
                accessCode: v.accessCode.trim() === "" ? null : v.accessCode,
              },
            }),
          { success: "Settings saved." },
        );
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor="quiz-settings-title">
        <Input id="quiz-settings-title" value={v.title} maxLength={APTITUDE_QUIZ_LIMITS.titleMax} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      <Field label="Instructions (optional)" htmlFor="quiz-instructions" hint="Students read these before they start. The marks, time and rules are listed for them already.">
        <Textarea id="quiz-instructions" rows={3} value={v.instructions} maxLength={APTITUDE_QUIZ_LIMITS.instructionsMax} onChange={(e) => set({ instructions: e.target.value })} />
      </Field>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">When</legend>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Opens (IST)" htmlFor="quiz-opens" hint="Empty: when published.">
            <Input id="quiz-opens" type="datetime-local" value={v.opensAt} onChange={(e) => set({ opensAt: e.target.value })} />
          </Field>
          <Field label="Closes (IST)" htmlFor="quiz-closes" hint="Empty: until you close it.">
            <Input id="quiz-closes" type="datetime-local" value={v.closesAt} onChange={(e) => set({ closesAt: e.target.value })} />
          </Field>
          {number("timeLimitMinutes", "Time limit (minutes)", "Empty: untimed. Approved extra time is added.")}
          {number("maxAttempts", "Attempts", "Empty: unlimited.")}
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">Marks</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {number("marksPerCorrect", "Marks for a right answer", marksFixed ? "Fixed: students have started." : "For every question.", marksFixed)}
          {number("negativePercent", "Lost for a wrong answer (%)", marksFixed ? "Fixed: students have started." : "Of a question's marks. 25 is a quarter; 0 is none.", marksFixed)}
          {number("passPercent", "Pass mark (%)", "Shown as passed or not passed.")}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Students see their marks" htmlFor="quiz-show-marks">
            <Select
              id="quiz-show-marks"
              value={v.showMarks}
              onChange={(e) => {
                const showMarks = e.target.value as AptitudeQuizReveal;
                set({ showMarks, showAnswers: LATER[v.showAnswers] < LATER[showMarks] ? showMarks : v.showAnswers });
              }}
            >
              {REVEALS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Students see the worked answers" htmlFor="quiz-show-answers" hint="With more than one attempt, not before their last.">
            <Select id="quiz-show-answers" value={v.showAnswers} onChange={(e) => set({ showAnswers: e.target.value as AptitudeQuizReveal })}>
              {REVEALS.filter((r) => LATER[r.value] >= LATER[v.showMarks]).map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="space-y-2">
          {tick("shuffleQuestions", "Shuffle the questions for each student")}
          {tick("shuffleOptions", "Shuffle the options for each student")}
        </div>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="mb-2 text-sm font-semibold">Restricted mode and access</legend>
        <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-subtle">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-primary" checked={v.restricted} onChange={(e) => set({ restricted: e.target.checked })} />
          <span>
            <span className="block font-medium text-text">Restricted mode</span>
            <span className="mt-0.5 block text-text-secondary">
              Full screen, with copy, paste and the right-click menu turned off. Each time a student leaves is counted and shown in the
              results. It needs a computer browser, and it cannot stop a second device.
            </span>
          </span>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {v.restricted ? number("maxLeaves", "Times a student may leave", "The next one hands the quiz in. Empty: only counted. Students whose approved accommodation excuses it are never counted.") : null}
          <Field label="Code to start (optional)" htmlFor="quiz-code" hint="4 to 12 letters and digits. Read it out in the room; without it nobody can start.">
            <div className="flex gap-2">
              <Input id="quiz-code" value={v.accessCode} maxLength={12} autoComplete="off" className="font-mono uppercase tracking-widest" onChange={(e) => set({ accessCode: e.target.value.toUpperCase() })} />
              <Button type="button" variant="secondary" className="shrink-0 whitespace-nowrap" onClick={() => set({ accessCode: makeCode() })}>
                <Shuffle className="h-4 w-4" aria-hidden /> Make one
              </Button>
            </div>
          </Field>
        </div>
      </fieldset>

      <Button type="submit" disabled={pending}>
        <Save className="h-4 w-4" aria-hidden /> {pending ? "Saving…" : "Save settings"}
      </Button>
    </form>
  );
}

export interface QuizQuestionRow {
  readonly id: string;
  readonly code: string;
  readonly topic: string;
  readonly difficulty: "EASY" | "MEDIUM" | "HARD";
  readonly status: string;
  readonly quizOnly: boolean;
  readonly stem: string;
}

export function QuizQuestionList({ quizId, questions, editable }: { quizId: string; questions: readonly QuizQuestionRow[]; editable: boolean }) {
  const { run, pending, error } = useActionRunner();
  return (
    <div className="space-y-3">
      <FormProblem error={error} />
      <ol className="divide-y divide-border rounded-xl border border-border">
        {questions.map((q, i) => (
          <li key={q.id} className="flex items-start gap-3 p-3">
            <span className="w-6 shrink-0 text-right text-sm tabular-nums text-muted">{i + 1}</span>
            <div className="min-w-0 flex-1 space-y-1">
              <p className="break-words text-sm">{q.stem}</p>
              <p className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                <a href={`/admin/aptitude/${q.id}`} className="font-medium text-primary underline">
                  {q.code}
                </a>
                <span>{q.topic}</span>
                <DifficultyBadge difficulty={q.difficulty} />
                {q.quizOnly ? <span>quizzes only</span> : null}
                {q.status !== "PUBLISHED" ? <span className="font-medium text-warning">{q.status.toLowerCase().replace("_", " ")}, so students cannot see it</span> : null}
              </p>
            </div>
            {editable ? (
              <div className="flex shrink-0">
                <Button size="sm" variant="ghost" aria-label={`Move ${q.code} up`} disabled={pending || i === 0} onClick={() => run(() => moveAptitudeQuizQuestion({ quizId, questionId: q.id, by: -1 }))}>
                  <ArrowUp className="h-4 w-4" aria-hidden />
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Move ${q.code} down`} disabled={pending || i === questions.length - 1} onClick={() => run(() => moveAptitudeQuizQuestion({ quizId, questionId: q.id, by: 1 }))}>
                  <ArrowDown className="h-4 w-4" aria-hidden />
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Remove ${q.code}`} disabled={pending} onClick={() => run(() => removeQuestionFromAptitudeQuiz({ quizId, questionId: q.id }), { success: "Removed." })}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ol>
    </div>
  );
}

export function AddQuestionCodesForm({ quizId }: { quizId: string }) {
  const { run, pending, error } = useActionRunner();
  const [codes, setCodes] = useState("");
  const [refused, setRefused] = useState<ReadonlyArray<{ id: string; message: string }>>([]);
  return (
    <form
      aria-label="Add questions by code"
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addQuestionCodesToAptitudeQuiz({ quizId, codes }), {
          success: (d) => `${d.done} added.`,
          onSuccess: (d) => {
            setRefused(d.failed);
            setCodes(d.failed.map((f) => f.id).join(" "));
          },
        });
      }}
    >
      <FormProblem error={error} />
      <Field label="Add by code" htmlFor="quiz-codes" hint="Question codes from the bank, separated by spaces or commas.">
        <Textarea id="quiz-codes" rows={2} className="min-h-0 font-mono" value={codes} onChange={(e) => setCodes(e.target.value)} />
      </Field>
      {refused.length > 0 ? (
        <ul className="text-sm text-warning">
          {refused.map((f) => (
            <li key={f.id}>
              {f.id}: {f.message}
            </li>
          ))}
        </ul>
      ) : null}
      <Button type="submit" size="sm" variant="secondary" disabled={pending || codes.trim() === ""}>
        <Plus className="h-4 w-4" aria-hidden /> Add
      </Button>
    </form>
  );
}

export function QuizDraws({
  quizId,
  draws,
  editable,
}: {
  quizId: string;
  draws: ReadonlyArray<{ readonly id: string; readonly label: string; readonly pool: number }>;
  editable: boolean;
}) {
  const { run, pending, error } = useActionRunner();
  const [from, setFrom] = useState("");
  const [difficulty, setDifficulty] = useState("");
  const [count, setCount] = useState("5");
  const [quizOnlyPool, setQuizOnlyPool] = useState(false);
  return (
    <div className="space-y-3">
      <FormProblem error={error} />
      {draws.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {draws.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <span>
                {d.label} <span className="text-xs text-text-secondary">({d.pool} to choose from)</span>
              </span>
              {editable ? (
                <Button size="sm" variant="ghost" aria-label={`Remove: ${d.label}`} disabled={pending} onClick={() => run(() => removeAptitudeQuizDraw({ quizId, drawId: d.id }), { success: "Removed." })}>
                  <Trash2 className="h-4 w-4" aria-hidden />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {editable ? (
        <form
          aria-label="Add a random draw"
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const [kind, value] = from.split(":");
            run(
              () =>
                addAptitudeQuizDraw({
                  quizId,
                  draw: {
                    area: kind === "area" ? (value as AptitudeArea) : null,
                    topic: kind === "topic" ? (value as AptitudeTopic) : null,
                    difficulty: difficulty === "" ? null : (difficulty as "EASY"),
                    quizOnlyPool,
                    count: Number(count || 0),
                  },
                }),
              { success: "Added." },
            );
          }}
        >
          <div className="grid gap-3 sm:grid-cols-[6rem_minmax(0,1fr)_10rem_auto] sm:items-end">
            <Field label="How many" htmlFor="draw-count">
              <Input id="draw-count" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value.replace(/\D/g, "").slice(0, 3))} />
            </Field>
            <Field label="From" htmlFor="draw-from">
              <Select id="draw-from" value={from} onChange={(e) => setFrom(e.target.value)}>
                <option value="">Any topic</option>
                <optgroup label="A whole area">
                  {APTITUDE_AREAS.map((a) => (
                    <option key={a} value={`area:${a}`}>
                      {APTITUDE_AREA_LABEL[a]}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="One topic">
                  {APTITUDE_TOPICS.map((t) => (
                    <option key={t} value={`topic:${t}`}>
                      {APTITUDE_TOPIC_LABEL[t]}
                    </option>
                  ))}
                </optgroup>
              </Select>
            </Field>
            <Field label="Level" htmlFor="draw-level">
              <Select id="draw-level" value={difficulty} onChange={(e) => setDifficulty(e.target.value)}>
                <option value="">Any level</option>
                <option value="EASY">Easy</option>
                <option value="MEDIUM">Medium</option>
                <option value="HARD">Hard</option>
              </Select>
            </Field>
            <Button type="submit" variant="secondary" disabled={pending || Number(count) < 1}>
              <Plus className="h-4 w-4" aria-hidden /> Add draw
            </Button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="h-4 w-4 accent-primary" checked={quizOnlyPool} onChange={(e) => setQuizOnlyPool(e.target.checked)} />
            Only questions kept for quizzes
          </label>
        </form>
      ) : null}
    </div>
  );
}

export function QuizAudienceForm({ quizId, initial, cohorts }: { quizId: string; initial: AudienceFormValue; cohorts: ReadonlyArray<{ id: string; name: string }> }) {
  return (
    <AudienceEditor
      initial={initial}
      cohorts={cohorts}
      legend="Who may take it"
      saveLabel="Save who takes it"
      note="A change reaches students who start from now on. Somebody already taking it can finish."
      onSave={(value) => setAptitudeQuizAudience({ quizId, ...value })}
    />
  );
}

export function ResetAttemptsButton({ quizId, userId, name }: { quizId: string; userId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        Reset<span className="sr-only"> the attempts of {name}</span>
      </Button>
      <ReasonDialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Reset ${name}'s attempts?`}
        description="Every attempt this student has made at this quiz is removed, with its answers and marks, so they can take it again. This cannot be undone. The audit log keeps the marks they had."
        confirmLabel="Reset attempts"
        danger
        onConfirm={async (reason) => {
          const result = await resetAptitudeQuizAttempts({ quizId, userId, reason });
          if (result.ok) router.refresh();
          return result;
        }}
      />
    </>
  );
}

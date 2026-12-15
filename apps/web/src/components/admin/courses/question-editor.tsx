"use client";

import { useState } from "react";
import { ArrowDown, ArrowUp, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { Button, Field, Input, Textarea } from "@recx/design";
import { COURSE_LIMITS } from "@recx/shared/courses";
import {
  addCourseQuizQuestion,
  deleteCourseQuizQuestion,
  moveCourseQuizQuestion,
  updateCourseQuizQuestion,
} from "@/server/actions/admin-courses";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { FormProblem } from "@/components/admin/courses/course-forms";

/**
 * The MCQ editor of a course quiz (December 2026). One question at a time:
 * a stem, two to eight options, one or more marked correct (more than one
 * makes it "choose all that apply", marked right only when exactly those
 * are chosen), points and an optional explanation.
 */

export interface QuestionValue {
  stem: string;
  options: string[];
  correct: number[];
  points: number;
  explanation: string;
}

const BLANK: QuestionValue = { stem: "", options: ["", "", "", ""], correct: [], points: 1, explanation: "" };

function QuestionFields({ idPrefix, value, onChange }: { idPrefix: string; value: QuestionValue; onChange: (v: QuestionValue) => void }) {
  const set = (patch: Partial<QuestionValue>) => onChange({ ...value, ...patch });
  const toggle = (i: number) =>
    set({ correct: value.correct.includes(i) ? value.correct.filter((c) => c !== i) : [...value.correct, i].sort((a, b) => a - b) });
  const removeOption = (i: number) =>
    set({
      options: value.options.filter((_, j) => j !== i),
      correct: value.correct.filter((c) => c !== i).map((c) => (c > i ? c - 1 : c)),
    });
  return (
    <div className="space-y-3">
      <Field label="Question" htmlFor={`${idPrefix}-stem`}>
        <Textarea id={`${idPrefix}-stem`} rows={3} value={value.stem} maxLength={COURSE_LIMITS.stemMax} onChange={(e) => set({ stem: e.target.value })} />
      </Field>
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Options — tick every correct one</legend>
        {value.options.map((option, i) => (
          <div key={i} className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={`Option ${i + 1} is correct`}
              checked={value.correct.includes(i)}
              onChange={() => toggle(i)}
              className="h-4 w-4 shrink-0 accent-primary"
            />
            <Input
              aria-label={`Option ${i + 1}`}
              value={option}
              maxLength={COURSE_LIMITS.optionMax}
              onChange={(e) => set({ options: value.options.map((o, j) => (j === i ? e.target.value : o)) })}
            />
            <Button
              type="button"
              size="icon"
              variant="ghost"
              disabled={value.options.length <= COURSE_LIMITS.optionsMin}
              onClick={() => removeOption(i)}
            >
              <X className="h-4 w-4" aria-hidden />
              <span className="sr-only">Remove option {i + 1}</span>
            </Button>
          </div>
        ))}
        {value.options.length < COURSE_LIMITS.optionsMax ? (
          <Button type="button" size="sm" variant="ghost" onClick={() => set({ options: [...value.options, ""] })}>
            <Plus className="h-3.5 w-3.5" aria-hidden /> Add option
          </Button>
        ) : null}
        <p className="text-xs text-text-secondary">
          Empty options are left out. {value.correct.length > 1 ? "More than one is ticked: students are asked to choose all that apply." : null}
        </p>
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
        <Field label="Points" htmlFor={`${idPrefix}-points`}>
          <Input
            id={`${idPrefix}-points`}
            inputMode="numeric"
            value={String(value.points)}
            onChange={(e) => set({ points: Number(e.target.value.replace(/[^\d]/g, "").slice(0, 3) || "0") })}
          />
        </Field>
        <Field label="Explanation (optional)" htmlFor={`${idPrefix}-explanation`} hint="Shown with the answer when the quiz reveals it.">
          <Textarea
            id={`${idPrefix}-explanation`}
            rows={2}
            value={value.explanation}
            maxLength={COURSE_LIMITS.explanationMax}
            onChange={(e) => set({ explanation: e.target.value })}
          />
        </Field>
      </div>
    </div>
  );
}

export function AddQuestionForm({ itemId }: { itemId: string }) {
  const { run, pending, error } = useActionRunner();
  const [value, setValue] = useState<QuestionValue>(BLANK);
  return (
    <form
      aria-label="Add a question"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCourseQuizQuestion({ itemId, ...value }), { success: "Question added.", onSuccess: () => setValue(BLANK) });
      }}
    >
      <FormProblem error={error} />
      <QuestionFields idPrefix="newQuestion" value={value} onChange={setValue} />
      <Button type="submit" disabled={pending || value.stem.trim() === "" || value.correct.length === 0}>
        <Plus className="h-4 w-4" aria-hidden /> Add question
      </Button>
    </form>
  );
}

export function QuestionRow(props: {
  id: string;
  index: number;
  first: boolean;
  last: boolean;
  value: QuestionValue;
  stats: { answered: number; right: number };
}) {
  const { run, pending, error } = useActionRunner();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<QuestionValue>(props.value);
  const [confirming, setConfirming] = useState(false);
  const rate = props.stats.answered > 0 ? Math.round((props.stats.right / props.stats.answered) * 100) : null;

  return (
    <li className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 flex-1 whitespace-pre-wrap text-sm font-medium">
          {props.index + 1}. {props.value.stem}
        </p>
        <div className="flex flex-wrap items-center gap-1">
          <span className="mr-2 text-xs text-muted">
            {props.value.points} {props.value.points === 1 ? "pt" : "pts"}
            {rate !== null ? ` · ${rate}% right of ${props.stats.answered}` : " · not answered yet"}
          </span>
          <Button type="button" size="sm" variant="ghost" disabled={pending || props.first} onClick={() => run(() => moveCourseQuizQuestion({ questionId: props.id, direction: "up" }))}>
            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
            <span className="sr-only">Move question {props.index + 1} up</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={pending || props.last} onClick={() => run(() => moveCourseQuizQuestion({ questionId: props.id, direction: "down" }))}>
            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
            <span className="sr-only">Move question {props.index + 1} down</span>
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            <Pencil className="h-3.5 w-3.5" aria-hidden />
            <span className="sr-only">Edit question {props.index + 1}</span>
          </Button>
          {confirming ? (
            <>
              <Button type="button" size="sm" variant="danger" disabled={pending} onClick={() => run(() => deleteCourseQuizQuestion({ questionId: props.id }), { success: "Question deleted." })}>
                Delete
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
              <Trash2 className="h-3.5 w-3.5" aria-hidden />
              <span className="sr-only">Delete question {props.index + 1}</span>
            </Button>
          )}
        </div>
      </div>
      {!editing ? (
        <ul className="mt-2 space-y-1 text-sm">
          {props.value.options.map((o, i) => (
            <li key={i} className={props.value.correct.includes(i) ? "font-medium text-success" : "text-text-secondary"}>
              {props.value.correct.includes(i) ? "✓ " : "• "}
              {o}
            </li>
          ))}
        </ul>
      ) : (
        <form
          aria-label={`Edit question ${props.index + 1}`}
          className="mt-3 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            run(() => updateCourseQuizQuestion({ questionId: props.id, ...value }), {
              success: "Question saved.",
              onSuccess: () => setEditing(false),
            });
          }}
        >
          <FormProblem error={error} />
          <QuestionFields idPrefix={`q-${props.id}`} value={value} onChange={setValue} />
          <p className="text-xs text-text-secondary">Attempts already submitted keep their marks; the change counts from the next submit.</p>
          <div className="flex gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              <Save className="h-3.5 w-3.5" aria-hidden /> Save question
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setValue(props.value); setEditing(false); }}>
              Cancel
            </Button>
          </div>
        </form>
      )}
    </li>
  );
}

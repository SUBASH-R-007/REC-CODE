"use client";

import { useState } from "react";
import { Save } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { updateCourseQuiz } from "@/server/actions/admin-courses";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { FormProblem } from "@/components/admin/courses/course-forms";

/** A quiz's settings as the forms hold them ("" = none). */
export interface QuizSettingsValue {
  mode: "GRADED" | "PRACTICE";
  maxAttempts: "" | number;
  timeLimitMinutes: "" | number;
  passPercent: number;
  revealAnswers: boolean;
  shuffle: boolean;
}

export const emptyQuizSettings: QuizSettingsValue = {
  mode: "GRADED",
  maxAttempts: 1,
  timeLimitMinutes: "",
  passPercent: 50,
  revealAnswers: true,
  shuffle: true,
};

const numberOrEmpty = (raw: string): "" | number => {
  const digits = raw.replace(/[^\d]/g, "").slice(0, 3);
  return digits === "" ? "" : Number(digits);
};

export function QuizSettingsFields({
  idPrefix,
  value,
  onChange,
}: {
  idPrefix: string;
  value: QuizSettingsValue;
  onChange: (next: QuizSettingsValue) => void;
}) {
  const set = (patch: Partial<QuizSettingsValue>) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-3">
      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm font-medium">Kind</legend>
        {(
          [
            ["GRADED", "Graded", "Counts toward the course score; the best attempt counts. Answers are shown once every attempt is used."],
            ["PRACTICE", "Practice", "Unlimited tries that do not count toward the score. Answers are shown after each try."],
          ] as const
        ).map(([mode, label, hint]) => (
          <label
            key={mode}
            className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-2.5 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-subtle"
          >
            <input
              type="radio"
              name={`${idPrefix}-mode`}
              checked={value.mode === mode}
              onChange={() => set({ mode, maxAttempts: mode === "PRACTICE" ? "" : value.maxAttempts === "" ? 1 : value.maxAttempts })}
              className="mt-0.5 h-4 w-4 accent-primary"
            />
            <span>
              <span className="block font-medium text-text">{label}</span>
              <span className="mt-0.5 block text-text-secondary">{hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-3">
        {value.mode === "GRADED" ? (
          <Field label="Attempts" htmlFor={`${idPrefix}-attempts`} hint="Empty for unlimited.">
            <Input
              id={`${idPrefix}-attempts`}
              inputMode="numeric"
              value={value.maxAttempts === "" ? "" : String(value.maxAttempts)}
              onChange={(e) => set({ maxAttempts: numberOrEmpty(e.target.value) })}
            />
          </Field>
        ) : null}
        <Field label="Time limit (minutes)" htmlFor={`${idPrefix}-time`} hint="Empty for untimed.">
          <Input
            id={`${idPrefix}-time`}
            inputMode="numeric"
            value={value.timeLimitMinutes === "" ? "" : String(value.timeLimitMinutes)}
            onChange={(e) => set({ timeLimitMinutes: numberOrEmpty(e.target.value) })}
          />
        </Field>
        <Field label="Pass mark (%)" htmlFor={`${idPrefix}-pass`}>
          <Input
            id={`${idPrefix}-pass`}
            inputMode="numeric"
            value={String(value.passPercent)}
            onChange={(e) => {
              const n = numberOrEmpty(e.target.value);
              set({ passPercent: n === "" ? 0 : n });
            }}
          />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.revealAnswers} onChange={(e) => set({ revealAnswers: e.target.checked })} className="h-4 w-4 accent-primary" />
        Show the correct answers and explanations (when the rule above allows)
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={value.shuffle} onChange={(e) => set({ shuffle: e.target.checked })} className="h-4 w-4 accent-primary" />
        Shuffle the questions and their options for each attempt
      </label>
    </div>
  );
}

export function QuizSettingsForm({ itemId, initial }: { itemId: string; initial: QuizSettingsValue }) {
  const { run, pending, error } = useActionRunner();
  const [value, setValue] = useState<QuizSettingsValue>(initial);
  return (
    <form
      aria-label="Quiz settings"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateCourseQuiz({ itemId, ...value }), { success: "Quiz settings saved." });
      }}
    >
      <FormProblem error={error} />
      <QuizSettingsFields idPrefix={`quiz-${itemId}`} value={value} onChange={setValue} />
      <p className="text-xs text-text-secondary">
        Changes apply to attempts started from now on. Attempts already made keep their scores.
      </p>
      <Button type="submit" size="sm" disabled={pending}>
        <Save className="h-3.5 w-3.5" aria-hidden /> Save settings
      </Button>
    </form>
  );
}

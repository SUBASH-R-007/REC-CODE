"use client";

import { useState } from "react";
import { Badge, Card, CardBody, cn } from "@recx/design";
import { OptionList, PassagePanel } from "@/components/aptitude/question-parts";

export interface ReviewItem {
  readonly id: string;
  readonly stem: string;
  readonly passage: { readonly title: string; readonly body: string } | null;
  readonly numericUnit: string | null;
  readonly numericAnswer: string | null;
  readonly numberGiven: number | null;
  readonly options: ReadonlyArray<{ readonly text: string; readonly correct: boolean; readonly chosen: boolean }>;
  readonly state: "CORRECT" | "WRONG" | "UNANSWERED";
  readonly explanation: string;
}

const STATE = {
  CORRECT: { label: "Correct", tone: "success" },
  WRONG: { label: "Wrong", tone: "danger" },
  UNANSWERED: { label: "Blank", tone: "default" },
} as const;

const SHOW = [
  ["ALL", "All"],
  ["WRONG", "Wrong"],
  ["UNANSWERED", "Blank"],
  ["CORRECT", "Correct"],
] as const;

/** Every question of a marked attempt, with the key and the working: the student's own review, and staff's. */
export function QuizReviewList({ questions, forStaff = false }: { questions: readonly ReviewItem[]; forStaff?: boolean }) {
  const [show, setShow] = useState<(typeof SHOW)[number][0]>("ALL");
  const rows = questions.map((q, i) => ({ q, n: i + 1 })).filter(({ q }) => show === "ALL" || q.state === show);
  return (
    <div className="space-y-4">
      <div role="group" aria-label="Which questions" className="flex w-fit flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
        {SHOW.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={show === value}
            onClick={() => setShow(value)}
            className={cn("min-h-9 rounded-lg px-3 text-sm", show === value ? "bg-primary-subtle font-medium text-primary" : "text-text-secondary hover:bg-elevated")}
          >
            {label} ({value === "ALL" ? questions.length : questions.filter((q) => q.state === value).length})
          </button>
        ))}
      </div>
      {rows.length === 0 ? <p className="text-sm text-text-secondary">None.</p> : null}
      <ol className="space-y-4">
        {rows.map(({ q, n }) => (
          <li key={q.id}>
            <Card>
              <CardBody className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-semibold text-text-secondary">Question {n}</h2>
                  <Badge tone={STATE[q.state].tone}>{STATE[q.state].label}</Badge>
                </div>
                {q.passage ? (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium text-primary">Show the passage</summary>
                    <div className="mt-2">
                      <PassagePanel passage={q.passage} />
                    </div>
                  </details>
                ) : null}
                <p className="whitespace-pre-wrap break-words font-medium">{q.stem}</p>
                {q.options.length > 0 ? (
                  <OptionList
                    name={`review-${q.id}`}
                    options={q.options.map((o) => o.text)}
                    chosen={q.options.flatMap((o, i) => (o.chosen ? [i] : []))}
                    single={q.options.filter((o) => o.correct).length === 1}
                    disabled
                    forStaff={forStaff}
                    markOf={(i) => {
                      const o = q.options[i];
                      return o?.chosen ? (o.correct ? "chosen-key" : "chosen-wrong") : o?.correct ? "key" : null;
                    }}
                  />
                ) : (
                  <dl className="flex flex-wrap gap-x-8 gap-y-2 text-sm">
                    <div>
                      <dt className="text-xs text-text-secondary">Answer given</dt>
                      <dd className="font-medium">{q.numberGiven ?? "None"}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-text-secondary">Correct answer</dt>
                      <dd className="font-medium">
                        {q.numericAnswer}
                        {q.numericUnit ? ` ${q.numericUnit}` : ""}
                      </dd>
                    </div>
                  </dl>
                )}
                <div className="rounded-xl bg-elevated p-3">
                  <h3 className="mb-1 text-sm font-semibold">How it is done</h3>
                  <p className="whitespace-pre-wrap break-words text-sm">{q.explanation}</p>
                </div>
              </CardBody>
            </Card>
          </li>
        ))}
      </ol>
    </div>
  );
}

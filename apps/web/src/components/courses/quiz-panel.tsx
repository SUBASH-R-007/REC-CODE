"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Clock, XCircle } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, cn, useToast } from "@recx/design";
import { percentOf } from "@recx/shared/courses";
import { saveCourseQuizAnswers, startCourseQuiz, submitCourseQuiz } from "@/server/actions/courses";
import { clock } from "@/components/courses/use-material-heartbeat";

export interface QuizQuestionProps {
  readonly id: string;
  readonly stem: string;
  readonly points: number;
  readonly options: readonly string[];
  readonly multiple: boolean;
  readonly chosen: readonly number[];
  readonly reveal: { readonly correct: readonly number[]; readonly explanation: string; readonly right: boolean } | null;
}

export interface QuizAttemptProps {
  readonly id: string;
  readonly deadlineAt: string | null;
  readonly submittedAt: string | null;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly questions: readonly QuizQuestionProps[];
}

export interface QuizPanelProps {
  readonly itemId: string;
  readonly mode: "GRADED" | "PRACTICE";
  readonly questionCount: number;
  readonly maxAttempts: number | null;
  readonly attemptsUsed: number;
  readonly attemptsLeft: number | null;
  readonly timeLimitMinutes: number | null;
  readonly passPercent: number;
  readonly revealAnswers: boolean;
  readonly running: QuizAttemptProps | null;
  readonly overdueId: string | null;
  readonly history: ReadonlyArray<{ id: string; submittedAt: string; score: number; maxScore: number }>;
  readonly last: QuizAttemptProps | null;
  readonly preview: boolean;
  readonly locked: boolean;
}

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

/**
 * A course quiz, the student's side (December 2026). Starts or resumes an
 * attempt, saves each choice as it is made, counts down a timed attempt and
 * submits it at zero, then shows the result -- and the key, when the quiz
 * reveals it (lib/courses/quiz.ts decides when).
 */
export function QuizPanel(props: QuizPanelProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();

  const start = () =>
    startTransition(async () => {
      const result = await startCourseQuiz({ itemId: props.itemId });
      if (!result.ok) toast(result.error, "error");
      router.refresh();
    });

  const finishOverdue = () =>
    startTransition(async () => {
      if (!props.overdueId) return;
      const result = await submitCourseQuiz({ attemptId: props.overdueId, choices: {} });
      if (!result.ok) toast(result.error, "error");
      router.refresh();
    });

  if (props.running && !props.preview) return <RunningAttempt attempt={props.running} quiz={props} />;

  const canStart = !props.preview && !props.locked && props.questionCount > 0 && props.attemptsLeft !== 0 && !props.overdueId;
  const lastPercent = props.last?.maxScore ? percentOf(props.last.score ?? 0, props.last.maxScore) : null;
  const best = props.history.reduce<number | null>((b, h) => {
    const p = percentOf(h.score, h.maxScore);
    return p === null ? b : b === null ? p : Math.max(b, p);
  }, null);

  return (
    <div className="space-y-4">
      <Card>
        <CardBody className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={props.mode === "GRADED" ? "primary" : "info"}>{props.mode === "GRADED" ? "Graded" : "Practice"}</Badge>
            <span className="text-sm text-text-secondary">
              {props.questionCount} {props.questionCount === 1 ? "question" : "questions"}
              {props.timeLimitMinutes ? ` · ${props.timeLimitMinutes} min` : " · untimed"}
              {props.mode === "GRADED"
                ? props.maxAttempts === null
                  ? " · unlimited attempts, best counts"
                  : ` · ${props.maxAttempts} ${props.maxAttempts === 1 ? "attempt" : "attempts"}, best counts`
                : " · as many tries as you like"}
              {props.mode === "GRADED" ? ` · pass mark ${props.passPercent}%` : null}
            </span>
          </div>
          {props.mode === "GRADED" && props.attemptsLeft !== null && !props.preview ? (
            <p className="text-sm text-text-secondary">
              {props.attemptsLeft === 0 ? "You have used every attempt." : `${props.attemptsLeft} ${props.attemptsLeft === 1 ? "attempt" : "attempts"} left.`}
            </p>
          ) : null}
          {best !== null ? (
            <p className="text-sm">
              Best score: <span className="font-semibold tabular-nums">{best}%</span>
              {props.mode === "GRADED" ? (
                best >= props.passPercent ? (
                  <Badge tone="success" className="ml-2">Passed</Badge>
                ) : (
                  <Badge tone="warning" className="ml-2">Below pass mark</Badge>
                )
              ) : null}
            </p>
          ) : null}
          {props.preview ? <p className="text-sm text-text-secondary">Staff preview: attempts are for enrolled students.</p> : null}
          {props.locked ? <p className="text-sm text-warning">Finish the earlier topics of this course first.</p> : null}
          {props.questionCount === 0 ? <p className="text-sm text-text-secondary">This quiz has no questions yet.</p> : null}
          {props.overdueId && !props.preview ? (
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning-subtle p-3 text-sm">
              <span>Time ran out on your last attempt before it was submitted. Finish it to record what you had saved.</span>
              <Button size="sm" onClick={finishOverdue} loading={pending}>
                Finish attempt
              </Button>
            </div>
          ) : null}
          {canStart ? (
            <Button onClick={start} loading={pending}>
              {props.history.length === 0 ? "Start quiz" : "Try again"}
            </Button>
          ) : null}
        </CardBody>
      </Card>

      {props.history.length > 0 ? (
        <Card>
          <CardHeader title="Your attempts" />
          <CardBody>
            <ol className="divide-y divide-border text-sm">
              {props.history.map((h, i) => (
                <li key={h.id} className="flex items-center justify-between py-2">
                  <span className="text-text-secondary">
                    Attempt {props.history.length - i} · {DATE.format(new Date(h.submittedAt))}
                  </span>
                  <span className="font-medium tabular-nums">
                    {h.score} / {h.maxScore} ({percentOf(h.score, h.maxScore) ?? 0}%)
                  </span>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      ) : null}

      {props.last ? (
        <Card>
          <CardHeader
            title={`Last attempt: ${props.last.score ?? 0} of ${props.last.maxScore ?? 0}${lastPercent !== null ? ` (${lastPercent}%)` : ""}`}
            subtitle={
              props.last.questions.some((q) => q.reveal)
                ? "Answers and explanations are shown below."
                : props.revealAnswers
                  ? props.mode === "GRADED"
                    ? "Answers are shown once you have used every attempt."
                    : undefined
                  : "This quiz does not show its answers."
            }
          />
          <CardBody>
            <ol className="space-y-5">
              {props.last.questions.map((q, i) => (
                <QuestionView key={q.id} index={i} question={q} chosen={q.chosen} disabled onChange={() => undefined} />
              ))}
            </ol>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

function RunningAttempt({ attempt, quiz }: { attempt: QuizAttemptProps; quiz: QuizPanelProps }) {
  const router = useRouter();
  const { toast } = useToast();
  const [choices, setChoices] = useState<Record<string, number[]>>(() =>
    Object.fromEntries(attempt.questions.map((q) => [q.id, [...q.chosen]])),
  );
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [submitting, startSubmit] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const saveTimer = useRef<number | undefined>(undefined);
  const latest = useRef(choices);
  latest.current = choices;
  const submitted = useRef(false);

  const deadline = attempt.deadlineAt ? new Date(attempt.deadlineAt).getTime() : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (deadline === null) return;
    const t = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(t);
  }, [deadline]);
  const left = deadline === null ? null : Math.max(0, Math.floor((deadline - now) / 1000));

  const save = useCallback(
    (next: Record<string, number[]>) => {
      window.clearTimeout(saveTimer.current);
      setSaving("saving");
      saveTimer.current = window.setTimeout(async () => {
        const result = await saveCourseQuizAnswers({ attemptId: attempt.id, choices: next });
        setSaving(result.ok ? "saved" : "error");
        if (!result.ok) toast(result.error, "error");
      }, 700);
    },
    [attempt.id, toast],
  );

  const submit = useCallback(() => {
    if (submitted.current) return;
    submitted.current = true;
    window.clearTimeout(saveTimer.current);
    startSubmit(async () => {
      const result = await submitCourseQuiz({ attemptId: attempt.id, choices: latest.current });
      if (!result.ok) {
        toast(result.error, "error");
        submitted.current = false;
      } else {
        toast(`Submitted: ${result.data.score} of ${result.data.maxScore}.`, "success");
      }
      router.refresh();
    });
  }, [attempt.id, router, toast]);

  // Out of time: submit what is there.
  useEffect(() => {
    if (left === 0) submit();
  }, [left, submit]);

  const answered = useMemo(() => attempt.questions.filter((q) => (choices[q.id] ?? []).length > 0).length, [attempt.questions, choices]);

  const pick = (q: QuizQuestionProps, option: number) => {
    setChoices((prev) => {
      const current = prev[q.id] ?? [];
      const nextPicks = q.multiple
        ? current.includes(option)
          ? current.filter((o) => o !== option)
          : [...current, option].sort((a, b) => a - b)
        : [option];
      const next = { ...prev, [q.id]: nextPicks };
      save(next);
      return next;
    });
  };

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-surface/95 px-4 py-3 text-sm backdrop-blur">
        <span className="tabular-nums">
          Answered {answered} of {attempt.questions.length}
        </span>
        {left !== null ? (
          <span className={cn("inline-flex items-center gap-1.5 tabular-nums", left < 60 ? "font-semibold text-danger" : "text-text-secondary")}>
            <Clock className="h-4 w-4" aria-hidden /> {clock(left)} left
          </span>
        ) : null}
        <span className="text-xs text-muted" aria-live="polite">
          {saving === "saving" ? "Saving…" : saving === "saved" ? "Saved" : saving === "error" ? "Not saved" : ""}
        </span>
        <span className="ml-auto">
          {confirming ? (
            <span className="inline-flex items-center gap-2">
              <span className="text-text-secondary">
                {answered < attempt.questions.length ? `${attempt.questions.length - answered} unanswered. ` : null}Submit now?
              </span>
              <Button size="sm" onClick={submit} loading={submitting}>
                Submit
              </Button>
              <Button size="sm" variant="outline" onClick={() => setConfirming(false)} disabled={submitting}>
                Keep going
              </Button>
            </span>
          ) : (
            <Button size="sm" onClick={() => setConfirming(true)}>
              Submit {quiz.mode === "GRADED" ? "attempt" : "answers"}
            </Button>
          )}
        </span>
      </div>
      <Card>
        <CardBody>
          <ol className="space-y-6">
            {attempt.questions.map((q, i) => (
              <QuestionView
                key={q.id}
                index={i}
                question={q}
                chosen={choices[q.id] ?? []}
                disabled={submitting}
                onChange={(option) => pick(q, option)}
              />
            ))}
          </ol>
        </CardBody>
      </Card>
    </div>
  );
}

function QuestionView(props: {
  index: number;
  question: QuizQuestionProps;
  chosen: readonly number[];
  disabled: boolean;
  onChange: (option: number) => void;
}) {
  const { question: q, chosen } = props;
  const name = `q-${q.id}`;
  return (
    <li>
      <fieldset disabled={props.disabled && !q.reveal}>
        <legend className="mb-2 flex w-full items-start justify-between gap-3">
          <span className="whitespace-pre-wrap text-sm font-medium text-text">
            {props.index + 1}. {q.stem}
          </span>
          <span className="shrink-0 text-xs text-muted">
            {q.points} {q.points === 1 ? "mark" : "marks"}
            {q.multiple ? " · choose all that apply" : null}
          </span>
        </legend>
        <ul className="space-y-1.5">
          {q.options.map((option, i) => {
            const picked = chosen.includes(i);
            const correct = q.reveal?.correct.includes(i) ?? false;
            return (
              <li key={i}>
                <label
                  className={cn(
                    "flex items-start gap-2.5 rounded-lg border p-2.5 text-sm",
                    q.reveal
                      ? correct
                        ? "border-success/40 bg-success-subtle"
                        : picked
                          ? "border-danger/40 bg-danger-subtle"
                          : "border-border"
                      : "border-border has-[:checked]:border-primary has-[:checked]:bg-primary-subtle",
                  )}
                >
                  <input
                    type={q.multiple ? "checkbox" : "radio"}
                    name={name}
                    checked={picked}
                    disabled={props.disabled}
                    onChange={() => props.onChange(i)}
                    className="mt-0.5 h-4 w-4 accent-primary"
                  />
                  <span className="whitespace-pre-wrap">{option}</span>
                  {q.reveal && correct ? <CheckCircle2 className="ml-auto h-4 w-4 shrink-0 text-success" aria-label="Correct option" /> : null}
                  {q.reveal && picked && !correct ? <XCircle className="ml-auto h-4 w-4 shrink-0 text-danger" aria-label="Your choice, not correct" /> : null}
                </label>
              </li>
            );
          })}
        </ul>
        {q.reveal ? (
          <div className="mt-2 text-sm">
            <p className={q.reveal.right ? "font-medium text-success" : "font-medium text-danger"}>{q.reveal.right ? "Correct" : "Not correct"}</p>
            {q.reveal.explanation ? <p className="mt-1 whitespace-pre-wrap text-text-secondary">{q.reveal.explanation}</p> : null}
          </div>
        ) : null}
      </fieldset>
    </li>
  );
}

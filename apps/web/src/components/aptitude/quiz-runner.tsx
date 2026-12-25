"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowRight, CheckCircle2, Clock, CloudOff, Flag, Loader2 } from "lucide-react";
import { Button, Card, CardBody, Input, cn } from "@recx/design";
import type { QuizResponse } from "@recx/shared/aptitude-quiz";
import { reportAptitudeQuizLeave, saveAptitudeQuizAnswers, submitAptitudeQuiz } from "@/server/actions/aptitude-quiz";
import { clock } from "@/components/courses/use-material-heartbeat";
import { RestrictedArea } from "@/components/aptitude/restricted-area";
import { OptionList, PassagePanel, choose, optionForKey, typedNumber, useQuestionKeys } from "@/components/aptitude/question-parts";

/**
 * Taking an aptitude quiz (December 2026): one question at a time, a grid to
 * jump between them, and every choice saved as it is made.
 *
 * The clock is the server's: it sends the time now and the time the attempt
 * ends, and each save brings the end time again, so staff extending or
 * closing the quiz reaches a page already open. At zero the page hands in;
 * if it cannot, the scheduler marks what was saved.
 */

export interface RunnerQuestion {
  readonly id: string;
  readonly kind: "SINGLE_CHOICE" | "MULTI_CHOICE" | "NUMERIC_ENTRY" | "PASSAGE_GROUPED";
  readonly stem: string;
  readonly options: readonly string[];
  readonly numericUnit: string | null;
  readonly passage: { readonly title: string; readonly body: string } | null;
  readonly response: QuizResponse;
}

export interface RunnerProps {
  readonly attemptId: string;
  readonly title: string;
  readonly serverNow: string;
  readonly endsAt: string | null;
  readonly restricted: boolean;
  readonly maxLeaves: number | null;
  readonly leaves: number;
  /** False when the page was opened on an attempt already running. */
  readonly justStarted: boolean;
  readonly questions: readonly RunnerQuestion[];
}

const BLANK: QuizResponse = { picks: [], number: null, marked: false };
/** Ask the server where things stand this often, answers or not. */
const HEARTBEAT_MS = 30_000;
const RETRY_MS = 4_000;

const isAnswered = (r: QuizResponse) => r.picks.length > 0 || r.number !== null;

export function QuizRunner(props: RunnerProps) {
  const router = useRouter();
  const formId = useId();
  const { attemptId, questions, restricted, maxLeaves } = props;
  const [responses, setResponses] = useState<Record<string, QuizResponse>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, q.response])),
  );
  const [typed, setTyped] = useState<Record<string, string>>(() =>
    Object.fromEntries(questions.map((q) => [q.id, q.response.number === null ? "" : String(q.response.number)])),
  );
  const [index, setIndex] = useState(0);
  const [reviewing, setReviewing] = useState(false);
  const [saveState, setSaveState] = useState<"saved" | "saving" | "failed">("saved");
  const [handingIn, setHandingIn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leaves, setLeaves] = useState(props.leaves);
  const [endsAt, setEndsAt] = useState(props.endsAt);
  const [left, setLeft] = useState<number | null>(props.endsAt === null ? null : (Date.parse(props.endsAt) - Date.parse(props.serverNow)) / 1000);

  const root = useRef<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const latest = useRef(responses);
  const dirty = useRef(false);
  const inFlight = useRef(false);
  const finished = useRef(false);
  const skew = useRef<number | null>(null);

  const finish = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    router.refresh();
  }, [router]);

  // One save at a time, and the last one always carries everything.
  const save = useCallback(
    async (heartbeat = false) => {
      if (inFlight.current || finished.current || (!dirty.current && !heartbeat)) return;
      inFlight.current = true;
      const sending = dirty.current;
      dirty.current = false;
      if (sending) setSaveState("saving");
      let ok = false;
      try {
        const result = await saveAptitudeQuizAnswers({ attemptId, responses: sending ? latest.current : null });
        ok = result.ok;
        if (result.ok && result.data.state === "finished") finish();
        else if (result.ok && result.data.state === "saved") setEndsAt(result.data.endsAt);
      } catch {
        ok = false;
      }
      inFlight.current = false;
      if (ok) {
        if (!dirty.current) setSaveState("saved");
        else void save();
      } else if (sending) {
        dirty.current = true;
        setSaveState("failed");
      }
    },
    [attemptId, finish],
  );

  const change = useCallback(
    (id: string, patch: Partial<QuizResponse>) => {
      const next = { ...latest.current, [id]: { ...(latest.current[id] ?? BLANK), ...patch } };
      latest.current = next;
      dirty.current = true;
      setResponses(next);
      setSaveState((s) => (s === "failed" ? s : "saving"));
    },
    [],
  );

  // Save shortly after a change; retry what failed; and check in regularly.
  useEffect(() => {
    if (!dirty.current) return;
    const timer = setTimeout(() => void save(), 600);
    return () => clearTimeout(timer);
  }, [responses, save]);
  useEffect(() => {
    if (saveState !== "failed") return;
    const timer = setInterval(() => void save(), RETRY_MS);
    return () => clearInterval(timer);
  }, [save, saveState]);
  useEffect(() => {
    const timer = setInterval(() => void save(true), HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [save]);

  const handIn = useCallback(async () => {
    if (finished.current) return;
    setHandingIn(true);
    setError(null);
    try {
      const result = await submitAptitudeQuiz({ attemptId, responses: latest.current });
      if (result.ok || /already been handed in/.test(result.error)) {
        finish();
        return;
      }
      setError(result.error);
    } catch {
      setError("Could not reach the server. Your answers are kept on this page; try again.");
    }
    setHandingIn(false);
  }, [attemptId, finish]);

  // The countdown, on the server's clock. At zero, hand in, and keep trying.
  const lastTry = useRef(0);
  useEffect(() => {
    if (skew.current === null) skew.current = Date.parse(props.serverNow) - Date.now();
    if (endsAt === null) {
      setLeft(null);
      return;
    }
    const tick = () => {
      const seconds = (Date.parse(endsAt) - (Date.now() + (skew.current ?? 0))) / 1000;
      setLeft(Math.max(0, seconds));
      if (seconds <= 0 && !finished.current && Date.now() - lastTry.current > RETRY_MS) {
        lastTry.current = Date.now();
        void handIn();
      }
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [endsAt, handIn, props.serverNow]);

  // Restricted mode: say each leave to the server, which decides what it means.
  const reportLeave = useCallback(async () => {
    if (finished.current) return;
    void save();
    try {
      const result = await reportAptitudeQuizLeave({ attemptId });
      if (!result.ok) return;
      if (result.data.finished) finish();
      else setLeaves(result.data.leaves);
    } catch {
      // The cover is up either way; the count is only as good as the connection.
    }
  }, [attemptId, finish, save]);

  // Opening the page again on a running attempt means the student had left it.
  const cameBack = useRef(!props.justStarted);
  useEffect(() => {
    if (!restricted || !cameBack.current) return;
    cameBack.current = false;
    void reportLeave();
  }, [reportLeave, restricted]);

  const go = useCallback(
    (to: number) => {
      setReviewing(false);
      setIndex(Math.min(Math.max(0, to), questions.length - 1));
      requestAnimationFrame(() => heading.current?.focus());
    },
    [questions.length],
  );

  const question = questions[index];
  const response = question ? (responses[question.id] ?? BLANK) : BLANK;
  const single = question?.kind !== "MULTI_CHOICE";
  const numeric = question?.kind === "NUMERIC_ENTRY";

  const onKey = useCallback(
    (key: string) => {
      if (reviewing || handingIn || !question) return false;
      if (key === "n" || key === "arrowright") {
        if (key === "arrowright" && document.activeElement?.matches("input[type=radio]")) return false;
        go(index + 1);
        return true;
      }
      if (key === "p" || key === "arrowleft") {
        if (key === "arrowleft" && document.activeElement?.matches("input[type=radio]")) return false;
        go(index - 1);
        return true;
      }
      if (key === "m") {
        change(question.id, { marked: !response.marked });
        return true;
      }
      const option = numeric ? null : optionForKey(key, question.options.length);
      if (option === null) return false;
      change(question.id, { picks: choose(response.picks, option, single) });
      return true;
    },
    [change, go, handingIn, index, numeric, question, response, reviewing, single],
  );
  useQuestionKeys(root, onKey);

  const counts = useMemo(() => {
    const all = questions.map((q) => responses[q.id] ?? BLANK);
    const answered = all.filter(isAnswered).length;
    return { answered, blank: all.length - answered, marked: all.filter((r) => r.marked).length };
  }, [questions, responses]);

  if (!question) return null;
  const low = left !== null && left <= 60;
  const leavesLeft = maxLeaves === null ? null : maxLeaves - leaves;
  const note =
    leavesLeft === null
      ? leaves > 0
        ? `You have left ${leaves} ${leaves === 1 ? "time" : "times"}. Staff can see this.`
        : null
      : leavesLeft > 0
        ? `You may leave ${leavesLeft} more ${leavesLeft === 1 ? "time" : "times"}. After that, leaving hands the quiz in.`
        : "If you leave again, the quiz is handed in.";

  return (
    <RestrictedArea
      active={restricted}
      subject="This quiz"
      keptText="Your answers are kept, and the clock is still running."
      note={note}
      onLeave={() => void reportLeave()}
    >
      <div ref={root} className="space-y-5">
        <div className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-surface/95 px-4 py-3 backdrop-blur">
          <div className="min-w-0">
            <h1 className="truncate font-display text-lg font-semibold">{props.title}</h1>
            <p className="text-xs text-text-secondary">
              {counts.answered} of {questions.length} answered
              {counts.marked > 0 ? ` · ${counts.marked} to come back to` : ""}
            </p>
          </div>
          <div className="flex items-center gap-4">
            <span
              role="status"
              className={cn("inline-flex items-center gap-1.5 text-xs", saveState === "failed" ? "font-medium text-warning" : "text-text-secondary")}
            >
              {saveState === "saved" ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> Saved
                </>
              ) : saveState === "saving" ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> Saving
                </>
              ) : (
                <>
                  <CloudOff className="h-3.5 w-3.5" aria-hidden /> Not saved yet, trying again
                </>
              )}
            </span>
            {left !== null ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 font-mono text-base font-semibold tabular-nums",
                  low ? "bg-danger-subtle text-danger" : "bg-elevated text-text",
                )}
              >
                <Clock className="h-4 w-4" aria-hidden />
                <span className="sr-only">Time left </span>
                {clock(Math.ceil(left))}
              </span>
            ) : null}
            <Button type="button" size="sm" variant="secondary" disabled={handingIn || reviewing} onClick={() => setReviewing(true)}>
              Finish
            </Button>
          </div>
          {low ? (
            <p role="alert" className="sr-only">
              One minute left.
            </p>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="rounded-xl border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">
            {error}
          </p>
        ) : null}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="min-w-0">
            {reviewing ? (
              <Card>
                <CardBody className="space-y-4">
                  <h2 className="font-display text-lg font-semibold">Hand in this quiz?</h2>
                  <dl className="grid grid-cols-3 gap-3 text-sm">
                    {(
                      [
                        ["Answered", counts.answered],
                        ["Blank", counts.blank],
                        ["To come back to", counts.marked],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-border p-3">
                        <dt className="text-xs text-text-secondary">{label}</dt>
                        <dd className="mt-1 text-xl font-semibold">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="text-sm text-text-secondary">You cannot change your answers after handing in.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" loading={handingIn} onClick={() => void handIn()}>
                      Hand in
                    </Button>
                    <Button type="button" variant="secondary" disabled={handingIn} onClick={() => setReviewing(false)}>
                      Go back to the questions
                    </Button>
                  </div>
                </CardBody>
              </Card>
            ) : (
              <div className="space-y-5">
                {question.passage ? <PassagePanel passage={question.passage} /> : null}
                <Card>
                  <CardBody className="space-y-5">
                    <div className="flex items-center justify-between gap-3">
                      <h2 ref={heading} tabIndex={-1} className="text-sm font-semibold text-text-secondary outline-none">
                        Question {index + 1} of {questions.length}
                      </h2>
                      <button
                        type="button"
                        aria-pressed={response.marked}
                        onClick={() => change(question.id, { marked: !response.marked })}
                        className={cn(
                          "inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm",
                          response.marked ? "bg-warning-subtle font-medium text-warning" : "text-text-secondary hover:bg-elevated hover:text-text",
                        )}
                      >
                        <Flag className="h-4 w-4" aria-hidden /> {response.marked ? "Marked to come back to" : "Mark to come back to"}
                      </button>
                    </div>
                    <fieldset key={question.id} disabled={handingIn} className="space-y-4">
                      <legend className="mb-3 whitespace-pre-wrap break-words text-base font-medium">{question.stem}</legend>
                      {!numeric && !single ? <p className="text-xs text-text-secondary">Choose every option that is right.</p> : null}
                      {numeric ? (
                        <div className="max-w-xs">
                          <label htmlFor={`${formId}-number`} className="mb-1.5 block text-sm font-medium">
                            Your answer{question.numericUnit ? ` (${question.numericUnit})` : ""}
                          </label>
                          <Input
                            id={`${formId}-number`}
                            type="text"
                            inputMode="decimal"
                            autoComplete="off"
                            value={typed[question.id] ?? ""}
                            onChange={(event) => {
                              const text = event.target.value;
                              setTyped((t) => ({ ...t, [question.id]: text }));
                              change(question.id, { number: typedNumber(text) });
                            }}
                          />
                          {(typed[question.id] ?? "").trim() !== "" && response.number === null ? (
                            <p className="mt-1 text-xs text-warning">Not saved as an answer: type a number, such as 12.5</p>
                          ) : null}
                        </div>
                      ) : (
                        <OptionList
                          name={`${formId}-${question.id}`}
                          options={question.options}
                          chosen={response.picks}
                          single={single}
                          disabled={handingIn}
                          onChoose={(i) => change(question.id, { picks: choose(response.picks, i, single) })}
                        />
                      )}
                    </fieldset>
                    {!numeric && response.picks.length > 0 ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => change(question.id, { picks: [] })}>
                        Clear my answer
                      </Button>
                    ) : null}
                  </CardBody>
                </Card>
                <div className="flex items-center justify-between gap-3">
                  <Button type="button" variant="secondary" disabled={index === 0} onClick={() => go(index - 1)}>
                    <ArrowLeft className="h-4 w-4" aria-hidden /> Previous
                  </Button>
                  {index < questions.length - 1 ? (
                    <Button type="button" onClick={() => go(index + 1)}>
                      Next <ArrowRight className="h-4 w-4" aria-hidden />
                    </Button>
                  ) : (
                    <Button type="button" onClick={() => setReviewing(true)}>
                      Finish
                    </Button>
                  )}
                </div>
              </div>
            )}
          </div>

          <nav aria-label="Questions" className="h-fit space-y-3 rounded-2xl border border-border bg-surface p-4 lg:sticky lg:top-24">
            <ol className="grid grid-cols-8 gap-2 sm:grid-cols-10 lg:grid-cols-5">
              {questions.map((q, i) => {
                const r = responses[q.id] ?? BLANK;
                const answered = isAnswered(r);
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      onClick={() => go(i)}
                      aria-current={!reviewing && i === index ? "step" : undefined}
                      aria-label={`Question ${i + 1}, ${answered ? "answered" : "blank"}${r.marked ? ", marked to come back to" : ""}`}
                      className={cn(
                        "relative flex h-9 w-full items-center justify-center rounded-lg border text-sm font-medium tabular-nums",
                        answered ? "border-primary/40 bg-primary-subtle text-primary" : "border-border text-text-secondary hover:bg-elevated",
                        !reviewing && i === index && "ring-2 ring-primary",
                      )}
                    >
                      {i + 1}
                      {r.marked ? <Flag className="absolute -right-1 -top-1 h-3.5 w-3.5 fill-warning text-warning" aria-hidden /> : null}
                    </button>
                  </li>
                );
              })}
            </ol>
            <p className="text-xs text-text-secondary">Filled: answered. Flag: marked to come back to.</p>
            <p className="hidden text-xs text-muted lg:block">Keys: A to H choose, N next, P previous, M mark</p>
          </nav>
        </div>
      </div>
    </RestrictedArea>
  );
}

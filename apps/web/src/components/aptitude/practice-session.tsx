"use client";

import { useCallback, useEffect, useId, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Bookmark, BookmarkCheck, Clock } from "lucide-react";
import { Badge, Button, Card, CardBody, DifficultyBadge, Input, cn } from "@recx/design";
import type { PracticeSet } from "@recx/shared/aptitude-quiz";
import { answerPractice, getPracticeQuestion, recordPracticeQuestionServed, savePracticeQuestion } from "@/server/actions/aptitude";
import { RestrictedArea } from "@/components/aptitude/restricted-area";
import { OptionList, PassagePanel, choose, optionForKey, typedNumber, useQuestionKeys } from "@/components/aptitude/question-parts";
import { clock } from "@/components/courses/use-material-heartbeat";

/**
 * Practice (Phase 7e, reworked December 2026): one question, then its
 * working, then the next one this student has not met.
 *
 * The working is the product: it enters the page only after the answer is
 * committed, focus moves to it, and right and wrong are said in words as
 * well as in colour. The options are native inputs in a fieldset whose
 * legend is the question, and a number is typed into a text box, because a
 * spinner and locale parsing are bugs in a graded field.
 */

export interface PracticeQuestionView {
  readonly id: string;
  readonly displayCode: string;
  readonly kind: "SINGLE_CHOICE" | "MULTI_CHOICE" | "NUMERIC_ENTRY" | "PASSAGE_GROUPED";
  readonly topicLabel: string;
  readonly difficulty: "EASY" | "MEDIUM" | "HARD";
  readonly stem: string;
  readonly options: readonly string[];
  readonly numericUnit: string | null;
  readonly expectedSeconds: number;
  readonly passage: { readonly title: string; readonly body: string } | null;
  readonly saved: boolean;
  readonly metBefore: boolean;
  readonly restricted: boolean;
  readonly inSet: number;
}

type Outcome = Extract<Awaited<ReturnType<typeof answerPractice>>, { ok: true }>["data"];
type Level = "EASY" | "MEDIUM" | "HARD" | null;

const SETS: ReadonlyArray<{ value: PracticeSet; label: string }> = [
  { value: "all", label: "All" },
  { value: "new", label: "Not tried" },
  { value: "wrong", label: "Got wrong" },
  { value: "saved", label: "Saved" },
];
const LEVELS: ReadonlyArray<{ value: Level; label: string }> = [
  { value: null, label: "Any level" },
  { value: "EASY", label: "Easy" },
  { value: "MEDIUM", label: "Medium" },
  { value: "HARD", label: "Hard" },
];

const EMPTY: Record<PracticeSet, string> = {
  all: "There are no questions here at this level.",
  new: "You have tried every question here.",
  wrong: "Nothing here that you got wrong. Questions you miss are kept in this list until you get them right.",
  saved: "You have not saved any questions here. Use Save on a question to keep it.",
};

function Choices<T extends string | null>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1 rounded-xl border border-border bg-surface p-1">
      {options.map((o) => (
        <button
          key={o.label}
          type="button"
          aria-pressed={o.value === value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            "min-h-9 rounded-lg px-3 text-sm transition-colors disabled:opacity-60",
            o.value === value ? "bg-primary-subtle font-medium text-primary" : "text-text-secondary hover:bg-elevated hover:text-text",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function PracticeSession({
  topic,
  area,
  initialSet,
  initial,
  topicLabels,
}: {
  topic: string | null;
  area: string | null;
  initialSet: PracticeSet;
  initial: PracticeQuestionView | null;
  topicLabels: Readonly<Record<string, string>>;
}) {
  const router = useRouter();
  const [set, setSet] = useState<PracticeSet>(initialSet);
  const [level, setLevel] = useState<Level>(null);
  const [question, setQuestion] = useState(initial);
  const [seen, setSeen] = useState<readonly string[]>(initial ? [initial.id] : []);
  const [tally, setTally] = useState({ right: 0, answered: 0 });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(
    (nextSet: PracticeSet, nextLevel: Level, skip: readonly string[]) => {
      setError(null);
      start(async () => {
        const result = await getPracticeQuestion({
          topic: topic as never,
          area: area as never,
          difficulty: nextLevel,
          set: nextSet,
          skip: skip.slice(-500),
        });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        const q = result.data.question;
        setSet(nextSet);
        setLevel(nextLevel);
        setSeen(q ? [...skip, q.id] : skip);
        setQuestion(q ? { ...q, topicLabel: topicLabels[q.topic] ?? q.topic } : null);
      });
    },
    [area, topic, topicLabels],
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Choices label="Which questions" options={SETS} value={set} disabled={pending} onChange={(v) => load(v, level, [])} />
          <Choices label="Level" options={LEVELS} value={level} disabled={pending} onChange={(v) => load(set, v, [])} />
        </div>
        <p className="text-sm text-text-secondary" aria-live="polite">
          {tally.answered === 0 ? "Nothing answered yet" : `${tally.right} right of ${tally.answered} this session`}
        </p>
      </div>

      {error ? (
        <p role="alert" className="rounded-xl border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">
          {error}
        </p>
      ) : null}

      {question ? (
        <RestrictedArea active={question.restricted} subject="Practice in this topic" keptText="Your question is still here.">
          <PracticeCard
            key={question.id}
            question={question}
            loading={pending}
            onAnswered={(right) => {
              setTally((t) => ({ right: t.right + (right ? 1 : 0), answered: t.answered + 1 }));
              // The page's own "tried" count; what is on screen here stays.
              router.refresh();
            }}
            onNext={() => load(set, level, seen)}
          />
        </RestrictedArea>
      ) : (
        <Card>
          <CardBody className="space-y-3 py-8 text-center">
            <p className="text-sm text-text-secondary">
              {seen.length > 0 ? "You have been through every question in this list this session." : EMPTY[set]}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              {seen.length > 0 ? (
                <Button type="button" loading={pending} onClick={() => load(set, level, [])}>
                  Go round again
                </Button>
              ) : null}
              {set !== "all" || level !== null ? (
                <Button type="button" variant="secondary" disabled={pending} onClick={() => load("all", null, [])}>
                  Show all questions
                </Button>
              ) : null}
            </div>
          </CardBody>
        </Card>
      )}
    </div>
  );
}

function PracticeCard({
  question,
  loading,
  onAnswered,
  onNext,
}: {
  question: PracticeQuestionView;
  loading: boolean;
  onAnswered: (right: boolean) => void;
  onNext: () => void;
}) {
  const formId = useId();
  const root = useRef<HTMLDivElement | null>(null);
  const working = useRef<HTMLElement | null>(null);
  const seenAt = useRef(Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [chosen, setChosen] = useState<number[]>([]);
  const [typed, setTyped] = useState("");
  const [saved, setSaved] = useState(question.saved);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const numeric = question.kind === "NUMERIC_ENTRY";
  const single = question.kind !== "MULTI_CHOICE";
  const number = typedNumber(typed);
  const answerable = numeric ? number !== null : chosen.length > 0;

  useEffect(() => {
    // Served, not answered: the counters depend on the difference.
    void recordPracticeQuestionServed({ questionId: question.id });
  }, [question.id]);

  useEffect(() => {
    if (outcome) {
      working.current?.focus();
      return;
    }
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - seenAt.current) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [outcome]);

  const submit = useCallback(() => {
    if (!answerable || outcome || pending) return;
    setError(null);
    start(async () => {
      const result = await answerPractice({
        questionId: question.id,
        selectedIndexes: numeric ? [] : chosen,
        numericValue: numeric ? number : null,
        seenAtMs: 0,
        answeredAtMs: Math.min(24 * 3_600_000, Math.max(0, Date.now() - seenAt.current)),
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setOutcome(result.data);
      onAnswered(result.data.correct);
    });
  }, [answerable, chosen, number, numeric, onAnswered, outcome, pending, question.id]);

  const toggleSaved = () => {
    const next = !saved;
    setSaved(next);
    start(async () => {
      const result = await savePracticeQuestion({ questionId: question.id, saved: next });
      if (!result.ok) {
        setSaved(!next);
        setError(result.error);
      }
    });
  };

  const onKey = useCallback(
    (key: string) => {
      if (key === "n") {
        if (!loading) onNext();
        return true;
      }
      if (outcome) return false;
      if (key === "enter") {
        submit();
        return true;
      }
      const option = numeric ? null : optionForKey(key, question.options.length);
      if (option === null || pending) return false;
      setChosen((current) => choose(current, option, single));
      return true;
    },
    [loading, numeric, onNext, outcome, pending, question.options.length, single, submit],
  );
  useQuestionKeys(root, onKey);

  return (
    <div ref={root} className="space-y-5">
      {question.passage ? <PassagePanel passage={question.passage} /> : null}

      <Card>
        <CardBody className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-secondary">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-text">{question.topicLabel}</span>
              <DifficultyBadge difficulty={question.difficulty} />
              <span>{question.displayCode}</span>
              {question.metBefore ? <span>· you have met this one before</span> : null}
            </div>
            <div className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1.5 tabular-nums" title={`Aim for about ${clock(question.expectedSeconds)}`}>
                <Clock className="h-3.5 w-3.5" aria-hidden />
                <span aria-hidden>
                  {clock(elapsed)} / {clock(question.expectedSeconds)}
                </span>
                <span className="sr-only">Aim for about {question.expectedSeconds} seconds.</span>
              </span>
              <button
                type="button"
                aria-pressed={saved}
                onClick={toggleSaved}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg px-2 text-sm text-text-secondary hover:bg-elevated hover:text-text"
              >
                {saved ? <BookmarkCheck className="h-4 w-4 text-primary" aria-hidden /> : <Bookmark className="h-4 w-4" aria-hidden />}
                {saved ? "Saved" : "Save"}
              </button>
            </div>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <fieldset className="space-y-4">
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
                    value={typed}
                    disabled={pending || outcome !== null}
                    onChange={(event) => setTyped(event.target.value)}
                  />
                  {typed.trim() !== "" && number === null ? <p className="mt-1 text-xs text-warning">Type a number, such as 12.5</p> : null}
                </div>
              ) : (
                <OptionList
                  name={`${formId}-answer`}
                  options={question.options}
                  chosen={chosen}
                  single={single}
                  disabled={pending || outcome !== null}
                  onChoose={(index) => setChosen((current) => choose(current, index, single))}
                  markOf={(index) => {
                    if (!outcome) return null;
                    const key = outcome.correctOptionIndexes.includes(index);
                    return chosen.includes(index) ? (key ? "chosen-key" : "chosen-wrong") : key ? "key" : null;
                  }}
                />
              )}
            </fieldset>

            {error ? (
              <p role="alert" className="mt-3 rounded-xl border border-danger/30 bg-danger-subtle p-3 text-sm text-danger">
                {error}
              </p>
            ) : null}

            {outcome === null ? (
              <div className="mt-5 flex flex-wrap items-center gap-2">
                <Button type="submit" loading={pending} disabled={!answerable}>
                  Check my answer
                </Button>
                <Button type="button" variant="ghost" disabled={pending || loading} onClick={onNext}>
                  Skip
                </Button>
                <p className="hidden text-xs text-muted md:block">
                  Keys: {numeric ? "" : "A to H choose, "}Enter checks, N moves on
                </p>
              </div>
            ) : null}
          </form>
        </CardBody>
      </Card>

      {outcome ? (
        <section
          ref={working}
          tabIndex={-1}
          aria-label={outcome.correct ? "Correct, with the working" : "Not right, with the working"}
          className={cn("space-y-4 rounded-2xl border bg-surface p-5", outcome.correct ? "border-success/40" : "border-warning/40")}
        >
          <div className="flex flex-wrap items-center gap-3">
            <Badge tone={outcome.correct ? "success" : "warning"}>{outcome.correct ? "Correct" : "Not right"}</Badge>
            {numeric && outcome.numericAnswer !== null ? (
              <span className="text-sm">
                The answer is <strong>{outcome.numericAnswer}</strong>
                {question.numericUnit ? ` ${question.numericUnit}` : ""}.
              </span>
            ) : null}
            {outcome.xpAwarded > 0 ? <span className="text-sm text-success">+{outcome.xpAwarded} XP</span> : null}
            {outcome.xpReason === "already_paid" ? (
              <span className="text-xs text-muted">You have already earned XP for this question.</span>
            ) : null}
            {outcome.xpReason === "daily_cap" ? (
              <span className="text-xs text-muted">
                You have reached today&apos;s aptitude XP cap. It still counts toward your accuracy.
              </span>
            ) : null}
          </div>
          <div>
            <h2 className="mb-1 text-sm font-semibold">How it is done</h2>
            <p className="whitespace-pre-wrap break-words text-sm">{outcome.explanation}</p>
          </div>
          <Button type="button" loading={loading} onClick={onNext}>
            Next question
          </Button>
        </section>
      ) : null}
    </div>
  );
}

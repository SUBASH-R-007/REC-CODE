import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardBody } from "@recx/design";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { quizPageFor } from "@/lib/aptitude/quiz";
import { quizTime } from "@/components/aptitude/dates";
import { QuizPanel, RefreshAt } from "@/components/aptitude/quiz-panel";

export const metadata: Metadata = { title: "Aptitude quiz" };

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const REVEAL = { NEVER: "not shown", AFTER_SUBMIT: "as soon as you hand in", AFTER_CLOSE: "once the quiz has closed" } as const;

/**
 * `/aptitude/quiz/[quizId]` — one quiz (December 2026): its rules before it
 * starts, the questions while it runs, and the marks afterwards. Everything
 * the scoring and restricted mode do is said here, before the clock starts.
 */
export default async function AptitudeQuizPage({ params }: { params: Promise<{ quizId: string }> }) {
  const user = await requireStudentSectionPage("aptitude");
  const { quizId } = await params;
  const now = new Date();
  const quiz = await quizPageFor(user, quizId, now);
  if (!quiz) notFound();

  const live = quiz.running !== null && !quiz.running.timeUp ? quiz.running : null;
  const canStart = quiz.phase === "open" && quiz.running === null && quiz.attemptsLeft !== 0 && !quiz.unready;
  const rules: string[] = [
    quiz.timeLimitMinutes === null
      ? "There is no time limit."
      : `You have ${count(quiz.timeLimitMinutes, "minute")} from when you start${quiz.extraTime ? ", your approved extra time included" : ""}. It hands itself in when the time is up.`,
    ...(quiz.closesAt ? [`It closes at ${quizTime(quiz.closesAt)}, and any attempt still running is handed in then.`] : []),
    quiz.maxAttempts === null ? "You may take it as many times as you like." : `You have ${count(quiz.maxAttempts, "attempt")}.`,
    quiz.negativeMarks > 0
      ? `Each right answer is worth ${count(quiz.marksPerCorrect, "mark")} and each wrong answer loses ${quiz.negativeMarks}. A blank costs nothing.`
      : `Each right answer is worth ${count(quiz.marksPerCorrect, "mark")}. Wrong answers do not lose marks.`,
    quiz.showMarks === quiz.showAnswers
      ? `Your marks and the worked answers are ${quiz.showMarks === "NEVER" ? "not shown" : `shown ${REVEAL[quiz.showMarks]}`}.`
      : `Your marks are ${quiz.showMarks === "NEVER" ? "not shown" : `shown ${REVEAL[quiz.showMarks]}`}; the worked answers are ${quiz.showAnswers === "NEVER" ? "not shown" : `shown ${REVEAL[quiz.showAnswers]}`}.`,
    "Your answers are saved as you go. If your connection drops, open this page again and carry on.",
  ];

  return (
    <QuizPanel
      quizId={quiz.id}
      canStart={canStart}
      startLabel={quiz.finished.length > 0 ? "Start another attempt" : quiz.restricted ? "Start the quiz in restricted mode" : "Start the quiz"}
      needsCode={quiz.needsCode}
      running={
        live
          ? {
              attemptId: live.id,
              title: quiz.title,
              serverNow: now.toISOString(),
              endsAt: live.endsAt?.toISOString() ?? null,
              restricted: quiz.restricted,
              maxLeaves: quiz.maxLeaves,
              leaves: live.leaves,
              questions: live.questions,
            }
          : null
      }
    >
      <header className="space-y-2">
        <Link href="/aptitude" className="text-sm text-text-secondary hover:underline">
          ← Aptitude
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="font-display text-2xl font-bold tracking-tight">{quiz.title}</h1>
          <Badge tone={quiz.phase === "open" ? "success" : "default"}>
            {quiz.phase === "open" ? "Open" : quiz.phase === "upcoming" ? "Not open yet" : "Closed"}
          </Badge>
          {quiz.restricted ? <Badge tone="warning">Restricted mode</Badge> : null}
        </div>
        <p className="text-sm text-text-secondary">
          {count(quiz.questions, "question")}
          {quiz.timeLimitMinutes !== null ? ` · ${count(quiz.timeLimitMinutes, "minute")}` : ""}
          {quiz.opensAt && quiz.phase === "upcoming" ? ` · opens ${quizTime(quiz.opensAt)}` : ""}
          {quiz.closesAt && quiz.phase === "open" ? ` · closes ${quizTime(quiz.closesAt)}` : ""}
        </p>
      </header>

      {quiz.phase === "upcoming" && quiz.opensAt ? <RefreshAt at={quiz.opensAt.toISOString()} serverNow={now.toISOString()} /> : null}
      {quiz.running?.timeUp ? (
        <Card>
          <CardBody>
            <RefreshAt at={new Date(now.getTime() + 20_000).toISOString()} serverNow={now.toISOString()} />
            <p role="status" className="text-sm">
              Your time is up. The answers you saved are being marked; this page updates by itself.
            </p>
          </CardBody>
        </Card>
      ) : null}

      {quiz.finished.length > 0 ? (
        <section aria-labelledby="attempts" className="space-y-3">
          <h2 id="attempts" className="font-display text-lg font-semibold">
            {quiz.finished.length === 1 ? "Your attempt" : "Your attempts"}
          </h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {quiz.finished.map((a) => (
              <li key={a.id} className="space-y-2 rounded-2xl border border-border bg-surface p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-medium">Attempt {a.number}</p>
                  {a.marks ? (
                    <Badge tone={a.marks.percent >= quiz.passPercent ? "success" : "warning"}>
                      {a.marks.percent >= quiz.passPercent ? "Passed" : "Not passed"}
                    </Badge>
                  ) : (
                    <Badge tone="default">Handed in</Badge>
                  )}
                </div>
                {a.marks ? (
                  <>
                    <p className="text-2xl font-semibold tabular-nums">
                      {a.marks.percent}%{" "}
                      <span className="text-sm font-normal text-text-secondary">
                        {a.marks.score} of {a.marks.maxScore} marks
                      </span>
                    </p>
                    <p className="text-sm text-text-secondary">
                      {a.marks.correct} right, {a.marks.wrong} wrong, {a.marks.unanswered} blank. Pass mark {quiz.passPercent}%.
                    </p>
                  </>
                ) : (
                  <p className="text-sm text-text-secondary">
                    {quiz.showMarks === "NEVER" ? "Marks are not shown for this quiz." : "Marks are shown once the quiz has closed."}
                  </p>
                )}
                {a.ending === "TIME" ? <p className="text-xs text-text-secondary">Handed in when the time ran out.</p> : null}
                {a.ending === "STAFF" ? <p className="text-xs text-text-secondary">Handed in when staff closed the quiz.</p> : null}
                {a.ending === "LEFT_WINDOW" ? (
                  <p className="text-xs text-text-secondary">Handed in because you left the window more often than this quiz allows.</p>
                ) : null}
                <p className="text-xs text-muted">{quizTime(a.submittedAt)}</p>
                {quiz.answersWait === null ? (
                  <Link href={`/aptitude/quiz/${quiz.id}/review/${a.id}`} className="inline-block text-sm font-medium text-primary hover:underline">
                    See the worked answers
                  </Link>
                ) : (
                  <p className="text-xs text-text-secondary">{quiz.answersWait}</p>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {quiz.phase !== "over" && quiz.attemptsLeft !== 0 ? (
        <>
          {quiz.instructions ? (
            <section className="max-w-3xl space-y-2">
              <h2 className="font-display text-lg font-semibold">Instructions</h2>
              <p className="whitespace-pre-wrap text-sm text-text-secondary">{quiz.instructions}</p>
            </section>
          ) : null}
          <section className="max-w-3xl space-y-2">
            <h2 className="font-display text-lg font-semibold">How it works</h2>
            <ul className="list-disc space-y-1.5 pl-5 text-sm text-text-secondary">
              {rules.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </section>
          {quiz.restricted ? (
            <section className="max-w-3xl space-y-2 rounded-2xl border border-warning/30 bg-warning-subtle p-4">
              <h2 className="text-sm font-semibold">Restricted mode</h2>
              <ul className="list-disc space-y-1.5 pl-5 text-sm">
                <li>The quiz runs in full screen, with copy, paste and the right-click menu turned off. Use Chrome, Edge or Firefox on a computer.</li>
                <li>
                  Leaving full screen, switching to another window, or closing or reloading this page counts as leaving. Staff see how
                  many times you left.
                </li>
                {quiz.maxLeaves !== null ? (
                  <li className="font-medium">
                    You may leave {count(quiz.maxLeaves, "time")}. The next time after that, the quiz is handed in as it stands.
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}

      {quiz.unready ? (
        <p role="status" className="max-w-3xl rounded-xl border border-warning/30 bg-warning-subtle p-3 text-sm">
          This quiz cannot start right now because some of its questions were withdrawn. Tell the staff member running it.
        </p>
      ) : null}
      {quiz.phase === "open" && quiz.attemptsLeft === 0 && quiz.running === null ? (
        <p className="text-sm text-text-secondary">You have used every attempt.</p>
      ) : null}
    </QuizPanel>
  );
}

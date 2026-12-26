import type { Metadata } from "next";
import Link from "@/components/link";
import { Badge, ButtonLink, EmptyState } from "@recx/design";
import { Bookmark, Calculator, Clock, Lock, RotateCcw, Shuffle } from "lucide-react";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { quizCardsFor, type QuizCard } from "@/lib/aptitude/quiz";
import { patternCardsFor, topicProgressFor, topicsByArea } from "@/server/queries/aptitude";
import { quizTime } from "@/components/aptitude/dates";
import { PatternNotice } from "@/components/aptitude/pattern-notice";
import { TopicList } from "@/components/aptitude/topic-list";

export const metadata: Metadata = { title: "Aptitude" };

const minutes = (seconds: number) => Math.round(seconds / 60);
/** A topic is worth pointing at once this many answers say it is weak. */
const WEAK_AFTER = 5;

function QuizTile({ quiz }: { quiz: QuizCard }) {
  const action = quiz.running ? "Carry on" : quiz.phase === "open" && quiz.attemptsLeft !== 0 ? "Open the quiz" : quiz.phase === "upcoming" ? "See the details" : "See the result";
  return (
    <li className="flex flex-col gap-3 rounded-2xl border border-border bg-surface p-4">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 break-words font-medium">{quiz.title}</h3>
        <Badge tone={quiz.running ? "info" : quiz.phase === "open" ? "success" : "default"}>
          {quiz.running ? "In progress" : quiz.phase === "open" ? "Open" : quiz.phase === "upcoming" ? "Coming up" : "Closed"}
        </Badge>
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
        <span>
          {quiz.questions} question{quiz.questions === 1 ? "" : "s"}
        </span>
        {quiz.timeLimitMinutes !== null ? (
          <span className="inline-flex items-center gap-1">
            <Clock className="h-3.5 w-3.5" aria-hidden /> {quiz.timeLimitMinutes} min
          </span>
        ) : null}
        {quiz.restricted ? (
          <span className="inline-flex items-center gap-1 text-warning">
            <Lock className="h-3.5 w-3.5" aria-hidden /> Restricted mode
          </span>
        ) : null}
      </p>
      <p className="text-sm text-text-secondary">
        {quiz.phase === "upcoming" && quiz.opensAt
          ? `Opens ${quizTime(quiz.opensAt)}`
          : quiz.phase === "open" && quiz.closesAt
            ? `Closes ${quizTime(quiz.closesAt)}`
            : quiz.phase === "open"
              ? "Open until staff close it"
              : quiz.closesAt
                ? `Closed ${quizTime(quiz.closesAt)}`
                : "Closed"}
        {quiz.bestPercent !== null ? ` · your best is ${quiz.bestPercent}%` : ""}
      </p>
      <ButtonLink href={`/aptitude/quiz/${quiz.id}`} size="sm" variant={quiz.running || (quiz.phase === "open" && quiz.attemptsLeft !== 0) ? "primary" : "secondary"} className="mt-auto w-fit">
        {action}
        <span className="sr-only">: {quiz.title}</span>
      </ButtonLink>
    </li>
  );
}

/**
 * `/aptitude` — the hub (Phase 7e).
 *
 * SPEC §5 opens Phase 7 by explaining who this page is for: the majority of
 * REC's 5,000 students are screened by an aptitude round BEFORE anyone reads
 * their code, so this is the surface the largest number of students will ever
 * use — and a sizeable number of them on a phone, which is why it works at
 * 375px.
 *
 * Quizzes staff have set come first, because they have a closing time and
 * practice does not. All 29 topics are listed, not only the ones a student
 * has tried. A list
 * that grows as you use it hides the thing you have been avoiding, and the
 * student who has never opened Blood Relations is exactly the student who
 * needs to see it.
 *
 * A topic nobody has attempted shows no percentage at all rather than 0%: a
 * zero that means "untouched" is the kind of number a student reads as a
 * verdict on themselves.
 */
export default async function AptitudePage() {
  const user = await requireStudentSectionPage("aptitude");
  const now = new Date();
  const [progress, patterns, quizzes] = await Promise.all([topicProgressFor(user.id), patternCardsFor(user.id), quizCardsFor(user, now)]);
  const areas = topicsByArea(progress);
  const attempted = progress.filter((row) => row.attempted > 0).length;
  const total = (key: "available" | "wrong" | "saved") => progress.reduce((sum, row) => sum + row[key], 0);
  const [available, wrong, saved] = [total("available"), total("wrong"), total("saved")];
  const weakest = progress
    .filter((row) => row.available > 0 && row.attempted >= WEAK_AFTER && row.accuracyPercent !== null && row.accuracyPercent < 70)
    .sort((a, b) => (a.accuracyPercent ?? 0) - (b.accuracyPercent ?? 0))
    .slice(0, 3);
  // Running first, then open by closing time, then what is coming, then what is done.
  const rank = (q: QuizCard) => (q.running ? 0 : q.phase === "open" ? (q.attemptsLeft === 0 ? 3 : 1) : q.phase === "upcoming" ? 2 : 4);
  const sorted = [...quizzes].sort(
    (a, b) => rank(a) - rank(b) || (a.closesAt?.getTime() ?? Infinity) - (b.closesAt?.getTime() ?? Infinity) || 0,
  );
  const current = sorted.filter((q) => rank(q) < 3);
  const past = sorted.filter((q) => rank(q) >= 3);

  return (
    <div className="space-y-10">
      <header className="space-y-2">
        <h1 className="font-display text-2xl font-bold tracking-tight">Aptitude</h1>
        <p className="max-w-3xl text-sm text-text-secondary">
          Quantitative, logical and verbal practice{patterns.length > 0 ? ", quizzes and full mocks" : " and quizzes"}. Every
          question has a worked explanation.
        </p>
        {attempted > 0 ? (
          <p className="text-sm text-text-secondary">
            You have practised {attempted} of {progress.length} topics.
          </p>
        ) : null}
      </header>

      {quizzes.length > 0 ? (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold">Quizzes</h2>
          {current.length > 0 ? (
            <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {current.map((quiz) => (
                <QuizTile key={quiz.id} quiz={quiz} />
              ))}
            </ul>
          ) : (
            <p className="text-sm text-text-secondary">No quiz is waiting for you.</p>
          )}
          {past.length > 0 ? (
            <details>
              <summary className="cursor-pointer text-sm font-medium text-primary">Quizzes you have taken ({past.length})</summary>
              <ul className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {past.map((quiz) => (
                  <QuizTile key={quiz.id} quiz={quiz} />
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      ) : null}

      {patterns.length > 0 ? (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold">Full mocks</h2>
          <ul className="grid gap-4 sm:grid-cols-2">
            {patterns.map((pattern) => (
              <li key={pattern.slug} className="space-y-2 rounded-xl border border-border p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-medium">
                      <Link href={`/aptitude/mock/${pattern.slug}`} className="text-primary underline">
                        {pattern.name}
                      </Link>
                    </h3>
                    <p className="text-xs text-muted">{pattern.funnelLabel}</p>
                  </div>
                  {pattern.liveAttemptId ? <Badge tone="info">In progress</Badge> : null}
                </div>

                {/* The notice is required beside the NAME, and it is text
                    rather than a tooltip so nobody can miss it. */}
                <PatternNotice notice={pattern.notice} />

                <p className="text-sm text-text-secondary">{pattern.description}</p>

                <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary">
                  <div>
                    <dt className="inline">Sections: </dt>
                    <dd className="inline font-medium">{pattern.sections}</dd>
                  </div>
                  <div>
                    <dt className="inline">Questions: </dt>
                    <dd className="inline font-medium">{pattern.totalQuestions}</dd>
                  </div>
                  <div>
                    <dt className="inline">Time: </dt>
                    <dd className="inline font-medium">{minutes(pattern.totalTimeSec)} min</dd>
                  </div>
                  {pattern.hasNegativeMarking ? (
                    <div>
                      <dt className="inline">Wrong answers: </dt>
                      <dd className="inline font-medium text-warning">lose marks</dd>
                    </div>
                  ) : null}
                  {pattern.restricted ? (
                    <div className="text-warning">
                      <dt className="sr-only">Mode: </dt>
                      <dd className="font-medium">Restricted mode</dd>
                    </div>
                  ) : null}
                </dl>

                {pattern.bestPercent !== null ? (
                  <p className="text-sm">
                    Your best: <strong>{pattern.bestPercent}%</strong>
                    {pattern.medianPercent !== null ? (
                      <span className="text-text-secondary"> · the middle of the room is {pattern.medianPercent}%</span>
                    ) : null}
                  </p>
                ) : null}
                {/* The cohort number appears only once the pattern HAS a
                    cohort: a percentile over four attempts is noise, and this
                    is the only number a student is told about the room. */}
                {pattern.bestPercent !== null && !pattern.cohortIsMeaningful ? (
                  <p className="text-xs text-muted">
                    Too few attempts yet for a comparison.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-4">
        <h2 className="font-display text-lg font-semibold">Practice</h2>
        {available === 0 ? (
          <EmptyState
            icon={<Calculator aria-hidden="true" />}
            title="No questions yet"
            description="Questions are still being added. Check back soon."
          />
        ) : (
          <>
            <div className="flex flex-wrap gap-2">
              <ButtonLink href="/aptitude/practice">
                <Shuffle className="h-4 w-4" aria-hidden /> Mixed practice
              </ButtonLink>
              {wrong > 0 ? (
                <ButtonLink href="/aptitude/practice?set=wrong" variant="secondary">
                  <RotateCcw className="h-4 w-4" aria-hidden /> Redo what you got wrong ({wrong})
                </ButtonLink>
              ) : null}
              {saved > 0 ? (
                <ButtonLink href="/aptitude/practice?set=saved" variant="secondary">
                  <Bookmark className="h-4 w-4" aria-hidden /> Saved questions ({saved})
                </ButtonLink>
              ) : null}
            </div>
            {weakest.length > 0 ? (
              <p className="text-sm text-text-secondary">
                Worth another look:{" "}
                {weakest.map((row, k) => (
                  <span key={row.topic}>
                    {k > 0 ? ", " : ""}
                    <Link href={`/aptitude/${row.slug}`} className="font-medium text-primary hover:underline">
                      {row.label}
                    </Link>{" "}
                    ({row.accuracyPercent}%)
                  </span>
                ))}
                .
              </p>
            ) : null}
            <TopicList
              areas={areas.map((a) => ({
                area: a.area,
                label: a.label,
                topics: a.topics.map((t) => ({
                  slug: t.slug,
                  label: t.label,
                  available: t.available,
                  done: t.done,
                  wrong: t.wrong,
                  accuracyPercent: t.accuracyPercent,
                  restricted: t.restricted,
                })),
              }))}
            />
          </>
        )}
      </section>
    </div>
  );
}

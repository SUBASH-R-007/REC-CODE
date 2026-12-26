import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardBody } from "@recx/design";
import { APTITUDE_TOPIC_LABEL } from "@recx/shared";
import { APTITUDE_QUIZ_ENDING_LABEL } from "@recx/shared/aptitude-quiz";
import { isEmptyScope, requireAdminScopePage } from "@/lib/auth/scope";
import { NOT_STARTED_SHOWN, aptitudeQuizResults, type QuizStudent } from "@/server/queries/admin-aptitude-quiz-results";
import { AdminPageHeader, TBODY_ROW, TD, TH, THEAD_ROW, TableFrame, formatDateTime } from "@/components/admin/admin-ui";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { ResetAttemptsButton } from "@/components/admin/aptitude/quiz-forms";
import { QuizPhaseBadge } from "@/components/admin/aptitude/quiz-phase-badge";

export const metadata: Metadata = { title: "Quiz results" };

const SORTS = [
  ["roll", "Roll number"],
  ["score", "Marks"],
  ["leaves", "Left the window"],
] as const;

const classOf = (s: QuizStudent) => [s.batchYear, s.departmentCode, s.section].filter((x) => x !== null && x !== "").join(" · ");

/** `/admin/aptitude/quizzes/[quizId]/results` — who took it, how they did, and how each question went (December 2026). */
export default async function AptitudeQuizResultsPage({
  params,
  searchParams,
}: {
  params: Promise<{ quizId: string }>;
  searchParams: Promise<{ sort?: string | string[] }>;
}) {
  const { scope } = await requireAdminScopePage();
  const [{ quizId }, query] = await Promise.all([params, searchParams]);
  const now = new Date();
  const results = await aptitudeQuizResults(scope, quizId, now);
  if (!results) notFound();
  const { quiz, summary, notStarted, questions } = results;
  const sort = SORTS.find(([key]) => key === query.sort)?.[0] ?? "roll";
  const students = [...results.students].sort((a, b) =>
    sort === "score" ? (b.best?.percent ?? -1) - (a.best?.percent ?? -1) : sort === "leaves" ? b.leaves - a.leaves : a.collegeId.localeCompare(b.collegeId),
  );
  const tiles: ReadonlyArray<readonly [string, string]> = [
    ["Finished", String(summary.finished)],
    ["Taking it now", String(summary.running)],
    ["Not started", String(notStarted.total)],
    ["Average of best attempts", summary.average === null ? "—" : `${summary.average}%`],
    [`Passed (${quiz.passPercent}% or more)`, summary.finished === 0 ? "—" : `${summary.passed} of ${summary.finished}`],
  ];

  return (
    <div className="space-y-6">
      {quiz.phase === "open" ? <AutoRefresh updatedLabel={`Updated ${formatDateTime(now)}`} intervalMs={20_000} /> : null}
      <AdminPageHeader
        title={`Results: ${quiz.title}`}
        back={{ href: `/admin/aptitude/quizzes/${quiz.id}`, label: "The quiz" }}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <QuizPhaseBadge phase={quiz.phase} />
            {scope.kind === "ALL" ? "Every student." : "Students in your scope only."}
          </span>
        }
        actions={
          <a
            href={`/api/admin/aptitude/quizzes/${quiz.id}/results`}
            download
            className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-medium"
          >
            Download as CSV
          </a>
        }
      />

      {isEmptyScope(scope) ? (
        <p role="status" className="rounded-xl border border-warning/30 bg-warning-subtle p-3 text-sm">
          You have no student scope, so no results are shown. Ask a super-admin for a grant.
        </p>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {tiles.map(([label, value]) => (
          <div key={label} className="rounded-2xl border border-border bg-surface p-4">
            <dt className="text-xs text-text-secondary">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-display text-lg font-semibold">Students</h2>
          <nav aria-label="Sort students" className="flex items-center gap-3 text-sm">
            <span className="text-text-secondary">Sort by</span>
            {SORTS.map(([key, label]) => (
              <Link key={key} href={`?sort=${key}`} aria-current={key === sort ? "true" : undefined} className={key === sort ? "font-medium text-text" : "text-primary underline"}>
                {label}
              </Link>
            ))}
          </nav>
        </div>
        {results.truncated ? <p className="text-sm text-warning">Only the first part of the attempts is shown.</p> : null}
        {students.length === 0 ? (
          <p className="text-sm text-text-secondary">Nobody has started it yet.</p>
        ) : (
          <TableFrame label="Quiz results">
            <table className="w-full text-sm">
              <caption className="sr-only">Each student&apos;s best attempt</caption>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>Student</th>
                  <th className={TH}>Marks</th>
                  <th className={TH}>Attempts</th>
                  {quiz.restricted ? <th className={TH}>Left the window</th> : null}
                  <th className={TH}>Ended</th>
                  <th className={TH}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {students.map((s) => (
                  <tr key={s.userId} className={TBODY_ROW}>
                    <td className={TD}>
                      <div className="font-medium">{s.name}</div>
                      <div className="text-xs text-muted">
                        <div>{s.collegeId}</div>
                        <div className="whitespace-nowrap">{classOf(s)}</div>
                      </div>
                    </td>
                    <td className={TD}>
                      {s.best ? (
                        <div className="flex items-center gap-2">
                          <span className="font-medium tabular-nums">{s.best.percent}%</span>
                          <Badge tone={s.best.percent >= quiz.passPercent ? "success" : "warning"}>{s.best.percent >= quiz.passPercent ? "Passed" : "Not passed"}</Badge>
                        </div>
                      ) : (
                        <span className="text-muted">—</span>
                      )}
                      {s.best ? (
                        <div className="text-xs text-muted">
                          {s.best.score} of {s.best.maxScore} marks: {s.best.correct} right, {s.best.wrong} wrong, {s.best.blank} blank
                        </div>
                      ) : null}
                    </td>
                    <td className={TD}>
                      {s.attempts}
                      {s.running ? (
                        <div className="text-xs text-info">{s.running.timeUp ? "time up, being marked" : "one running now"}</div>
                      ) : null}
                    </td>
                    {quiz.restricted ? <td className={TD}>{s.leaves > 0 ? <span className="font-medium text-warning">{s.leaves}</span> : 0}</td> : null}
                    <td className={TD}>
                      {s.best ? (
                        <>
                          <div className="whitespace-nowrap">{formatDateTime(s.best.submittedAt)}</div>
                          <div className="text-xs text-muted">{APTITUDE_QUIZ_ENDING_LABEL[s.best.ending]}</div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className={TD}>
                      <div className="flex items-center gap-1">
                        {s.best ? (
                          <Link href={`/admin/aptitude/quizzes/${quiz.id}/results/${s.best.attemptId}`} className="px-2 text-primary underline">
                            Answers<span className="sr-only"> of {s.name}</span>
                          </Link>
                        ) : null}
                        <ResetAttemptsButton quizId={quiz.id} userId={s.userId} name={s.name} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        )}
      </section>

      {questions.length > 0 ? (
        <section className="space-y-3">
          <h2 className="font-display text-lg font-semibold">Questions, hardest first</h2>
          <p className="text-sm text-text-secondary">Over every finished attempt. One almost nobody gets right may have a wrong key.</p>
          <TableFrame label="How each question went">
            <table className="w-full text-sm">
              <caption className="sr-only">How often each question was answered right, wrong or left blank</caption>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>Question</th>
                  <th className={TH}>Shown</th>
                  <th className={TH}>Right</th>
                  <th className={TH}>Wrong</th>
                  <th className={TH}>Blank</th>
                </tr>
              </thead>
              <tbody>
                {questions.map((q) => (
                  <tr key={q.id} className={TBODY_ROW}>
                    <td className={TD}>
                      <Link href={`/admin/aptitude/${q.id}`} className="font-medium text-primary underline">
                        {q.code}
                      </Link>{" "}
                      <span className="text-xs text-muted">
                        {APTITUDE_TOPIC_LABEL[q.topic]}, {q.difficulty.toLowerCase()}
                      </span>
                      <p className="max-w-xl text-text-secondary">{q.stem}</p>
                    </td>
                    <td className={TD}>{q.shown}</td>
                    <td className={TD}>
                      {q.correct} ({q.rightPercent}%)
                    </td>
                    <td className={TD}>{q.wrong}</td>
                    <td className={TD}>{q.blank}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        </section>
      ) : null}

      {notStarted.total > 0 ? (
        <Card>
          <CardBody>
            <details>
              <summary className="cursor-pointer text-sm font-medium text-primary">Not started ({notStarted.total})</summary>
              <ul className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                {notStarted.shown.map((s) => (
                  <li key={s.userId}>
                    {s.name} <span className="text-xs text-muted">{s.collegeId}</span>
                  </li>
                ))}
              </ul>
              {notStarted.total > NOT_STARTED_SHOWN ? (
                <p className="mt-3 text-sm text-text-secondary">The first {NOT_STARTED_SHOWN} by roll number are listed.</p>
              ) : null}
            </details>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

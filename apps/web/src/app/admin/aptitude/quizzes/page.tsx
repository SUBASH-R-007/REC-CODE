import type { Metadata } from "next";
import Link from "@/components/link";
import { ListChecks } from "lucide-react";
import { Card, CardBody, EmptyState } from "@recx/design";
import { requirePageRole } from "@/lib/auth/guards";
import { listAptitudeQuizzes } from "@/server/queries/admin-aptitude-quizzes";
import { AdminPageHeader, TBODY_ROW, TD, TH, THEAD_ROW, TableFrame, formatDateTime } from "@/components/admin/admin-ui";
import { AptitudeTabs } from "@/components/admin/aptitude/aptitude-tabs";
import { CreateQuizForm } from "@/components/admin/aptitude/quiz-forms";
import { QuizPhaseBadge } from "@/components/admin/aptitude/quiz-phase-badge";

export const metadata: Metadata = { title: "Aptitude quizzes" };

/** `/admin/aptitude/quizzes` — every quiz staff have made from the bank (December 2026). */
export default async function AdminAptitudeQuizzesPage() {
  await requirePageRole("ADMIN", "SUPER_ADMIN");
  const quizzes = await listAptitudeQuizzes();
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Quizzes"
        description="Set a quiz from the question bank for everyone, a cohort or a class, with its own times, marks and rules."
      />
      <AptitudeTabs active="quizzes" />
      <Card>
        <CardBody>
          <CreateQuizForm />
        </CardBody>
      </Card>
      {quizzes.length === 0 ? (
        <EmptyState icon={<ListChecks aria-hidden="true" />} title="No quizzes yet" description="Name one above, then choose its questions." />
      ) : (
        <TableFrame label="Aptitude quizzes">
          <table className="w-full text-sm">
            <caption className="sr-only">Every aptitude quiz, newest first</caption>
            <thead>
              <tr className={THEAD_ROW}>
                <th className={TH}>Quiz</th>
                <th className={TH}>Status</th>
                <th className={TH}>Times</th>
                <th className={TH}>For</th>
                <th className={TH}>Attempts</th>
              </tr>
            </thead>
            <tbody>
              {quizzes.map((q) => (
                <tr key={q.id} className={TBODY_ROW}>
                  <td className={TD}>
                    <Link href={`/admin/aptitude/quizzes/${q.id}`} className="font-medium text-primary underline">
                      {q.title}
                    </Link>
                    <div className="text-xs text-muted">
                      {q.questions} question{q.questions === 1 ? "" : "s"}
                      {q.timeLimitMinutes !== null ? `, ${q.timeLimitMinutes} min` : ", untimed"}
                      {q.restricted ? ", restricted mode" : ""}
                      {q.hasCode ? ", needs a code" : ""}
                    </div>
                  </td>
                  <td className={TD}>
                    <QuizPhaseBadge phase={q.phase} />
                  </td>
                  <td className={TD}>
                    <div>{q.opensAt ? `Opens ${formatDateTime(q.opensAt)}` : "Opens when published"}</div>
                    <div className="text-xs text-muted">
                      {q.closedAt
                        ? `Closed by staff ${formatDateTime(q.closedAt)}`
                        : q.closesAt
                          ? `Closes ${formatDateTime(q.closesAt)}`
                          : "Stays open until closed"}
                    </div>
                  </td>
                  <td className={TD}>
                    {q.audience.slice(0, 2).join(", ")}
                    {q.audience.length > 2 ? ` and ${q.audience.length - 2} more` : ""}
                  </td>
                  <td className={TD}>
                    {q.attempts > 0 ? (
                      <Link href={`/admin/aptitude/quizzes/${q.id}/results`} className="text-primary underline">
                        {q.attempts}
                        <span className="sr-only"> attempts at {q.title}: see the results</span>
                      </Link>
                    ) : (
                      0
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </div>
  );
}

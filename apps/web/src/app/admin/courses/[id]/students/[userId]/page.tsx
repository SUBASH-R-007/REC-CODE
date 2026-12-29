import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Circle } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, StatCard } from "@recx/design";
import { percentOf, topicReleased } from "@recx/shared/courses";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { studentCourseDetail } from "@/server/queries/admin-courses";
import { AdminPageHeader, formatDateTime } from "@/components/admin/admin-ui";
import { ItemDoneButton, ResetAttemptsButton } from "@/components/admin/courses/course-tools";
import { clockLabel } from "@/components/courses/format";

export const metadata: Metadata = { title: "Course record" };

type Params = Promise<{ id: string; userId: string }>;

/** One student's full record in one course: every item, every quiz attempt. In the viewer's scope only. */
export default async function AdminCourseStudentPage({ params }: { params: Params }) {
  const { scope } = await requireAdminScopePage();
  const { id, userId } = await params;
  if (!/^[a-z0-9]{1,64}$/.test(id) || !/^[a-z0-9]{1,64}$/.test(userId)) notFound();
  const detail = await studentCourseDetail(scope, id, userId);
  if (!detail) notFound();
  const { course, student, standing } = detail;
  const now = new Date();
  const graded = course.grades !== "OFF";

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={`${student.name} · ${course.title}`}
        back={{ href: `/admin/courses/${course.id}/students`, label: "Course students" }}
        description={
          <span>
            <span className="font-mono">{student.collegeId}</span> · enrolled {formatDateTime(detail.enrolledAt)}
          </span>
        }
      />
      <div className={`grid gap-4 ${graded ? "sm:grid-cols-4" : "sm:grid-cols-3"}`}>
        <StatCard label="Progress" value={standing.completion === null ? "—" : `${standing.completion}%`} hint={`${standing.requiredDone} of ${standing.requiredTotal} required`} />
        <StatCard label="Score" value={standing.score === null ? "—" : `${standing.score}%`} />
        {graded ? (
          <StatCard label="Grade" value={standing.grade ?? "—"} hint={course.grades === "HIDDEN" ? "The student does not see it yet" : undefined} />
        ) : null}
        <StatCard label="Last active" value={<span className="text-base">{standing.lastActive ? formatDateTime(standing.lastActive) : "Not started"}</span>} />
      </div>
      {course.topics.map((t) => {
        const open = topicReleased(t, now);
        return (
          <Card key={t.id}>
            <CardHeader
              title={t.title}
              subtitle={open ? undefined : t.hidden ? "Hidden from students: not counted." : "Not open yet: not counted."}
            />
            <CardBody>
              {t.items.length === 0 ? <p className="text-sm text-muted">No items.</p> : null}
              <ul className="divide-y divide-border">
                {t.items.map((i) => {
                  const d = detail.items.get(i.id);
                  if (!d) return null;
                  return (
                    <li key={i.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-2.5 text-sm">
                      {d.done ? (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="Done" />
                      ) : (
                        <Circle className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-label="Not done" />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{i.title}</span>
                        {!i.required ? <span className="text-xs text-muted"> (optional)</span> : null}
                        {i.hidden ? <span className="text-xs text-warning"> (hidden from students: not counted)</span> : null}
                        {d.markedByStaff ? <span className="text-xs text-info"> (marked done by staff)</span> : null}
                        {i.material ? (
                          <span className="block text-xs text-text-secondary">
                            {clockLabel(d.activeSeconds ?? 0)} in the viewer
                            {i.material.kind === "DOCUMENT" && i.material.pageCount ? ` · ${d.pagesSeen ?? 0} of ${i.material.pageCount} pages seen` : ""}
                            {d.completedAt ? ` · completed ${formatDateTime(d.completedAt)}` : ""}
                          </span>
                        ) : null}
                        {i.quiz ? (
                          d.attempts.length === 0 ? (
                            <span className="block text-xs text-text-secondary">No attempts.</span>
                          ) : (
                            <ol className="mt-1 space-y-0.5 text-xs text-text-secondary">
                              {d.attempts.map((a, n) => (
                                <li key={n} className="tabular-nums">
                                  Attempt {d.attempts.length - n}: started {formatDateTime(a.startedAt)} ·{" "}
                                  {a.submittedAt
                                    ? `${a.score ?? 0} / ${a.maxScore ?? 0} (${percentOf(a.score ?? 0, a.maxScore ?? 0) ?? 0}%)`
                                    : "not submitted"}
                                </li>
                              ))}
                            </ol>
                          )
                        ) : null}
                        {i.problem ? (
                          <span className="block text-xs text-text-secondary">
                            <span className="font-mono">{i.problem.displayCode}</span> · {open ? (d.solved ? "solved" : "not solved") : "counted once the topic opens"}{" "}
                            <Link
                              href={`/admin/submissions?q=${encodeURIComponent(student.collegeId)}&problem=${encodeURIComponent(i.problem.displayCode)}` as never}
                              className="font-medium text-primary hover:underline"
                            >
                              Submissions and code
                            </Link>
                          </span>
                        ) : null}
                      </span>
                      {d.attempts.length > 0 ? (
                        <ResetAttemptsButton itemId={i.id} userId={student.id} title={i.title} attempts={d.attempts.length} />
                      ) : null}
                      <ItemDoneButton itemId={i.id} userId={student.id} title={i.title} done={d.done} markedByStaff={d.markedByStaff} />
                      {i.quiz ? <Badge tone={i.quiz.mode === "GRADED" ? "primary" : "info"}>{i.quiz.mode === "GRADED" ? "Graded" : "Practice"}</Badge> : null}
                    </li>
                  );
                })}
              </ul>
            </CardBody>
          </Card>
        );
      })}
    </div>
  );
}

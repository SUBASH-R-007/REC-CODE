import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { Badge, Card, CardBody, CardHeader, ProgressBar, StatCard } from "@recx/design";
import { topicReleased } from "@recx/shared/courses";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { courseGradebook, itemCompletionCounts } from "@/server/queries/admin-courses";
import { listNamedCohortOptions } from "@/server/queries/admin-cohorts";
import { AccountStatusBadge, AdminPageHeader, TableFrame, TBODY_ROW, TD, TH, THEAD_ROW, formatDateTime } from "@/components/admin/admin-ui";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { BulkGradebookBar } from "@/components/admin/courses/bulk-courses";
import { CourseGradesBadge, CourseStatusBadge } from "@/components/admin/courses/course-badges";
import { CourseGradesPanel } from "@/components/admin/courses/course-forms";
import {
  CourseEnrollByListForm,
  CourseEnrollClassForm,
  CourseEnrollCohortForm,
  CourseUnenrollButton,
} from "@/components/admin/courses/course-enrollment";

export const metadata: Metadata = { title: "Course students" };

type Params = Promise<{ id: string }>;

/**
 * A course's students in the viewer's scope: enrol them, and the gradebook --
 * progress, score and grade per student, how many finished each item, and the
 * same figures as a CSV. Students are shown their score and grade from here.
 */
export default async function AdminCourseStudentsPage({ params }: { params: Params }) {
  const { scope } = await requireAdminScopePage();
  const { id } = await params;
  if (!/^[a-z0-9]{1,64}$/.test(id)) notFound();
  const now = new Date();
  const [book, cohorts] = await Promise.all([courseGradebook(scope, id, now), listNamedCohortOptions()]);
  if (!book) notFound();
  const { course, students } = book;
  const graded = course.grades !== "OFF";
  const counts = itemCompletionCounts(book);
  // What students can see now: open topics, without the items hidden one by one.
  const released = course.topics.filter((t) => topicReleased(t, now)).map((t) => ({ ...t, items: t.items.filter((i) => !i.hidden) }));
  const scored = students.filter((s) => s.score !== null);
  const average = scored.length === 0 ? null : Math.round((scored.reduce((sum, s) => sum + (s.score ?? 0), 0) / scored.length) * 10) / 10;
  const finished = students.filter((s) => s.requiredTotal > 0 && s.requiredDone === s.requiredTotal).length;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={`${course.title}: students`}
        back={{ href: `/admin/courses/${course.id}`, label: "Course editor" }}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <CourseStatusBadge status={course.status} />
            <CourseGradesBadge grades={course.grades} />
            <span>Figures count the topics open to students now, and only students in your scope.</span>
          </span>
        }
        actions={
          students.length > 0 ? (
            <a
              href={`/api/admin/courses/${course.id}/gradebook`}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-sm text-text hover:border-primary/40 hover:bg-primary-subtle"
            >
              <Download className="h-4 w-4" aria-hidden /> Download CSV
            </a>
          ) : null
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Enrolled (your scope)" value={students.length} hint={book.truncated ? "Showing the first 1,000" : undefined} />
        <StatCard label="Finished every required item" value={finished} />
        <StatCard label="Average score" value={average === null ? "—" : `${average}%`} hint={`${scored.length} with a score`} />
      </div>

      <Card>
        <CardHeader title="Grades for students" />
        <CardBody>
          <CourseGradesPanel
            courseId={course.id}
            grades={course.grades}
            publishedLabel={course.gradesPublishedAt ? formatDateTime(course.gradesPublishedAt) : null}
          />
        </CardBody>
      </Card>

      <SelectionProvider rows={students.map((s) => ({ id: s.userId, label: `${s.name} (${s.collegeId})` }))}>
        <BulkGradebookBar
          courseId={course.id}
          items={course.topics.flatMap((t) => t.items.map((i) => ({ id: i.id, title: i.title, topic: t.title })))}
        />
        <Card>
          <CardHeader title="Gradebook" subtitle="Score: graded quizzes (best attempt) and solved coding problems. Click a name for the full record." />
          {students.length === 0 ? (
            <CardBody>
              <p className="text-sm text-text-secondary">Nobody in your scope is enrolled yet. Enroll students below.</p>
            </CardBody>
          ) : (
            <TableFrame label="Gradebook">
              <table className="w-full min-w-[52rem] text-sm">
                <caption className="sr-only">Every enrolled student in your scope and where they stand</caption>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>
                      <SelectAllRows label="Select every student shown" />
                    </th>
                    <th scope="col" className={TH}>
                      Student
                    </th>
                    <th scope="col" className={TH}>
                      Class
                    </th>
                    <th scope="col" className={TH}>
                      Progress
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Score
                    </th>
                    {graded ? (
                      <th scope="col" className={TH}>
                        Grade
                      </th>
                    ) : null}
                    <th scope="col" className={TH}>
                      Last active
                    </th>
                    <th scope="col" className={TH}>
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((s) => (
                    <tr key={s.userId} className={TBODY_ROW}>
                      <td className={TD}>
                        <SelectRow id={s.userId} />
                      </td>
                      <th scope="row" className={`${TD} text-left font-normal`}>
                        <Link href={`/admin/courses/${course.id}/students/${s.userId}` as never} className="font-medium hover:text-primary hover:underline">
                          {s.name}
                        </Link>
                        <span className="block font-mono text-xs text-text-secondary">{s.collegeId}</span>
                        {s.status !== "ACTIVE" ? <AccountStatusBadge status={s.status} /> : null}
                      </th>
                      <td className={`${TD} whitespace-nowrap text-text-secondary`}>
                        {[s.departmentCode, s.batchYear, s.section].filter(Boolean).join(" · ") || "—"}
                      </td>
                      <td className={`${TD} min-w-[10rem]`}>
                        <span className="block text-xs tabular-nums text-text-secondary">
                          {s.requiredDone} / {s.requiredTotal}
                          {s.completion !== null ? ` (${s.completion}%)` : ""}
                        </span>
                        <ProgressBar
                          size="sm"
                          value={s.requiredDone}
                          max={Math.max(1, s.requiredTotal)}
                          tone={s.requiredTotal > 0 && s.requiredDone === s.requiredTotal ? "success" : "primary"}
                          label={`Progress of ${s.name}`}
                        />
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>{s.score === null ? "—" : `${s.score}%`}</td>
                      {graded ? (
                        <td className={TD}>{s.grade ? <Badge tone={s.grade === "U" ? "warning" : "primary"}>{s.grade}</Badge> : "—"}</td>
                      ) : null}
                      <td className={`${TD} whitespace-nowrap`}>{s.lastActive ? formatDateTime(s.lastActive) : "Not started"}</td>
                      <td className={`${TD} text-right`}>
                        <CourseUnenrollButton courseId={course.id} userId={s.userId} label={s.name} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
        </Card>
      </SelectionProvider>

      {students.length > 0 && released.length > 0 ? (
        <Card>
          <CardHeader title="Item completion" subtitle="How many of these students have done each item in the open topics." />
          <CardBody>
            <ol className="space-y-4">
              {released.map((t) => (
                <li key={t.id}>
                  <h3 className="text-sm font-semibold">{t.title}</h3>
                  {t.items.length === 0 ? <p className="text-xs text-muted">No items.</p> : null}
                  <ul className="mt-2 space-y-1.5">
                    {t.items.map((i) => {
                      const n = counts.get(i.id) ?? 0;
                      return (
                        <li key={i.id} className="grid grid-cols-[minmax(0,1fr)_8rem_4rem] items-center gap-3 text-sm">
                          <span className="truncate">
                            {i.quiz ? (
                              <Link href={`/admin/courses/${course.id}/quizzes/${i.id}` as never} className="hover:text-primary hover:underline">
                                {i.title}
                              </Link>
                            ) : (
                              i.title
                            )}
                            {!i.required ? <span className="text-xs text-muted"> (optional)</span> : null}
                          </span>
                          <ProgressBar size="sm" value={n} max={Math.max(1, students.length)} label={`Done: ${i.title}`} />
                          <span className="text-right text-xs tabular-nums text-text-secondary">
                            {n} / {students.length}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ol>
          </CardBody>
        </Card>
      ) : null}

      <Card>
        <CardHeader title="Enroll students" subtitle="Only staff enroll students in a course. Each way adds the students in your scope, once." />
        <CardBody className="grid gap-8 lg:grid-cols-3">
          <section aria-label="By roll number or email">
            <h3 className="mb-2 text-sm font-semibold">By roll number or email</h3>
            <CourseEnrollByListForm courseId={course.id} />
          </section>
          <section aria-label="A whole class">
            <h3 className="mb-2 text-sm font-semibold">A whole class</h3>
            <CourseEnrollClassForm courseId={course.id} />
          </section>
          <section aria-label="A named cohort">
            <h3 className="mb-2 text-sm font-semibold">A named cohort</h3>
            <CourseEnrollCohortForm courseId={course.id} cohorts={cohorts} />
          </section>
        </CardBody>
      </Card>

      {course.status !== "PUBLISHED" ? (
        <p className="text-xs text-muted">Enrolled students see the course once it is published.</p>
      ) : null}
    </div>
  );
}

import type { Metadata } from "next";
import Link from "@/components/link";
import { BookOpenCheck } from "lucide-react";
import { Badge, Card, EmptyState, ProgressBar, pluralize } from "@recx/design";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { enrolledCourses } from "@/lib/courses/student";

export const metadata: Metadata = { title: "Courses" };

/**
 * /courses: the published courses an admin enrolled this student in. A
 * student cannot enrol themselves, so a course appears here only once their
 * department has added them.
 */
export default async function CoursesPage() {
  const user = await requireStudentSectionPage("courses");
  const courses = await enrolledCourses(user.id);

  return (
    <div>
      <h1 className="font-display text-2xl font-bold tracking-tight">Courses</h1>
      <p className="mt-1 max-w-2xl text-sm text-text-secondary">
        Courses your department enrolled you in: learning material, quizzes and coding problems, topic by topic.
      </p>

      {courses.length === 0 ? (
        <Card className="mt-6">
          <EmptyState
            icon={<BookOpenCheck className="h-7 w-7" aria-hidden />}
            title="No courses yet"
            description="When your department enrols you in a course, it appears here."
          />
        </Card>
      ) : (
        <ul className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {courses.map((course) => {
            const s = course.standing;
            const complete = s.requiredTotal > 0 && s.requiredDone === s.requiredTotal;
            return (
              <li
                key={course.slug}
                className="relative flex flex-col rounded-2xl border border-border bg-surface p-5 shadow-card transition-shadow focus-within:shadow-pop hover:shadow-pop"
              >
                <div className="flex items-start justify-between gap-3">
                  <h2 className="font-display text-base font-semibold leading-snug tracking-tight">
                    <Link
                      href={`/courses/${course.slug}`}
                      className="after:absolute after:inset-0 after:rounded-2xl after:content-[''] hover:text-primary"
                    >
                      {course.title}
                    </Link>
                  </h2>
                  <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                    {complete ? <Badge tone="success">Completed</Badge> : null}
                    {s.grade ? <Badge tone="primary">Grade {s.grade}</Badge> : null}
                  </div>
                </div>
                {course.description ? <p className="mt-2 line-clamp-3 text-sm text-text-secondary">{course.description}</p> : null}
                <p className="mt-3 text-xs text-muted">
                  {course.topics} {pluralize(course.topics, "topic")} open
                  {s.score !== null ? ` · score ${s.score}%` : null}
                </p>
                <div className="mt-auto pt-4">
                  <div className="mb-1 flex justify-between text-xs text-text-secondary">
                    <span>Progress</span>
                    <span className="tabular-nums">
                      {s.requiredDone} / {s.requiredTotal}
                    </span>
                  </div>
                  <ProgressBar
                    size="sm"
                    tone={complete ? "success" : "primary"}
                    value={s.requiredDone}
                    max={Math.max(1, s.requiredTotal)}
                    label={`Progress in ${course.title}`}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

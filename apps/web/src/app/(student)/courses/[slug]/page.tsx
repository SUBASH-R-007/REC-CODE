import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { CheckCircle2, Circle, FileText, ListChecks, Lock, PlayCircle, SquareCode } from "lucide-react";
import { Badge, Card, CardBody, DifficultyBadge, ProgressBar, StatCard } from "@recx/design";
import { COURSE_GRADE_BANDS, topicReleased } from "@recx/shared/courses";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { courseForViewer, type CourseItemView } from "@/lib/courses/student";
import { clockLabel, courseSlugOk } from "@/components/courses/format";

type Params = { params: Promise<{ slug: string }> };

export const metadata: Metadata = { title: "Course" };

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata" });

function ItemIcon({ item }: { item: CourseItemView }) {
  const cls = "h-4 w-4 shrink-0 text-text-secondary";
  if (item.kind === "QUIZ") return <ListChecks className={cls} aria-hidden />;
  if (item.kind === "PROBLEM") return <SquareCode className={cls} aria-hidden />;
  if (item.material?.kind === "VIDEO") return <PlayCircle className={cls} aria-hidden />;
  return <FileText className={cls} aria-hidden />;
}

function itemMeta(item: CourseItemView): string {
  if (item.material?.kind === "DOCUMENT") {
    return item.material.state === "READY" && item.material.pageCount
      ? `${item.material.pageCount} ${item.material.pageCount === 1 ? "page" : "pages"}`
      : "Being prepared";
  }
  if (item.material?.kind === "VIDEO") return item.material.durationSeconds ? clockLabel(item.material.durationSeconds) : "Video";
  if (item.quiz) {
    return `${item.quiz.mode === "GRADED" ? "Graded quiz" : "Practice quiz"} · ${item.quiz.questionCount} ${item.quiz.questionCount === 1 ? "question" : "questions"}`;
  }
  return "Coding problem";
}

/**
 * One course: where the student stands, and its topics in order. A topic
 * shows once it is released; one with a future date says when it opens; a
 * hidden one is not shown at all. In a sequential course, a topic after an
 * unfinished one is shown locked. The score and grade show once staff
 * publish them (lib/courses/student.ts holds them back until then).
 */
export default async function CoursePage({ params }: Params) {
  const user = await requireStudentSectionPage("courses");
  const { slug } = await params;
  if (!courseSlugOk(slug)) notFound();
  const found = await courseForViewer(user, { slug });
  if (!found) notFound();
  const { course, standing, rows, preview } = found;
  const now = new Date();

  const visibleTopics = course.topics.filter((t) => preview || !t.hidden);

  return (
    <div className="space-y-6">
      <nav aria-label="Breadcrumb" className="text-sm text-text-secondary">
        <Link href="/courses" className="hover:text-primary hover:underline">
          Courses
        </Link>
        <span aria-hidden> / </span>
        <span className="text-text">{course.title}</span>
      </nav>

      <header>
        <h1 className="font-display text-2xl font-bold tracking-tight">{course.title}</h1>
        {course.description ? <p className="mt-1 max-w-3xl whitespace-pre-wrap text-sm text-text-secondary">{course.description}</p> : null}
        {preview ? (
          <p className="mt-3 rounded-xl border border-info/30 bg-info-subtle px-3 py-2 text-sm">
            Staff preview{course.status !== "PUBLISHED" ? ` of a ${course.status.toLowerCase()} course` : ""}: hidden and unreleased topics are shown, and nothing you do here is recorded.
          </p>
        ) : null}
        {course.sequential ? <p className="mt-2 text-xs text-muted">Topics open in order: finish the required items of one to open the next.</p> : null}
      </header>

      <div className={`grid gap-4 ${course.grades === "SHOWN" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        <StatCard
          label="Progress"
          value={standing.completion === null ? "—" : `${standing.completion}%`}
          hint={`${standing.requiredDone} of ${standing.requiredTotal} required items`}
        />
        {course.grades === "HIDDEN" ? (
          <StatCard label="Score and grade" value="Not published yet" hint="They appear here once your department publishes them." />
        ) : (
          <StatCard label="Score" value={standing.score === null ? "—" : `${standing.score}%`} hint="Graded quizzes and coding problems" />
        )}
        {course.grades === "SHOWN" ? (
          <StatCard label="Grade" value={standing.grade ?? "—"} hint={standing.grade ? "On the topics open so far" : "Nothing graded yet"} />
        ) : null}
      </div>
      <ProgressBar
        value={standing.requiredDone}
        max={Math.max(1, standing.requiredTotal)}
        tone={standing.requiredTotal > 0 && standing.requiredDone === standing.requiredTotal ? "success" : "primary"}
        label={`Progress in ${course.title}`}
      />

      <ol className="space-y-4">
        {visibleTopics.map((topic, index) => {
          const released = topicReleased(topic, now);
          const locked = !preview && standing.locked.has(topic.id);
          const upcoming = !preview && !released;
          return (
            <li key={topic.id}>
              <Card>
                <CardBody>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="font-display text-lg font-semibold tracking-tight">
                        <span className="text-muted">{index + 1}.</span> {topic.title}
                      </h2>
                      {topic.summary ? <p className="mt-1 whitespace-pre-wrap text-sm text-text-secondary">{topic.summary}</p> : null}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {preview && topic.hidden ? <Badge tone="warning">Hidden from students</Badge> : null}
                      {topic.releaseAt && topic.releaseAt > now ? <Badge tone="info">Opens {DATE.format(topic.releaseAt)}</Badge> : null}
                      {locked ? (
                        <Badge tone="default">
                          <Lock className="h-3 w-3" aria-hidden /> Locked
                        </Badge>
                      ) : null}
                    </div>
                  </div>
                  {upcoming ? (
                    <p className="mt-3 text-sm text-text-secondary">This topic opens on {topic.releaseAt ? DATE.format(topic.releaseAt) : "a later date"}.</p>
                  ) : topic.items.length === 0 ? (
                    <p className="mt-3 text-sm text-muted">Nothing here yet.</p>
                  ) : (
                    <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
                      {topic.items.map((item) => {
                        const done = standing.done.has(item.id);
                        const best = item.quiz ? rows.quiz.get(item.id)?.bestFraction : undefined;
                        const href =
                          item.kind === "PROBLEM" && item.problem
                            ? item.problem.available
                              ? `/problems/${item.problem.slug}`
                              : null
                            : `/courses/${course.slug}/items/${item.id}`;
                        const title = (
                          <span className="flex min-w-0 items-center gap-2">
                            <ItemIcon item={item} />
                            <span className="truncate">{item.title}</span>
                          </span>
                        );
                        return (
                          <li key={item.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
                            {done ? (
                              <CheckCircle2 className="h-4 w-4 shrink-0 text-success" aria-label="Done" />
                            ) : (
                              <Circle className="h-4 w-4 shrink-0 text-muted" aria-label="Not done" />
                            )}
                            <span className="min-w-0 flex-1 font-medium">
                              {href && !locked ? (
                                <Link href={href} className="hover:text-primary hover:underline">
                                  {title}
                                </Link>
                              ) : (
                                <span className="text-text-secondary">{title}</span>
                              )}
                            </span>
                            <span className="text-xs text-muted">{itemMeta(item)}</span>
                            {item.problem ? <DifficultyBadge difficulty={item.problem.difficulty as "EASY" | "MEDIUM" | "HARD"} /> : null}
                            {best !== undefined && best !== null ? (
                              <span className="text-xs font-medium tabular-nums">Best {Math.round(best * 1000) / 10}%</span>
                            ) : null}
                            {!item.required ? <Badge tone="default">Optional</Badge> : null}
                            {item.problem && !item.problem.available ? <Badge tone="warning">Unavailable</Badge> : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </CardBody>
              </Card>
            </li>
          );
        })}
      </ol>

      <details className="rounded-xl border border-border bg-surface p-4 text-sm">
        <summary className="cursor-pointer font-medium">{course.grades === "OFF" ? "How the score works" : "How the score and grade work"}</summary>
        <div className="mt-3 space-y-2 text-text-secondary">
          <p>
            Your score counts the topics open so far. Graded quizzes count your best attempt; coding problems count once solved.
            {` Quizzes carry ${course.quizWeight}% of the score and coding problems ${100 - course.quizWeight}%`} (a course with only one of them uses that one
            alone). Practice quizzes, documents and videos count toward progress, not the score.
          </p>
          {course.grades === "OFF" ? null : (
            <p>
              Grade scale:{" "}
              {COURSE_GRADE_BANDS.map((b, i, all) => {
                const next = all[i - 1];
                return `${b.grade} ${next ? `${b.from}–${next.from - 1}` : `${b.from}+`}`;
              }).join(" · ")}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}

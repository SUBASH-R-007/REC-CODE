import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { EyeOff, FileText, GraduationCap, ListChecks, PlayCircle, SquareCode, Users } from "lucide-react";
import { Badge, ButtonLink, Card, CardBody, CardHeader } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { getAdminCourse, listCourseOptions, type AdminCourseItem } from "@/server/queries/admin-courses";
import { AdminPageHeader, formatDateTime, istLocalInput } from "@/components/admin/admin-ui";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { CourseSettingsForm, CourseStatusPanel, DeleteCourseForm } from "@/components/admin/courses/course-forms";
import { SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { BulkCourseItemsBar } from "@/components/admin/courses/bulk-courses";
import { CopyTopicForm, DuplicateCourseForm } from "@/components/admin/courses/course-tools";
import { CourseGradesBadge, CourseStatusBadge, fileSize } from "@/components/admin/courses/course-badges";
import {
  AddItemPanel,
  AddTopicForm,
  ItemEditForm,
  ItemToolbar,
  RetryMaterialButton,
  TopicEditForm,
  TopicToolbar,
} from "@/components/admin/courses/topic-editor";
import { clockLabel } from "@/components/courses/format";

export const metadata: Metadata = { title: "Edit course" };

type Params = Promise<{ id: string }>;

function ItemIcon({ item }: { item: AdminCourseItem }) {
  const cls = "h-4 w-4 shrink-0 text-text-secondary";
  if (item.kind === "QUIZ") return <ListChecks className={cls} aria-hidden />;
  if (item.kind === "PROBLEM") return <SquareCode className={cls} aria-hidden />;
  if (item.material?.kind === "VIDEO") return <PlayCircle className={cls} aria-hidden />;
  return <FileText className={cls} aria-hidden />;
}

function ItemDetail({ item, courseId }: { item: AdminCourseItem; courseId: string }) {
  if (item.material) {
    const m = item.material;
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
        <span className="font-mono">{m.fileName}</span>
        <span>{fileSize(m.bytes)}</span>
        {m.state === "PENDING" ? <Badge tone="info">Preparing pages…</Badge> : null}
        {m.state === "FAILED" ? <Badge tone="danger">Could not be prepared</Badge> : null}
        {m.state === "READY" && m.kind === "DOCUMENT" ? (
          <span>
            {m.pageCount} {m.pageCount === 1 ? "page" : "pages"} · {m.minSeconds > 0 ? `${clockLabel(m.minSeconds)} minimum` : "no minimum time"}
          </span>
        ) : null}
        {m.state === "READY" && m.kind === "VIDEO" && m.durationSeconds ? <span>{clockLabel(m.durationSeconds)} · done at 90% watched</span> : null}
      </span>
    );
  }
  if (item.quiz) {
    const q = item.quiz;
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
        <Badge tone={q.mode === "GRADED" ? "primary" : "info"}>{q.mode === "GRADED" ? "Graded" : "Practice"}</Badge>
        <span>
          {q.questions} {q.questions === 1 ? "question" : "questions"}
          {q.mode === "GRADED" ? ` · ${q.maxAttempts === null ? "unlimited attempts" : `${q.maxAttempts} ${q.maxAttempts === 1 ? "attempt" : "attempts"}`}` : ""}
          {q.timeLimitMinutes ? ` · ${q.timeLimitMinutes} min` : ""}
        </span>
        {q.questions === 0 ? <Badge tone="warning">No questions yet</Badge> : null}
        <Link href={`/admin/courses/${courseId}/quizzes/${item.id}` as never} className="font-medium text-primary hover:underline">
          Questions and results
        </Link>
      </span>
    );
  }
  if (item.problem) {
    const p = item.problem;
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-secondary">
        <span className="font-mono">{p.displayCode}</span>
        {p.visibility === "COURSE" ? (
          <Badge tone="accent">
            <GraduationCap className="h-3 w-3" aria-hidden /> Course only
          </Badge>
        ) : null}
        {p.visibility === "HIDDEN" ? (
          <Badge tone="warning">
            <EyeOff className="h-3 w-3" aria-hidden /> Hidden: students cannot open it
          </Badge>
        ) : null}
        {p.status !== "PUBLISHED" ? <Badge tone="warning">Not published</Badge> : null}
        <Link href={`/problems/${p.slug}` as never} className="font-medium text-primary hover:underline">
          Open
        </Link>
      </span>
    );
  }
  return null;
}

/**
 * Edit one course: its state, its topics in order and what is in each, and
 * its settings. Students and grades are on the Students page.
 */
export default async function AdminCoursePage({ params }: { params: Params }) {
  const { scope } = await requireAdminScopePage();
  const { id } = await params;
  if (!/^[a-z0-9]{1,64}$/.test(id)) notFound();
  const [course, options] = await Promise.all([getAdminCourse(scope, id), listCourseOptions()]);
  if (!course) notFound();
  // This course first, and offered even when it is archived.
  const copyTargets = [{ id: course.id, title: course.title }, ...options.filter((c) => c.id !== course.id)];
  const now = new Date();
  const preparing = course.topics.some((t) => t.items.some((i) => i.material?.state === "PENDING"));

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={course.title}
        back={{ href: "/admin/courses", label: "All courses" }}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <CourseStatusBadge status={course.status} />
            <CourseGradesBadge grades={course.grades} />
            <span className="font-mono text-xs">{course.slug}</span>
            {course.sequential ? <Badge tone="info">Topics open in order</Badge> : null}
          </span>
        }
        actions={
          <>
            <ButtonLink href={`/admin/courses/${course.id}/students`} variant="primary" size="sm">
              <Users className="h-4 w-4" aria-hidden /> Students and grades ({course.enrolled})
            </ButtonLink>
            <ButtonLink href={`/courses/${course.slug}`} variant="outline" size="sm">
              Preview as a student
            </ButtonLink>
          </>
        }
      />

      {preparing ? <AutoRefresh updatedLabel="Documents are being turned into pages" intervalMs={8_000} /> : null}

      <Card>
        <CardHeader title="State" />
        <CardBody>
          <CourseStatusPanel courseId={course.id} status={course.status} />
        </CardBody>
      </Card>

      <section aria-labelledby="course-topics" className="space-y-4">
        <h2 id="course-topics" className="font-display text-lg font-semibold">
          Topics
        </h2>
        {course.topics.length === 0 ? <p className="text-sm text-text-secondary">No topics yet. Add the first one below.</p> : null}
        <SelectionProvider rows={course.topics.flatMap((t) => t.items.map((i) => ({ id: i.id, label: i.title })))}>
          <BulkCourseItemsBar topics={course.topics.map((t, i) => ({ id: t.id, title: `${i + 1}. ${t.title}` }))} />
          {course.topics.map((topic, ti) => (
            <Card key={topic.id}>
              <CardBody className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="font-display text-base font-semibold">
                      <span className="text-muted">{ti + 1}.</span> {topic.title}
                    </h3>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {topic.hidden ? (
                        <Badge tone="warning">
                          <EyeOff className="h-3 w-3" aria-hidden /> Hidden from students
                        </Badge>
                      ) : null}
                      {topic.releaseAt ? (
                        <Badge tone={topic.releaseAt > now ? "info" : "default"}>
                          {topic.releaseAt > now ? "Opens" : "Opened"} {formatDateTime(topic.releaseAt)}
                        </Badge>
                      ) : null}
                    </div>
                    {topic.summary ? <p className="mt-1 whitespace-pre-wrap text-sm text-text-secondary">{topic.summary}</p> : null}
                  </div>
                  <TopicToolbar
                    topicId={topic.id}
                    title={topic.title}
                    hidden={topic.hidden}
                    first={ti === 0}
                    last={ti === course.topics.length - 1}
                    itemCount={topic.items.length}
                  />
                </div>
                <details className="rounded-xl border border-border p-3">
                  <summary className="cursor-pointer text-sm font-medium">Edit topic and release date</summary>
                  <div className="mt-3">
                    <TopicEditForm
                      topicId={topic.id}
                      title={topic.title}
                      summary={topic.summary}
                      releaseAtLocal={topic.releaseAt ? istLocalInput(topic.releaseAt) : ""}
                    />
                  </div>
                </details>
                <details className="rounded-xl border border-border p-3">
                  <summary className="cursor-pointer text-sm font-medium">Copy this topic</summary>
                  <div className="mt-3">
                    <CopyTopicForm topicId={topic.id} title={topic.title} courseId={course.id} courses={copyTargets} />
                  </div>
                </details>
                {topic.items.length > 0 ? (
                  <ul className="divide-y divide-border rounded-xl border border-border">
                    {topic.items.map((item, ii) => (
                      <li key={item.id} className="space-y-2 px-4 py-3">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <p className="flex items-center gap-2 text-sm font-medium">
                              <SelectRow id={item.id} />
                              <ItemIcon item={item} />
                              <span className="truncate">{item.title}</span>
                              {!item.required ? <Badge tone="default">Optional</Badge> : null}
                              {item.hidden ? (
                                <Badge tone="warning">
                                  <EyeOff className="h-3 w-3" aria-hidden /> Hidden from students
                                </Badge>
                              ) : null}
                            </p>
                            <ItemDetail item={item} courseId={course.id} />
                            {item.material?.state === "FAILED" ? (
                              <div className="flex flex-wrap items-center gap-2 text-xs text-danger">
                                <span>{item.material.failure ?? "The converter could not read this file."}</span>
                                <RetryMaterialButton itemId={item.id} />
                              </div>
                            ) : null}
                          </div>
                          <ItemToolbar itemId={item.id} title={item.title} hidden={item.hidden} first={ii === 0} last={ii === topic.items.length - 1} />
                        </div>
                        <details>
                          <summary className="cursor-pointer text-xs text-text-secondary">Edit</summary>
                          <div className="mt-2">
                            <ItemEditForm
                              itemId={item.id}
                              title={item.title}
                              required={item.required}
                              minSeconds={item.material?.kind === "DOCUMENT" ? item.material.minSeconds : null}
                            />
                          </div>
                        </details>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <AddItemPanel topicId={topic.id} />
              </CardBody>
            </Card>
          ))}
        </SelectionProvider>
        <Card>
          <CardBody>
            <AddTopicForm courseId={course.id} />
          </CardBody>
        </Card>
      </section>

      <Card>
        <CardHeader title="Settings" />
        <CardBody>
          <CourseSettingsForm
            courseId={course.id}
            title={course.title}
            description={course.description}
            sequential={course.sequential}
            quizWeight={course.quizWeight}
            grades={course.grades}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Duplicate" subtitle="For another batch or section, or to try changes without touching this one." />
        <CardBody>
          <DuplicateCourseForm courseId={course.id} title={course.title} />
        </CardBody>
      </Card>

      {course.status === "DRAFT" ? (
        <Card>
          <CardHeader title="Delete" />
          <CardBody>
            <DeleteCourseForm courseId={course.id} title={course.title} enrolled={course.enrolled} />
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}

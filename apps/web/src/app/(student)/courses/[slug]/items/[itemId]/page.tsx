import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound, redirect } from "next/navigation";
import { ChevronLeft, ChevronRight, Lock } from "lucide-react";
import { Card, EmptyState } from "@recx/design";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { itemForViewer, type CourseItemView, type ViewerItem } from "@/lib/courses/student";
import { ownMaterialProgress } from "@/lib/courses/progress";
import { quizState } from "@/lib/courses/quiz";
import { DocumentViewer } from "@/components/courses/document-viewer";
import { VideoPlayer } from "@/components/courses/video-player";
import { QuizPanel } from "@/components/courses/quiz-panel";
import { courseSlugOk, idOk } from "@/components/courses/format";

type Params = { params: Promise<{ slug: string; itemId: string }> };

export const metadata: Metadata = { title: "Course" };

/** The items before and after this one that the viewer can open, in course order. */
function neighbours(found: ViewerItem): { prev: CourseItemView | null; next: CourseItemView | null } {
  const open = found.course.topics
    .filter((t) => found.preview || (found.standing.released.has(t.id) && !found.standing.locked.has(t.id)))
    .flatMap((t) => t.items)
    .filter((i) => i.kind !== "PROBLEM");
  const at = open.findIndex((i) => i.id === found.item.id);
  return { prev: at > 0 ? open[at - 1]! : null, next: at >= 0 && at < open.length - 1 ? open[at + 1]! : null };
}

/**
 * One item of a course: a document, a video or a quiz. (A coding problem
 * opens in the normal problem workspace, so this page sends it there.)
 * Reached only through the course: a viewer who may not see the course, or
 * a topic that is hidden or not yet released, gets a 404; a topic a
 * sequential course keeps closed says so.
 */
export default async function CourseItemPage({ params }: Params) {
  const user = await requireStudentSectionPage("courses");
  const { slug, itemId } = await params;
  if (!courseSlugOk(slug) || !idOk(itemId)) notFound();
  const found = await itemForViewer(user, itemId);
  if (!found || found.course.slug !== slug) notFound();
  const { course, topic, item, preview, locked } = found;
  if (item.kind === "PROBLEM") {
    if (item.problem?.available && !locked) redirect(`/problems/${item.problem.slug}`);
    notFound();
  }
  const done = found.standing.done.has(item.id);
  const { prev, next } = neighbours(found);
  const hrefOf = (i: CourseItemView) => `/courses/${course.slug}/items/${i.id}`;

  let body: React.ReactNode;
  if (locked) {
    body = (
      <Card>
        <EmptyState
          icon={<Lock className="h-7 w-7" aria-hidden />}
          title="This topic is locked"
          description="This course opens its topics in order. Finish the required items of the earlier topics to open this one."
        />
      </Card>
    );
  } else if (item.material) {
    const m = item.material;
    const progress = preview ? { activeSeconds: 0, pagesSeen: [], done: false } : await ownMaterialProgress(user.id, item.id);
    if (m.state !== "READY") {
      body = (
        <Card>
          <EmptyState
            title={m.state === "FAILED" ? "This material could not be prepared" : "This material is being prepared"}
            description={
              m.state === "FAILED"
                ? "Your department has been told. Please check back later."
                : "A document is turned into pages after it is uploaded. Please check back in a few minutes."
            }
          />
        </Card>
      );
    } else if (m.kind === "DOCUMENT" && m.pageCount) {
      body = (
        <DocumentViewer
          itemId={item.id}
          title={item.title}
          pageCount={m.pageCount}
          minSeconds={m.minSeconds}
          initial={{ activeSeconds: progress.activeSeconds, pagesSeen: progress.pagesSeen, done: progress.done }}
          preview={preview}
        />
      );
    } else if (m.kind === "VIDEO" && m.durationSeconds) {
      body = (
        <VideoPlayer
          itemId={item.id}
          title={item.title}
          durationSeconds={m.durationSeconds}
          initial={{ activeSeconds: progress.activeSeconds, done: progress.done }}
          preview={preview}
        />
      );
    } else {
      notFound();
    }
  } else if (item.quiz) {
    const state = await quizState(user, item.quiz.id);
    const attemptProps = (a: NonNullable<typeof state.running>) => ({
      id: a.id,
      deadlineAt: a.deadlineAt?.toISOString() ?? null,
      submittedAt: a.submittedAt?.toISOString() ?? null,
      score: a.score,
      maxScore: a.maxScore,
      questions: a.questions,
    });
    body = (
      <QuizPanel
        itemId={item.id}
        mode={state.mode}
        questionCount={item.quiz.questionCount}
        maxAttempts={state.maxAttempts}
        attemptsUsed={state.attemptsUsed}
        attemptsLeft={state.attemptsLeft}
        timeLimitMinutes={state.timeLimitMinutes}
        passPercent={state.passPercent}
        revealAnswers={state.revealAnswers}
        running={state.running ? attemptProps(state.running) : null}
        overdueId={state.overdueId}
        history={state.history.map((h) => ({ ...h, submittedAt: h.submittedAt.toISOString() }))}
        last={state.last ? attemptProps(state.last) : null}
        preview={preview}
        locked={locked}
      />
    );
  } else {
    notFound();
  }

  return (
    <div className="space-y-4">
      <nav aria-label="Breadcrumb" className="text-sm text-text-secondary">
        <Link href="/courses" className="hover:text-primary hover:underline">
          Courses
        </Link>
        <span aria-hidden> / </span>
        <Link href={`/courses/${course.slug}`} className="hover:text-primary hover:underline">
          {course.title}
        </Link>
        <span aria-hidden> / </span>
        <span>{topic.title}</span>
      </nav>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="font-display text-2xl font-bold tracking-tight">{item.title}</h1>
        <span className="text-sm text-text-secondary">
          {done ? "Done" : item.required ? "Required" : "Optional"}
        </span>
      </header>
      {body}
      <nav aria-label="Course items" className="flex flex-wrap justify-between gap-2 pt-2 text-sm">
        {prev ? (
          <Link href={hrefOf(prev)} className="inline-flex items-center gap-1 text-text-secondary hover:text-primary">
            <ChevronLeft className="h-4 w-4" aria-hidden /> {prev.title}
          </Link>
        ) : (
          <span />
        )}
        {next ? (
          <Link href={hrefOf(next)} className="inline-flex items-center gap-1 text-text-secondary hover:text-primary">
            {next.title} <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        ) : (
          <Link href={`/courses/${course.slug}`} className="inline-flex items-center gap-1 text-text-secondary hover:text-primary">
            Back to the course <ChevronRight className="h-4 w-4" aria-hidden />
          </Link>
        )}
      </nav>
      <p className="hidden print:block">Printing course material is not available.</p>
    </div>
  );
}

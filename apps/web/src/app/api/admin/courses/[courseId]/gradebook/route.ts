import { csvCell } from "@recx/shared";
import { topicReleased } from "@recx/shared/courses";
import { audit } from "@/lib/audit";
import { requireAdminScopeAction } from "@/lib/auth/scope";
import { isEmptyScope } from "@/lib/auth/scope-where";
import { AppError } from "@/lib/errors";
import { courseGradebook } from "@/server/queries/admin-courses";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/courses/<courseId>/gradebook — a course's gradebook as a
 * CSV (December 2026): one row per enrolled student in the actor's scope,
 * with progress, score, grade and the best percentage on each graded quiz.
 *
 * Every enrolled student, whatever page or filter the gradebook shows, read
 * the way the page reads them (admin-courses#gradebookRows), so an ADMIN with
 * one department exports one department; audited before the file is built; and
 * the first line names the course, who exported it and when, so a file found
 * later can say where it came from. A course that gives no grades has no
 * grade column. Only released topics count, as on the
 * page and the student's own view.
 */
export async function GET(_request: Request, context: { params: Promise<{ courseId: string }> }): Promise<Response> {
  let actorId: string;
  let actorLabel: string;
  let scope: Awaited<ReturnType<typeof requireAdminScopeAction>>["scope"];
  try {
    const guard = await requireAdminScopeAction();
    actorId = guard.user.id;
    actorLabel = `${guard.user.collegeId} (${guard.user.firstName} ${guard.user.lastName})`.trim();
    scope = guard.scope;
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    throw error;
  }

  const { courseId } = await context.params;
  if (!/^[a-z0-9]{1,64}$/.test(courseId)) return Response.json({ error: "That course was not found." }, { status: 404 });
  if (isEmptyScope(scope)) {
    return Response.json(
      { error: "You have no student scope, so there is nothing to export. Ask a super-admin for a grant." },
      { status: 403 },
    );
  }

  const now = new Date();
  const book = await courseGradebook(scope, courseId, now);
  if (!book) return Response.json({ error: "That course was not found." }, { status: 404 });

  await audit({
    actorId,
    action: "course.gradebook.exported",
    entityType: "Course",
    entityId: book.course.id,
    sensitivity: "SENSITIVE",
    metadata: { slug: book.course.slug, rows: book.students.length },
  });

  const gradedQuizzes = book.course.topics
    .filter((t) => topicReleased(t, now))
    .flatMap((t) => t.items)
    .filter((i) => !i.hidden && i.quiz?.mode === "GRADED");

  const graded = book.course.grades !== "OFF";
  const at = now.toISOString();
  const header = [
    "roll_number",
    "name",
    "department",
    "batch",
    "section",
    "account_status",
    "enrolled_at",
    "required_done",
    "required_total",
    "completion_percent",
    "score_percent",
    ...(graded ? ["grade"] : []),
    "last_active",
    ...gradedQuizzes.map((q) => `quiz: ${q.title}`),
  ];
  const lines = [
    `# REC Code · ${book.course.title} (${book.course.slug}) · exported ${at} by ${actorLabel} · ${book.students.length} enrolled in your scope`,
    header.map(csvCell).join(","),
    ...book.students.map((s) =>
      [
        s.collegeId,
        s.name,
        s.departmentCode ?? "",
        s.batchYear ?? "",
        s.section ?? "",
        s.status,
        s.enrolledAt.toISOString(),
        s.requiredDone,
        s.requiredTotal,
        s.completion ?? "",
        s.score ?? "",
        ...(graded ? [s.grade ?? ""] : []),
        s.lastActive?.toISOString() ?? "",
        ...gradedQuizzes.map((q) => s.quizBest.get(q.id) ?? ""),
      ]
        .map(csvCell)
        .join(","),
    ),
  ];

  const filename = `recx-course-${book.course.slug}-${at.slice(0, 10)}.csv`;
  return new Response(`${lines.join("\r\n")}\r\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}

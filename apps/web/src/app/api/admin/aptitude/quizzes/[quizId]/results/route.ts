import { csvCell } from "@recx/shared";
import { APTITUDE_QUIZ_ENDING_LABEL } from "@recx/shared/aptitude-quiz";
import { formatDateTime, istLocalInput } from "@/components/admin/admin-ui";
import { audit } from "@/lib/audit";
import { requireAdminScopeAction } from "@/lib/auth/scope";
import { isEmptyScope } from "@/lib/auth/scope-where";
import { AppError } from "@/lib/errors";
import { aptitudeQuizResults } from "@/server/queries/admin-aptitude-quiz-results";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/aptitude/quizzes/<quizId>/results — a quiz's results as a
 * CSV (December 2026): each student's best attempt, in the actor's scope, by
 * the same read as the page. Audited, and the first line says where the file
 * came from.
 */
export async function GET(_request: Request, context: { params: Promise<{ quizId: string }> }): Promise<Response> {
  let guard: Awaited<ReturnType<typeof requireAdminScopeAction>>;
  try {
    guard = await requireAdminScopeAction();
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    throw error;
  }
  const { quizId } = await context.params;
  if (!/^[a-z0-9]{1,64}$/.test(quizId)) return Response.json({ error: "That quiz was not found." }, { status: 404 });
  if (isEmptyScope(guard.scope)) {
    return Response.json(
      { error: "You have no student scope, so there is nothing to export. Ask a super-admin for a grant." },
      { status: 403 },
    );
  }
  const now = new Date();
  const results = await aptitudeQuizResults(guard.scope, quizId, now, 20_000);
  if (!results) return Response.json({ error: "That quiz was not found." }, { status: 404 });

  await audit({
    actorId: guard.user.id,
    action: "aptitude.quiz.results_exported",
    entityType: "AptitudeQuiz",
    entityId: quizId,
    sensitivity: "SENSITIVE",
    metadata: { title: results.quiz.title, rows: results.students.length, notStarted: results.notStarted.total },
  });

  const header = [
    "roll_number", "name", "department", "batch", "section", "status", "percent", "marks", "out_of",
    "right", "wrong", "blank", "passed", "attempts", "times_left_window", "started_at", "ended_at", "how_it_ended",
  ];
  const who = (s: (typeof results.notStarted.shown)[number]) => [s.collegeId, s.name, s.departmentCode ?? "", s.batchYear ?? "", s.section ?? ""];
  const rows = [
    ...results.students.map((s) => [
      ...who(s),
      s.running ? "taking it" : "finished",
      ...(s.best
        ? [s.best.percent, s.best.score, s.best.maxScore, s.best.correct, s.best.wrong, s.best.blank, s.best.percent >= results.quiz.passPercent ? "yes" : "no"]
        : ["", "", "", "", "", "", ""]),
      s.attempts,
      s.leaves,
      s.best ? formatDateTime(s.best.startedAt) : "",
      s.best ? formatDateTime(s.best.submittedAt) : "",
      s.best ? APTITUDE_QUIZ_ENDING_LABEL[s.best.ending] : "",
    ]),
    ...results.notStarted.shown.map((s) => [...who(s), "not started"]),
  ];
  const partial = results.truncated || results.notStarted.total > results.notStarted.shown.length;
  const lines = [
    // Titles are typed by staff: kept to one line, so the comment stays one line.
    `# REC Code · ${results.quiz.title.replace(/\s+/g, " ")} · exported ${formatDateTime(now)} by ${guard.user.collegeId}${partial ? ` · not everybody is listed: ${results.notStarted.total} have not started` : ""}`,
    header.map(csvCell).join(","),
    ...rows.map((r) => r.map(csvCell).join(",")),
  ];
  return new Response(`${lines.join("\r\n")}\r\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="recx-quiz-${quizId}-${istLocalInput(now).slice(0, 10)}.csv"`,
      "cache-control": "no-store",
    },
  });
}

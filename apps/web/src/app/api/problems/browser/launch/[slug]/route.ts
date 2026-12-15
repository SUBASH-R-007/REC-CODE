import { examBrowserLaunchUrl } from "@recx/shared";
import { requireActionUser } from "@/lib/auth/guards";
import { audit } from "@/lib/audit";
import { db } from "@/lib/db";
import { mayOpenProblemById } from "@/lib/problems/visibility";
import { AppError } from "@/lib/errors";
import { mintLaunchToken } from "@/lib/exam/exam-browser";
import { pageRequest } from "@/lib/exam/containment";
import { assertStudentSection } from "@/lib/student-tabs";

/**
 * Launch REC Exam Browser for one practice problem whose lockdown is RECX
 * (December 2026). The paper's launch route is the model: a single-use,
 * five-minute token, exchanged by the application for a sitting key and a
 * window session that opens on `/problems/<slug>`. Unlike a paper's, it is
 * offered only for a problem actually set to RECX: a practice problem has no
 * hall to test before the day.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" } as const;

export async function POST(_request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  let userId: string;
  try {
    const actor = await requireActionUser();
    await assertStudentSection(actor, "problems");
    userId = actor.id;
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: error.message }, { status: error.status, headers: noStore });
    }
    throw error;
  }

  const { slug } = await context.params;
  const problem = await db.problem.findUnique({
    where: { slug },
    select: { id: true, status: true, lockdown: true },
  });
  if (
    !problem ||
    problem.status !== "PUBLISHED" ||
    problem.lockdown !== "RECX" ||
    !(await mayOpenProblemById(userId, problem.id))
  ) {
    return Response.json({ error: "That problem was not found." }, { status: 404, headers: noStore });
  }

  const { token, expiresAt } = await mintLaunchToken({ userId, problemId: problem.id });

  await audit({
    actorId: userId,
    action: "exam.browser.launch_minted",
    entityType: "Problem",
    entityId: problem.id,
    sensitivity: "SECURITY",
    metadata: { lockdown: problem.lockdown },
  });

  const here = await pageRequest(`/problems/${slug}`);
  return Response.json(
    { launchUrl: examBrowserLaunchUrl({ origin: new URL(here.url).origin, token }), expiresAt: expiresAt.toISOString() },
    { headers: noStore },
  );
}

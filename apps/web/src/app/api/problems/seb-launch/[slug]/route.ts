import { requireActionUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { sebLaunchFor } from "@/lib/exam/seb-launch";
import { mayOpenProblemById } from "@/lib/problems/visibility";
import { assertStudentSection } from "@/lib/student-tabs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" } as const;

/**
 * POST: the link behind "Open in Safe Exam Browser" on a practice problem an
 * admin has set to it, carrying a one-time sign-in code for the student who
 * pressed it (lib/exam/seb-launch.ts).
 */
export async function POST(_request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  try {
    const actor = await requireActionUser();
    await assertStudentSection(actor, "problems");
    const { slug } = await context.params;
    const problem = await db.problem.findUnique({
      where: { slug },
      select: { id: true, slug: true, status: true, lockdown: true },
    });
    if (
      !problem ||
      problem.status !== "PUBLISHED" ||
      problem.lockdown !== "SEB" ||
      !(await mayOpenProblemById(actor.id, problem.id))
    ) {
      return Response.json({ error: "That problem was not found." }, { status: 404, headers: noStore });
    }
    const { launchUrl, expiresAt } = await sebLaunchFor({ target: "problem", slug: problem.slug, id: problem.id, userId: actor.id });
    return Response.json({ launchUrl, expiresAt: expiresAt.toISOString() }, { headers: noStore });
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers: noStore });
  }
}

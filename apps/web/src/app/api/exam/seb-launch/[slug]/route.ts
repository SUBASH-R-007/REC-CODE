import { requireActionUser } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { sebLaunchFor } from "@/lib/exam/seb-launch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" } as const;

/**
 * POST: the link behind "Open in Safe Exam Browser" on a paper's readiness
 * page, carrying a one-time sign-in code for the student who pressed it
 * (lib/exam/seb-launch.ts). Made per press, never on the page.
 */
export async function POST(_request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  try {
    const actor = await requireActionUser();
    const { slug } = await context.params;
    const paper = await db.assessment.findUnique({
      where: { slug },
      select: { id: true, slug: true, status: true, proctorMode: true },
    });
    if (!paper || paper.status === "DRAFT" || paper.proctorMode !== "KIOSK_SEB") {
      return Response.json({ error: "That assessment was not found." }, { status: 404, headers: noStore });
    }
    const { launchUrl, expiresAt } = await sebLaunchFor({ target: "assessment", slug: paper.slug, id: paper.id, userId: actor.id });
    return Response.json({ launchUrl, expiresAt: expiresAt.toISOString() }, { headers: noStore });
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    return Response.json({ error: error.message }, { status: error.status, headers: noStore });
  }
}

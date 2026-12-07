import { buildSebConfig, sebProblemConfigOptions } from "@recx/shared";
import { getCurrentUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requestOrigin } from "@/lib/exam/request-url";
import { SEB_CONFIG_TOKEN_PARAM, problemSebConfigTokenValid } from "@/lib/exam/seb-config-link";

/**
 * The Safe Exam Browser file for one practice problem whose lockdown is SEB
 * (December 2026). The paper's route (`api/exam/seb-config/[slug]`) is the
 * model, and the reasons are the same: SEB fetches a `sebs://` link ITSELF,
 * with none of the browser's cookies, so the gate page mints a token into
 * the link (under the problem's own label); a signed-in browser may also
 * download it directly. What it serves is a start URL and browser settings
 * -- no statement, no tests, nothing a token could leak.
 *
 * Only for a published problem that is actually set to SEB: a file for a
 * problem that does not need one is a file nobody should be handed.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await context.params;
  const url = new URL(request.url);
  const token = url.searchParams.get(SEB_CONFIG_TOKEN_PARAM);
  const allowed = token !== null ? problemSebConfigTokenValid(slug, token) : (await getCurrentUser()) !== null;
  if (!allowed) {
    return Response.json(
      {
        error:
          token !== null
            ? "This link has expired. Reload the problem page and open Safe Exam Browser from there again."
            : "Sign in to download this file.",
      },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const problem = await db.problem.findUnique({
    where: { slug },
    select: { slug: true, status: true, lockdown: true },
  });
  if (!problem || problem.status !== "PUBLISHED" || problem.lockdown !== "SEB") {
    return Response.json({ error: "That problem was not found." }, { status: 404 });
  }

  // From the host the browser asked for, as for a paper: the server derives
  // this file's Config Key from the same origin (lib/problems/lockdown.ts).
  const origin = requestOrigin(request, env().APP_URL);
  const config = buildSebConfig(sebProblemConfigOptions(origin, problem.slug));

  return new Response(config, {
    headers: {
      "content-type": "application/seb",
      "content-disposition": `attachment; filename="${problem.slug}.seb"`,
      "cache-control": "no-store",
    },
  });
}

import { buildSebConfig, sebConfigOptionsFor } from "@recx/shared";
import { getCurrentUser } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { requestOrigin } from "@/lib/exam/request-url";
import { SEB_CONFIG_TOKEN_PARAM, sebConfigTokenValid } from "@/lib/exam/seb-config-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/exam/seb-config/[slug] — the .seb file for a kiosk paper
 * (Phase 12y.8).
 *
 * The slug comes last because `app/api/exam/[attemptId]` already owns the
 * dynamic segment at that level, and Next refuses two different names for
 * one position ("You cannot use different slug names for the same dynamic
 * path"). The first draft put it at `/api/exam/[slug]/seb-config` and the
 * dev server answered every request to it with a 404 while logging that
 * sentence — which is how it was found.
 *
 * A paper set to KIOSK_SEB refused every candidate with "open the exam
 * from the .seb file your department gave you", and nothing in this
 * product produced such a file. This does: a configuration naming THIS
 * deployment's start URL, served so that one link on the readiness page
 * opens Safe Exam Browser on the right exam.
 *
 * Who may have it: a signed-in session (the "Download the .seb file"
 * link), or a request carrying the readiness page's signed link token
 * (`?t=`, lib/exam/seb-config-link.ts) — which is the only way the "Open in
 * Safe Exam Browser" link can work, because SEB fetches the file itself
 * with no cookies. Before the token, that fetch was redirected to the
 * sign-in page and SEB received HTML instead of settings. Anything else gets
 * a plain 401 rather than a redirect: a client that downloads configuration
 * should never be handed a web page and asked to make sense of it.
 *
 * Not scoped any harder than that on purpose: it carries no questions, no
 * answers and no keys — the settings SEB needs and nothing else — and a
 * candidate who cannot sit the paper gains nothing by holding it.
 *
 * Offered for any paper rather than only a kiosk one: an invigilator
 * testing a hall before the day needs the file before the mode is final,
 * and a paper that is not KIOSK_SEB simply never checks the keys.
 */
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }): Promise<Response> {
  const { slug } = await context.params;
  const url = new URL(request.url);
  const token = url.searchParams.get(SEB_CONFIG_TOKEN_PARAM);
  const allowed = token !== null ? sebConfigTokenValid(slug, token) : (await getCurrentUser()) !== null;
  if (!allowed) {
    return Response.json(
      {
        error:
          token !== null
            ? "This exam link has expired. Reload the readiness page and open Safe Exam Browser from there again."
            : "Sign in to download this exam file.",
      },
      { status: 401, headers: { "cache-control": "no-store" } },
    );
  }

  const paper = await db.assessment.findUnique({
    where: { slug },
    select: { slug: true, status: true },
  });
  if (!paper || paper.status === "DRAFT") {
    return Response.json({ error: "That assessment was not found." }, { status: 404 });
  }

  /**
   * Built from the host the browser asked for, not from `APP_URL` — and
   * not from `request.url` either, whose host Next rewrites (a request to
   * `127.0.0.1` arrives as `localhost`; lib/exam/request-url.ts). SEB
   * hashes the URLs it requests, and the server derives this file's Config
   * Key from the same origin (`sebKeySetsFor`), so the file must name the
   * host the candidate actually reached.
   */
  const origin = requestOrigin(request, env().APP_URL);
  const config = buildSebConfig(sebConfigOptionsFor(origin, paper.slug));

  return new Response(config, {
    headers: {
      // SEB's own media type. A browser that does not know it downloads
      // the file, which is the fallback the readiness page points at.
      "content-type": "application/seb",
      "content-disposition": `attachment; filename="${paper.slug}.seb"`,
      "cache-control": "no-store",
    },
  });
}

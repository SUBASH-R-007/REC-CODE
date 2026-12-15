import { requireActionUser } from "@/lib/auth/guards";
import { materialPingSchema, recordMaterialPing } from "@/lib/courses/progress";
import { AppError } from "@/lib/errors";
import { readJsonBody } from "@/lib/http/body";
import { isSameOrigin } from "@/lib/help/same-origin";
import { assertStudentSection } from "@/lib/student-tabs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/courses/progress — a learning material's heartbeat (December
 * 2026), from the document viewer or the video player. Body:
 * { itemId, seconds, pages }, as JSON by fetch or as text by
 * navigator.sendBeacon on pagehide. Cookie session; same-origin only.
 *
 *   200 { credited, activeSeconds, pagesSeen, done }   accepted
 *   202 { deferred: true, retryAfterMs }   inside the minimum gap; the viewer keeps its seconds
 *   204 staff preview: nothing is recorded
 *   400 malformed · 401 signed out · 403 cross-site, tab hidden, or a locked topic · 404 not theirs
 *
 * Crediting, its caps and "done" live in src/lib/courses/progress.ts.
 */

/** A ping with every page of the largest document is about 3 KB. */
const MAX_BODY_BYTES = 8_192;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json({ error: "Cross-site requests are not accepted." }, 403);

  let viewer: { id: string; role: Parameters<typeof recordMaterialPing>[0]["role"] };
  try {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    viewer = { id: user.id, role: user.role };
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    throw error;
  }

  const read = await readJsonBody(request, MAX_BODY_BYTES);
  const parsed = materialPingSchema.safeParse(read.ok ? read.value : undefined);
  if (!parsed.success) return json({ error: "That progress ping is not valid." }, 400);

  const outcome = await recordMaterialPing(viewer, parsed.data);
  switch (outcome.status) {
    case "accepted":
      return json({ credited: outcome.credited, activeSeconds: outcome.activeSeconds, pagesSeen: outcome.pagesSeen, done: outcome.done });
    case "preview":
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    case "rate-limited":
      return json({ credited: 0, deferred: true, retryAfterMs: outcome.retryAfterMs }, 202, {
        "retry-after": String(Math.max(1, Math.ceil(outcome.retryAfterMs / 1000))),
      });
    case "locked":
      return json({ error: "Finish the earlier topics of this course first." }, 403);
    case "not-found":
      return json({ error: "That material is not available." }, 404);
  }
}

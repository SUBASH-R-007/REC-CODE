import { requireActionUser } from "@/lib/auth/guards";
import { openMaterialVideo } from "@/lib/courses/storage";
import { materialAccess } from "@/lib/courses/student";
import { AppError } from "@/lib/errors";
import { assertStudentSection } from "@/lib/student-tabs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/courses/materials/<itemId>/video — a course video, streamed to the
 * player (December 2026). Honours one byte range, because a player seeks with
 * ranges; refuses everyone who may not open the item now with the same 404.
 * `inline` and `no-store`: the player shows it, and nothing between keeps a
 * copy. The page offers no download control.
 */

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(request: Request, context: { params: Promise<{ itemId: string }> }): Promise<Response> {
  let viewer: { id: string; role: Parameters<typeof materialAccess>[0]["role"] };
  try {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    viewer = { id: user.id, role: user.role };
  } catch (error) {
    if (error instanceof AppError) return new Response(error.message, { status: error.status, headers: { "cache-control": "no-store" } });
    throw error;
  }

  const { itemId } = await context.params;
  if (!/^[a-z0-9]{1,64}$/.test(itemId)) return notFound();
  const access = await materialAccess(viewer, itemId);
  if (!access.ok || access.material.kind !== "VIDEO" || access.material.state !== "READY") return notFound();

  const file = await openMaterialVideo(access.material.id, request.headers.get("range"));
  if (!file) return notFound();
  const base = {
    "content-type": access.material.mimeType,
    "content-disposition": "inline",
    "cache-control": "private, no-store",
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
  };
  if (file.kind === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { "cache-control": "no-store", "content-range": `bytes */${file.total}` } });
  }
  if (file.kind === "partial") {
    return new Response(file.stream, {
      status: 206,
      headers: { ...base, "content-length": String(file.bytes), "content-range": `bytes ${file.range.start}-${file.range.end}/${file.total}` },
    });
  }
  return new Response(file.stream, { status: 200, headers: { ...base, "content-length": String(file.bytes) } });
}

import { COURSE_MAX_PAGES } from "@recx/shared/courses";
import { requireActionUser } from "@/lib/auth/guards";
import { openMaterialPage } from "@/lib/courses/storage";
import { materialAccess } from "@/lib/courses/student";
import { AppError } from "@/lib/errors";
import { assertStudentSection } from "@/lib/student-tabs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/courses/materials/<itemId>/pages/<n> — one rendered page of a
 * course document, as a JPEG (December 2026).
 *
 * The document itself is never sent: the viewer draws these one at a time.
 * Only to a viewer who may open the item now (enrolled, published, released,
 * not locked; staff for a preview), and never cached anywhere but the
 * browser's memory (`no-store`), with `inline` so a browser shows rather than
 * saves it. Every refusal is the same 404.
 */

const notFound = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export async function GET(_request: Request, context: { params: Promise<{ itemId: string; page: string }> }): Promise<Response> {
  let viewer: { id: string; role: Parameters<typeof materialAccess>[0]["role"] };
  try {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    viewer = { id: user.id, role: user.role };
  } catch (error) {
    if (error instanceof AppError) return new Response(error.message, { status: error.status, headers: { "cache-control": "no-store" } });
    throw error;
  }

  const { itemId, page: rawPage } = await context.params;
  if (!/^[a-z0-9]{1,64}$/.test(itemId) || !/^\d{1,4}$/.test(rawPage)) return notFound();
  const page = Number(rawPage);
  if (page < 1 || page > COURSE_MAX_PAGES) return notFound();

  const access = await materialAccess(viewer, itemId);
  if (!access.ok || access.material.kind !== "DOCUMENT" || access.material.state !== "READY") return notFound();
  if (access.material.pageCount === null || page > access.material.pageCount) return notFound();

  const file = await openMaterialPage(access.material.id, page);
  if (!file) return notFound();
  return new Response(file.stream, {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(file.bytes),
      "content-disposition": "inline",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

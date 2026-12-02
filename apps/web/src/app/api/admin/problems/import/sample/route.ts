import { requireActionRole } from "@/lib/auth/guards";
import { SAMPLE_ARCHIVE_NAME, sampleArchive } from "@/lib/authoring/import/sample";
import { AppError } from "@/lib/errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/problems/import/sample — a sample bulk-import archive
 * (two complete problems in package format 1) for authors to copy. Staff
 * only, like the import itself; it holds no student or live data, so it is
 * not audited. Built in code (lib/authoring/import/sample.ts), so it always
 * matches what the importer accepts.
 */
export async function GET(): Promise<Response> {
  try {
    await requireActionRole("ADMIN", "SUPER_ADMIN");
  } catch (error) {
    if (error instanceof AppError) {
      return Response.json({ error: error.message }, { status: error.status, headers: { "cache-control": "no-store" } });
    }
    throw error;
  }
  const body = sampleArchive();
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-length": String(body.length),
      "content-disposition": `attachment; filename="${SAMPLE_ARCHIVE_NAME}"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

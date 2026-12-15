import { randomBytes } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { COURSE_LIMITS, COURSE_UPLOAD_MAX_BYTES, materialTypeOf } from "@recx/shared/courses";
import { revalidatePath } from "next/cache";
import { requireActionRole } from "@/lib/auth/guards";
import { audit } from "@/lib/audit";
import { spoolRequestBody } from "@/lib/authoring/import/spool";
import { courseSpoolDir, materialSourcePath, removeMaterialFiles } from "@/lib/courses/storage";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { isSameOrigin } from "@/lib/help/same-origin";
import { requestIpHash } from "@/lib/ip";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/admin/courses/materials?topicId=…&title=… — upload one learning
 * material into a course topic (December 2026).
 *
 * A route handler, not a server action, because an action's body is capped
 * at 1 MB and a slide deck or a video is not. The body is the raw file
 * (application/octet-stream); its name comes URI-encoded in
 * `x-recx-file-name`, and a video's length, read by the admin's browser, in
 * `x-recx-duration` (whole seconds).
 *
 * Checks, in order and BEFORE any byte of the body is read: same origin
 * (403), ADMIN / SUPER_ADMIN (401 / 403), content type (415), the file type
 * by name (415), declared size against that type's cap (413). The body is
 * then streamed to a private spool on the course-files disk under the same
 * cap (413), its first bytes are checked against the type it claims (415),
 * and it is moved into place before the rows are written. A document starts
 * PENDING for the converter; a video is READY at once.
 */

function json(body: unknown, status: number): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** A readable base name only: no path, no control characters. */
function fileNameOf(request: Request): string | null {
  const raw = request.headers.get("x-recx-file-name");
  if (!raw) return null;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    return null;
  }
  const base = name.split(/[\\/]/).pop() ?? "";
  const clean = [...base]
    .filter((ch) => ch.charCodeAt(0) > 0x1f && ch.charCodeAt(0) !== 0x7f)
    .join("")
    .trim()
    .slice(0, 200);
  return clean.length > 0 ? clean : null;
}

/**
 * Does the file start the way its type does? Not a validator -- the
 * converter is -- but it stops a renamed file of the wrong kind at the door,
 * where an admin can be told, instead of as a failed conversion later.
 */
function looksLike(ext: string, head: Buffer): boolean {
  const starts = (...bytes: number[]) => bytes.every((b, i) => head[i] === b);
  switch (ext) {
    case "pdf":
      return starts(0x25, 0x50, 0x44, 0x46); // %PDF
    case "docx":
    case "pptx":
    case "ppsx":
    case "xlsx":
    case "odt":
    case "odp":
    case "ods":
      return starts(0x50, 0x4b, 0x03, 0x04); // a zip
    case "doc":
    case "ppt":
    case "pps":
    case "xls":
      return starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1); // OLE compound file
    case "rtf":
      return starts(0x7b, 0x5c, 0x72, 0x74, 0x66); // {\rtf
    case "mp4":
      return head.subarray(4, 8).toString("latin1") === "ftyp";
    case "webm":
      return starts(0x1a, 0x45, 0xdf, 0xa3); // EBML
    case "txt":
      return !head.includes(0x00);
    default:
      return false;
  }
}

async function headOf(file: string): Promise<Buffer> {
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.alloc(16);
    const { bytesRead } = await handle.read(buffer, 0, 16, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** A cuid-shaped id made here, so the file is in place before its row exists. */
function newMaterialId(): string {
  return `c${randomBytes(12).toString("hex")}`;
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request)) return json({ error: "Cross-site request refused." }, 403);

  let actorId: string;
  try {
    const actor = await requireActionRole("ADMIN", "SUPER_ADMIN");
    actorId = actor.id;
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    throw error;
  }

  const contentType = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (contentType !== "application/octet-stream") return json({ error: "Upload the file as application/octet-stream." }, 415);

  const url = new URL(request.url);
  const topicId = (url.searchParams.get("topicId") ?? "").trim();
  if (!topicId || topicId.length > 64) return json({ error: "Choose a topic." }, 400);
  const fileName = fileNameOf(request);
  if (!fileName) return json({ error: "The file has no name." }, 400);
  const type = materialTypeOf(fileName);
  if (!type) {
    return json({ error: "That file type is not taken. Upload a PDF, Word, PowerPoint, Excel, OpenDocument, text, MP4 or WebM file." }, 415);
  }
  const title = (url.searchParams.get("title") ?? "").trim().slice(0, COURSE_LIMITS.itemTitleMax) || fileName.replace(/\.[^.]+$/, "");
  const maxBytes = COURSE_UPLOAD_MAX_BYTES[type.kind];
  const maxMb = Math.round(maxBytes / 1024 / 1024);
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return json({ error: `The file is larger than ${maxMb} MB.` }, 413);

  let durationSeconds: number | null = null;
  if (type.kind === "VIDEO") {
    const raw = Number(request.headers.get("x-recx-duration"));
    if (!Number.isFinite(raw) || raw < 1 || raw > 24 * 3600) {
      return json({ error: "The video's length could not be read. Try another browser, or check the file plays." }, 400);
    }
    durationSeconds = Math.round(raw);
  }

  // The topic must exist before a byte is stored.
  const topic = await db.courseTopic.findUnique({ where: { id: topicId }, select: { id: true, courseId: true } });
  if (!topic) return json({ error: "That topic was not found." }, 404);

  let spooled: { path: string; sizeBytes: number; sha256: string };
  try {
    spooled = await spoolRequestBody(request, { maxBytes, dir: courseSpoolDir(), suffix: ".upload", noun: "file" });
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    throw error;
  }

  const ext = fileName.slice(fileName.lastIndexOf(".") + 1).toLowerCase();
  if (!looksLike(ext, await headOf(spooled.path))) {
    await unlink(spooled.path).catch(() => undefined);
    return json({ error: `That file does not look like a ${type.label}. Check it opens, then upload it again.` }, 415);
  }

  const materialId = newMaterialId();
  const target = materialSourcePath(materialId);
  try {
    await mkdir(path.dirname(target), { recursive: true });
    await rename(spooled.path, target);
  } catch (error) {
    await unlink(spooled.path).catch(() => undefined);
    console.error("[courses] could not store an upload:", error instanceof Error ? error.message : error);
    return json({ error: "The file could not be stored. An operator must check COURSE_FILES_DIR." }, 500);
  }

  let created: { itemId: string; course: { id: string; slug: string } };
  try {
    created = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; slug: string }>>`
        SELECT id, slug FROM "Course" WHERE id = ${topic.courseId} FOR UPDATE`;
      const course = rows[0];
      if (!course) throw new AppError("That course was not found.", 404);
      const still = await tx.courseTopic.findUnique({ where: { id: topic.id }, select: { id: true } });
      if (!still) throw new AppError("That topic was not found.", 404);
      const count = await tx.courseItem.count({ where: { topicId: topic.id } });
      if (count >= COURSE_LIMITS.itemsPerTopic) throw new AppError(`A topic holds at most ${COURSE_LIMITS.itemsPerTopic} items.`, 400);
      const item = await tx.courseItem.create({
        data: {
          courseId: course.id,
          topicId: topic.id,
          position: count,
          kind: "MATERIAL",
          title,
          material: {
            create: {
              id: materialId,
              kind: type.kind,
              fileName,
              mimeType: type.mime,
              bytes: spooled.sizeBytes,
              sha256: spooled.sha256,
              state: type.kind === "VIDEO" ? "READY" : "PENDING",
              durationSeconds,
            },
          },
        },
        select: { id: true },
      });
      await tx.course.update({ where: { id: course.id }, data: { updatedById: actorId } });
      return { itemId: item.id, course };
    });
  } catch (error) {
    await removeMaterialFiles(materialId);
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    throw error;
  }

  await audit({
    actorId,
    action: "course.item.added",
    entityType: "Course",
    entityId: created.course.id,
    sensitivity: "NORMAL",
    metadata: {
      slug: created.course.slug,
      itemId: created.itemId,
      kind: "MATERIAL",
      material: type.kind,
      bytes: spooled.sizeBytes,
      sha256: spooled.sha256,
    },
    ipHash: await requestIpHash(),
  });
  revalidatePath(`/admin/courses/${created.course.id}`);
  revalidatePath(`/courses/${created.course.slug}`);
  return json({ id: created.itemId, state: type.kind === "VIDEO" ? "READY" : "PENDING" }, 201);
}

import "server-only";
import { constants, createReadStream } from "node:fs";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { materialDirKey, materialPageKey, materialSourceKey } from "@recx/shared/courses";
import { env } from "@/lib/env";
import { parseRangeHeader, type ByteRange } from "@/lib/exam/exam-browser-downloads";

/**
 * Course files on disk (December 2026): COURSE_FILES_DIR, shared by the web
 * replicas and the converter service. The layout is in @recx/shared/courses.
 *
 * Nothing here lists a directory or takes a path from a request: a caller
 * names a material id (checked against the cuid shape before it is joined
 * on) and, for a page, a number. What a student is sent is one rendered page
 * image or a video stream, never the document that was uploaded, and only
 * after the route has checked the enrolment.
 */

/** The root directory: COURSE_FILES_DIR, or <tmp>/recx-course-files in development. */
export function courseFilesRoot(): string {
  const configured = env().COURSE_FILES_DIR;
  return configured && configured.trim() ? path.resolve(configured) : path.join(os.tmpdir(), "recx-course-files");
}

/** Where uploads are spooled before they are moved into place: on the same disk, so the move is a rename. */
export function courseSpoolDir(): string {
  return path.join(courseFilesRoot(), ".incoming");
}

/** The absolute path of a key under the root. */
export function coursePath(key: string): string {
  return path.join(courseFilesRoot(), ...key.split("/"));
}

export function materialSourcePath(materialId: string): string {
  return coursePath(materialSourceKey(materialId));
}

/** Remove everything stored for a material. Never throws: a file left behind is harmless, a failed delete of a row is not. */
export async function removeMaterialFiles(materialId: string): Promise<void> {
  try {
    await rm(coursePath(materialDirKey(materialId)), { recursive: true, force: true });
  } catch (error) {
    console.warn("[courses] could not remove material files:", error instanceof Error ? error.message : error);
  }
}

/**
 * Copy a material's files to a new material id (duplicating a course). With
 * its rendered pages, or the uploaded file alone when the copy is to be
 * converted afresh. Throws when the original is not on disk.
 */
export async function copyMaterialFiles(fromId: string, toId: string, what: "everything" | "source"): Promise<void> {
  // Shares the blocks where the disk can (FICLONE), a plain copy elsewhere.
  const options = { recursive: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE } as const;
  const target = coursePath(materialDirKey(toId));
  if (what === "everything") {
    await cp(coursePath(materialDirKey(fromId)), target, options);
    return;
  }
  await mkdir(target, { recursive: true });
  await cp(materialSourcePath(fromId), materialSourcePath(toId), options);
}

/** One rendered page as a stream, or null when it is not there. */
export async function openMaterialPage(
  materialId: string,
  page: number,
): Promise<{ readonly stream: ReadableStream<Uint8Array>; readonly bytes: number } | null> {
  const file = coursePath(materialPageKey(materialId, page));
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  return { stream: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, bytes: info.size };
}

export type VideoFile =
  | { readonly kind: "whole"; readonly stream: ReadableStream<Uint8Array>; readonly bytes: number; readonly total: number }
  | {
      readonly kind: "partial";
      readonly stream: ReadableStream<Uint8Array>;
      readonly bytes: number;
      readonly total: number;
      readonly range: ByteRange;
    }
  | { readonly kind: "unsatisfiable"; readonly total: number };

/**
 * A video, whole or the one byte range asked for (a player seeks with
 * ranges). The range is resolved against this function's own `stat`, so a
 * request can never read past the end.
 */
export async function openMaterialVideo(materialId: string, rangeHeader: string | null): Promise<VideoFile | null> {
  const file = materialSourcePath(materialId);
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return null;
  const total = info.size;
  const asked = parseRangeHeader(rangeHeader, total);
  if (asked.kind === "unsatisfiable") return { kind: "unsatisfiable", total };
  if (asked.kind === "whole") {
    return { kind: "whole", stream: Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, bytes: total, total };
  }
  const { start, end } = asked.range;
  return {
    kind: "partial",
    stream: Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>,
    bytes: end - start + 1,
    total,
    range: asked.range,
  };
}

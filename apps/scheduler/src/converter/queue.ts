import { randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Db } from "@recx/db";
import { COURSE_MAX_PAGES, isMaterialId, materialDirKey, materialPagesKey, materialSourceKey } from "@recx/shared/courses";
import type { Logger } from "pino";
import { CONVERSION_MESSAGES, ConversionError, convertDocument, type ConvertOptions } from "./convert";

/**
 * The converter's queue (December 2026), apart from the process that runs
 * it (main.ts) so it can be driven against a real database in a test.
 *
 * A document is PENDING until it is converted. The converter takes the
 * oldest one (FOR UPDATE SKIP LOCKED, so two converters never take the same
 * one), counting the try as it takes it. A try that fails is retried up to
 * MAX_ATTEMPTS, then the document is FAILED with words an admin can act on.
 * A claim older than STALE_CLAIM_MINUTES belongs to a converter that died
 * mid-file, and the document is taken again (or failed, with no tries left).
 */

export const MAX_ATTEMPTS = 3;
export const STALE_CLAIM_MINUTES = 20;

export interface Claimed {
  readonly id: string;
  readonly fileName: string;
  readonly attempts: number;
}

export interface QueueDeps {
  readonly db: Db;
  /** COURSE_FILES_DIR. */
  readonly root: string;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** Everything convertDocument needs but the file and its scratch directory. */
  readonly convert: Pick<ConvertOptions, "soffice" | "pdftoppm" | "timeoutMs" | "longestEdge">;
  /** Swapped in tests; convertDocument otherwise. */
  readonly convertDocument?: (options: ConvertOptions) => Promise<string[]>;
}

const keyPath = (root: string, key: string) => path.join(root, ...key.split("/"));

/** Take the oldest waiting document, or null. */
export async function claimNext(db: Db): Promise<Claimed | null> {
  const rows = await db.$queryRaw<Claimed[]>`
    UPDATE "CourseMaterial" m
    SET "claimedAt" = now(), "attempts" = m."attempts" + 1
    WHERE m.id = (
      SELECT c.id FROM "CourseMaterial" c
      WHERE c.state = 'PENDING' AND c.kind = 'DOCUMENT' AND c."attempts" < ${MAX_ATTEMPTS}
        AND (c."claimedAt" IS NULL OR c."claimedAt" < now() - make_interval(mins => ${STALE_CLAIM_MINUTES}::int))
      ORDER BY c."createdAt"
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    RETURNING m.id, m."fileName", m."attempts"`;
  return rows[0] ?? null;
}

/** A document whose last try died with the converter: no tries left, so it fails. */
export async function failAbandoned(db: Db): Promise<number> {
  return db.$executeRaw`
    UPDATE "CourseMaterial"
    SET state = 'FAILED', failure = ${CONVERSION_MESSAGES.generic}, "claimedAt" = NULL
    WHERE state = 'PENDING' AND kind = 'DOCUMENT' AND "attempts" >= ${MAX_ATTEMPTS}
      AND ("claimedAt" IS NULL OR "claimedAt" < now() - make_interval(mins => ${STALE_CLAIM_MINUTES}::int))`;
}

/** Move the rendered pages into place: m/<id>/pages/<n>.jpg, swapped in whole. */
export async function publishPages(root: string, materialId: string, pages: readonly string[]): Promise<void> {
  const finalDir = keyPath(root, materialPagesKey(materialId));
  const staging = `${finalDir}.${randomBytes(4).toString("hex")}`;
  await mkdir(staging, { recursive: true });
  for (let i = 0; i < pages.length; i += 1) {
    await rename(pages[i]!, path.join(staging, `${i + 1}.jpg`)).catch(async (error: NodeJS.ErrnoException) => {
      // A scratch directory on another disk (a tmpfs): copy instead.
      if (error.code !== "EXDEV") throw error;
      await copyFile(pages[i]!, path.join(staging, `${i + 1}.jpg`));
    });
  }
  await rm(finalDir, { recursive: true, force: true });
  await rename(staging, finalDir);
}

/** Convert one claimed document and record the outcome. Never throws for a bad file. */
export async function convertOne(deps: QueueDeps, item: Claimed): Promise<void> {
  const { db, root, log } = deps;
  if (!isMaterialId(item.id)) {
    log.error({ id: item.id }, "material id is not in the expected shape; marking it failed");
    await db.courseMaterial.updateMany({
      where: { id: item.id, state: "PENDING" },
      data: { state: "FAILED", failure: CONVERSION_MESSAGES.generic, claimedAt: null },
    });
    return;
  }
  const workDir = await mkdtemp(path.join(os.tmpdir(), "recx-convert-"));
  const started = Date.now();
  try {
    const pages = await (deps.convertDocument ?? convertDocument)({
      ...deps.convert,
      source: keyPath(root, materialSourceKey(item.id)),
      fileName: item.fileName,
      workDir,
      maxPages: COURSE_MAX_PAGES,
    });
    await publishPages(root, item.id, pages);
    const done = await db.courseMaterial.updateMany({
      where: { id: item.id, state: "PENDING" },
      data: { state: "READY", pageCount: pages.length, convertedAt: new Date(), failure: null, claimedAt: null },
    });
    if (done.count === 0) {
      // Deleted while it was converting: leave nothing behind for a row that is gone.
      const still = await db.courseMaterial.findUnique({ where: { id: item.id }, select: { id: true } });
      if (!still) await rm(keyPath(root, materialDirKey(item.id)), { recursive: true, force: true });
      log.info({ id: item.id }, "material changed while converting; result not recorded");
      return;
    }
    log.info({ id: item.id, pages: pages.length, ms: Date.now() - started }, "document converted");
  } catch (error) {
    const message = error instanceof ConversionError ? error.message : CONVERSION_MESSAGES.generic;
    const detail = error instanceof ConversionError ? error.detail : error instanceof Error ? error.message : String(error);
    // A document with too many pages, or none, will be the same next time.
    const final =
      item.attempts >= MAX_ATTEMPTS || message === CONVERSION_MESSAGES.empty || message === CONVERSION_MESSAGES.tooManyPages(COURSE_MAX_PAGES);
    log.warn({ id: item.id, attempt: item.attempts, final, detail }, "document conversion failed");
    await db.courseMaterial.updateMany({
      where: { id: item.id, state: "PENDING" },
      data: final ? { state: "FAILED", failure: message, claimedAt: null } : { claimedAt: null },
    });
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

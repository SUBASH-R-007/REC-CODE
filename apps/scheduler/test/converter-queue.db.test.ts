import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPrismaClient, type Db } from "@recx/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withSingleConnection } from "../src/config";
import { CONVERSION_MESSAGES, ConversionError, type ConvertOptions } from "../src/converter/convert";
import { MAX_ATTEMPTS, STALE_CLAIM_MINUTES, claimNext, convertOne, failAbandoned, type QueueDeps } from "../src/converter/queue";

/**
 * The course document converter's queue (December 2026) against a real
 * Postgres (recx_test): the oldest PENDING document is taken first, with the
 * try counted; two converters never take the same one; a fresh claim is left
 * alone and a stale one taken again; a converted document becomes READY with
 * its pages swapped into place; a failure is retried until the last try and
 * then FAILED in words an admin can act on (at once for a document that will
 * never fit); a document deleted mid-conversion leaves no files; and an
 * abandoned last try is failed. LibreOffice is stood in for, so this runs
 * anywhere. Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";
const TEST_URL = process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
const silent = { info: () => undefined, warn: () => undefined, error: () => undefined } as unknown as QueueDeps["log"];

describe.skipIf(!ENABLED)("the converter queue against recx_test", () => {
  const tag = `cq${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let db: Db;
  let db2: Db;
  let root = "";
  let courseId = "";
  let topicId = "";
  let position = 0;
  /** Older than anything another test leaves, so the queue reaches these first. */
  let clock = Date.UTC(2000, 0, 1);

  async function material(over: { kind?: "DOCUMENT" | "VIDEO"; state?: "PENDING" | "READY"; id?: string } = {}) {
    clock += 60_000;
    const kind = over.kind ?? "DOCUMENT";
    const item = await db.courseItem.create({
      data: {
        courseId,
        topicId,
        position: position++,
        kind: "MATERIAL",
        title: `${tag} file`,
        material: {
          create: {
            ...(over.id ? { id: over.id } : {}),
            kind,
            fileName: kind === "VIDEO" ? "talk.mp4" : "notes.pdf",
            mimeType: kind === "VIDEO" ? "video/mp4" : "application/pdf",
            bytes: 8,
            sha256: "b".repeat(64),
            state: over.state ?? "PENDING",
            ...(over.state === "READY" ? (kind === "VIDEO" ? { durationSeconds: 60 } : { pageCount: 1 }) : {}),
            createdAt: new Date(clock),
          },
        },
      },
      select: { material: { select: { id: true } } },
    });
    const id = item.material!.id;
    if (/^[a-z0-9]{8,40}$/.test(id)) {
      await mkdir(path.join(root, "m", id), { recursive: true });
      await writeFile(path.join(root, "m", id, "source"), "%PDF-1.4");
    }
    return id;
  }

  const row = (id: string) => db.courseMaterial.findUniqueOrThrow({ where: { id } });

  /** A converter that renders `pages` pages, or throws what it is given. */
  function deps(behaviour: number | Error): QueueDeps {
    return {
      db,
      root,
      log: silent,
      convert: { soffice: "soffice", pdftoppm: "pdftoppm", timeoutMs: 1_000, longestEdge: 1_600 },
      convertDocument: async (options: ConvertOptions) => {
        if (behaviour instanceof Error) throw behaviour;
        await mkdir(options.workDir, { recursive: true });
        const out: string[] = [];
        for (let i = 1; i <= behaviour; i += 1) {
          const file = path.join(options.workDir, `p-${i}.jpg`);
          await writeFile(file, `page ${i}`);
          out.push(file);
        }
        return out;
      },
    };
  }

  /** Claim until one of ours comes up (another run's leftovers are skipped, never touched). */
  async function claimOurs(ids: readonly string[]) {
    const claimed = await claimNext(db);
    if (claimed && !ids.includes(claimed.id)) throw new Error(`the queue took a document this test did not make: ${claimed.id}`);
    return claimed;
  }

  beforeAll(async () => {
    db = createPrismaClient({ url: withSingleConnection(TEST_URL), log: [] });
    db2 = createPrismaClient({ url: withSingleConnection(TEST_URL), log: [] });
    root = await mkdtemp(path.join(tmpdir(), "recx-converter-queue-"));
    const course = await db.course.create({ data: { slug: `${tag}-course`, title: `${tag} course` }, select: { id: true } });
    courseId = course.id;
    topicId = (await db.courseTopic.create({ data: { courseId, position: 0, title: "Files" }, select: { id: true } })).id;
  }, 60_000);

  afterAll(async () => {
    try {
      if (db && courseId) await db.course.delete({ where: { id: courseId } });
      if (root) await rm(root, { recursive: true, force: true });
    } finally {
      await db?.$disconnect();
      await db2?.$disconnect();
    }
  }, 60_000);

  it("takes the oldest waiting document first and counts the try; never a video or a ready one", async () => {
    await material({ kind: "VIDEO" });
    await material({ state: "READY" });
    const first = await material();
    const second = await material();
    const claimed = await claimOurs([first, second]);
    expect(claimed).toEqual({ id: first, fileName: "notes.pdf", attempts: 1 });
    expect((await row(first)).claimedAt).not.toBeNull();
    // A fresh claim is left alone: the next take is the second document.
    expect((await claimOurs([first, second]))?.id).toBe(second);
    // Nothing of ours is left to take.
    await db.courseMaterial.updateMany({ where: { id: { in: [first, second] } }, data: { state: "READY", pageCount: 1, claimedAt: null } });
  });

  it("never gives two converters the same document", async () => {
    const a = await material();
    const b = await material();
    const [x, y] = await Promise.all([claimNext(db), claimNext(db2)]);
    expect([x?.id, y?.id].sort()).toEqual([a, b].sort());
    await db.courseMaterial.updateMany({ where: { id: { in: [a, b] } }, data: { state: "READY", pageCount: 1, claimedAt: null } });
  });

  it("takes again a document whose claim went stale (its converter died)", async () => {
    const id = await material();
    expect((await claimOurs([id]))?.attempts).toBe(1);
    expect(await claimOurs([id])).toBeNull();
    await db.courseMaterial.update({ where: { id }, data: { claimedAt: new Date(Date.now() - (STALE_CLAIM_MINUTES + 1) * 60_000) } });
    expect(await claimOurs([id])).toMatchObject({ id, attempts: 2 });
    await db.courseMaterial.update({ where: { id }, data: { state: "READY", pageCount: 1, claimedAt: null } });
  });

  it("records a converted document as READY with its pages swapped into place", async () => {
    const id = await material();
    const claimed = (await claimOurs([id]))!;
    await convertOne(deps(3), claimed);
    const done = await row(id);
    expect(done).toMatchObject({ state: "READY", pageCount: 3, failure: null, claimedAt: null });
    expect(done.convertedAt).not.toBeNull();
    expect((await readdir(path.join(root, "m", id, "pages"))).sort()).toEqual(["1.jpg", "2.jpg", "3.jpg"]);
  });

  it("retries a failure until its last try, then fails it in words an admin can act on", async () => {
    const id = await material();
    const boom = new ConversionError(CONVERSION_MESSAGES.generic, "soffice exited 1");
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const claimed = (await claimOurs([id]))!;
      expect(claimed.attempts).toBe(attempt);
      await convertOne(deps(boom), claimed);
      const now = await row(id);
      if (attempt < MAX_ATTEMPTS) expect(now).toMatchObject({ state: "PENDING", claimedAt: null, failure: null });
      else expect(now).toMatchObject({ state: "FAILED", failure: CONVERSION_MESSAGES.generic, claimedAt: null });
    }
    expect(await claimOurs([id])).toBeNull();
  });

  it("fails at once a document that will never fit, and never says what crashed", async () => {
    const id = await material();
    await convertOne(deps(new ConversionError(CONVERSION_MESSAGES.tooManyPages(500), "612 pages")), (await claimOurs([id]))!);
    expect(await row(id)).toMatchObject({ state: "FAILED", failure: CONVERSION_MESSAGES.tooManyPages(500) });

    const other = await material();
    const claimed = (await claimOurs([other]))!;
    await convertOne({ ...deps(new Error("ENOSPC: /tmp is full")), log: silent }, { ...claimed, attempts: MAX_ATTEMPTS });
    expect((await row(other)).failure).toBe(CONVERSION_MESSAGES.generic);
  });

  it("leaves no files behind for a document deleted while it was converting", async () => {
    const id = await material();
    const claimed = (await claimOurs([id]))!;
    const base = deps(2);
    await convertOne(
      {
        ...base,
        convertDocument: async (options) => {
          const pages = await base.convertDocument!(options);
          await db.courseItem.deleteMany({ where: { material: { id } } });
          return pages;
        },
      },
      claimed,
    );
    expect(await db.courseMaterial.count({ where: { id } })).toBe(0);
    await expect(readdir(path.join(root, "m", id))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("fails a document whose last try was abandoned, and leaves a fresh last try running", async () => {
    const stale = await material();
    const fresh = await material();
    await db.courseMaterial.update({
      where: { id: stale },
      data: { attempts: MAX_ATTEMPTS, claimedAt: new Date(Date.now() - (STALE_CLAIM_MINUTES + 1) * 60_000) },
    });
    await db.courseMaterial.update({ where: { id: fresh }, data: { attempts: MAX_ATTEMPTS, claimedAt: new Date() } });
    expect(await failAbandoned(db)).toBeGreaterThanOrEqual(1);
    expect(await row(stale)).toMatchObject({ state: "FAILED", failure: CONVERSION_MESSAGES.generic });
    expect((await row(fresh)).state).toBe("PENDING");
    await db.courseMaterial.update({ where: { id: fresh }, data: { state: "READY", pageCount: 1, claimedAt: null } });
  });

  it("fails a row whose id could not be a material's, without touching the disk", async () => {
    const id = await material({ id: `${tag}_BAD` });
    const claimed = (await claimOurs([id]))!;
    await convertOne(deps(1), claimed);
    expect(await row(id)).toMatchObject({ state: "FAILED", failure: CONVERSION_MESSAGES.generic });
  });
});

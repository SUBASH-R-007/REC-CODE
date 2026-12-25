import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * The aptitude import pipeline against recx_test (Phase 16k,
 * `docs/ROADMAP.md` §1.2).
 *
 * The bank itself — that every row is valid, that every question would pass
 * the publish gate, and that all six seeded patterns draw a full paper twice
 * over — is proved without a database in `aptitude-bank.test.ts`.
 * `buildMockLayout` is a pure function, so the draw needs no rows.
 *
 * What needs a database is the PIPELINE, and it is tested here on a small
 * batch this file generates rather than on the authored CSVs. That is not a
 * convenience. A published or retired aptitude question is **never deleted**
 * (`recx_refuse_published_question_change`, and it is right: answer rows
 * reference it and past results must stay honest), so a suite that imported
 * and published the real bank could not clean up — and the importer's
 * content-hash duplicate detector would then refuse that content for ever,
 * leaving a long-lived recx_test permanently unable to run it. Generated
 * rows, deleted while still DRAFT, keep this suite repeatable.
 *
 * What it pins:
 *   * a clean file imports every row as DRAFT, with the area derived from
 *     the topic and the origin it was given;
 *   * one bad row fails on its own and the rest of the file still imports,
 *     which is SPEC §5's whole requirement;
 *   * the author cannot publish their own question, which is why Phase 16k
 *     closes only half of §1.2 — the review is a person's;
 *   * re-importing the same content creates nothing;
 *   * re-importing it with better explanations updates those, on a draft and
 *     on a published question, and touches nothing else;
 *   * "Publish without review" (December 2026): a super admin may publish
 *     their own question, and a whole import, with every content rule still
 *     applied. Those run inside a transaction that is rolled back, because a
 *     published question can never be deleted.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";

vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "aptitude-import-test-pepper";
  }
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

/** The acting super-admin for the publish action. */
let actorId = "";
vi.mock("@/lib/auth/guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/guards")>();
  return {
    ...actual,
    requireSuperAdmin: async () => ({ id: actorId, role: "SUPER_ADMIN" as const }),
  };
});

describe.skipIf(!ENABLED)("the aptitude import pipeline against recx_test", () => {
  const tag = `aptimp-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let db: (typeof import("@/lib/db"))["db"];
  let runAptitudeImport: (typeof import("@/lib/aptitude/admin-import"))["runAptitudeImport"];
  let publishAptitudeQuestion: (typeof import("@/server/actions/super-aptitude"))["publishAptitudeQuestion"];
  let shared: typeof import("@recx/shared");
  let publish: typeof import("@/lib/aptitude/super-publish");
  let publishAptitudeImportWithoutReview: (typeof import("@/server/actions/super-aptitude"))["publishAptitudeImportWithoutReview"];
  let publishSelectedAptitudeQuestions: (typeof import("@/server/actions/super-aptitude"))["publishSelectedAptitudeQuestions"];

  /** Thrown to roll a transaction back once its assertions have run. */
  class Rollback extends Error {}
  const rolledBack = (fn: (tx: Parameters<Parameters<typeof db.$transaction>[0]>[0]) => Promise<void>) =>
    expect(
      db.$transaction(
        async (tx) => {
          await fn(tx);
          throw new Rollback();
        },
        { timeout: 60_000 },
      ),
    ).rejects.toBeInstanceOf(Rollback);
  const userIds: string[] = [];
  let authorId = "";
  const importedIds: string[] = [];
  const publishedIds: string[] = [];

  async function staff(suffix: string): Promise<string> {
    const row = await db.user.create({
      data: {
        collegeId: `${tag}-${suffix}`.toUpperCase().slice(0, 32),
        email: `${tag}-${suffix}@rajalakshmi.edu.invalid`,
        firstName: "Import",
        lastName: suffix,
        handle: `${tag}-${suffix}`.slice(0, 30),
        role: "SUPER_ADMIN",
        status: "ACTIVE",
        passwordHash: null,
      },
      select: { id: true },
    });
    userIds.push(row.id);
    return row.id;
  }

  /**
   * A small CSV this run invents, in the real column order.
   *
   * The tag is in every stem, so the content hash is new and the duplicate
   * detector has nothing to match — which is the property that makes this
   * suite repeatable against a database that remembers everything.
   */
  function csv(options: { readonly rows: number; readonly withBadKey: boolean; readonly batch: string }): string {
    const lines = ["type,text,difficulty,options,correct,explanation,topic,expectedSeconds,origin"];
    for (let index = 0; index < options.rows; index += 1) {
      const key = options.withBadKey && index === 1 ? 9 : 1;
      lines.push(
        [
          "single",
          // The batch is in the stem as well as the tag: the duplicate
          // detector hashes the stem, so two files of the same shape must
          // differ in it or the second one imports nothing.
          `"${tag} ${options.batch} question ${index}: what is ${index} plus 1?"`,
          "easy",
          `${index + 1}|${index + 2}|${index + 3}|${index + 4}`,
          String(key),
          `"Adding one to ${index} gives ${index + 1}, which is the first option. A row written by a test."`,
          "PERCENTAGES",
          "30",
          // Named rather than left to the importer, which defaults to
          // FACULTY - see the fence in aptitude-bank.test.ts.
          "ai",
        ].join(","),
      );
    }
    return `${lines.join("\n")}\n`;
  }

  const importCsv = (text: string, batch: string) =>
    runAptitudeImport({
      text,
      fileName: `${batch}.csv`,
      uploadedById: authorId,
      // "upload" or "cli:…" only (`AptitudeImport_via_check`) — the
      // constraint that says this bank arrives through
      // scripts/import-aptitude.ts rather than a test helper.
      via: "cli:aptitude-import-test",
      defaultArea: null,
      defaultTopic: null,
      sourceBatch: batch,
    });

  beforeAll(async () => {
    ({ db } = await import("@/lib/db"));
    ({ runAptitudeImport } = await import("@/lib/aptitude/admin-import"));
    ({ publishAptitudeQuestion, publishAptitudeImportWithoutReview, publishSelectedAptitudeQuestions } = await import(
      "@/server/actions/super-aptitude"
    ));
    publish = await import("@/lib/aptitude/super-publish");
    shared = await import("@recx/shared");
    authorId = await staff("author");
    actorId = await staff("reviewer");
  }, 120_000);

  afterAll(async () => {
    if (!ENABLED) return;
    // One test commits a published row, which refuses DELETE by trigger:
    // lifted for that row alone, inside one transaction.
    if (publishedIds.length > 0) {
      await db.$transaction([
        db.$executeRawUnsafe(`ALTER TABLE "public"."AptitudeQuestion" DISABLE TRIGGER "AptitudeQuestion_published_immutable"`),
        db.$executeRawUnsafe(`DELETE FROM "public"."AptitudeQuestion" WHERE "id" = ANY($1::text[])`, publishedIds),
        db.$executeRawUnsafe(`ALTER TABLE "public"."AptitudeQuestion" ENABLE TRIGGER "AptitudeQuestion_published_immutable"`),
      ]);
    }
    // Everything else here is still DRAFT, so it can all go.
    await db.aptitudeQuestion.deleteMany({ where: { sourceBatch: { startsWith: tag } } });
    if (importedIds.length > 0) {
      await db.aptitudeQuestionStat.deleteMany({ where: { questionId: { in: importedIds } } });
      await db.aptitudeQuestion.deleteMany({ where: { id: { in: importedIds } } });
    }
    if (userIds.length > 0) {
      await db.aptitudeImportRow.deleteMany({ where: { import: { uploadedById: { in: userIds } } } });
      await db.aptitudeImport.deleteMany({ where: { uploadedById: { in: userIds } } });
      await db.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await db.auditLog.deleteMany({ where: { targetUserId: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
    }
  }, 120_000);

  it("imports a clean file: every row created, as DRAFT, area derived from the topic", async () => {
    const outcome = await importCsv(csv({ rows: 5, withBadKey: false, batch: "clean" }), `${tag}-clean`);

    expect(outcome.status).toBe("DONE");
    expect(outcome.total).toBe(5);
    expect(outcome.created).toBe(5);
    expect(outcome.failed).toBe(0);

    const rows = await db.aptitudeQuestion.findMany({
      where: { sourceBatch: `${tag}-clean` },
      select: { id: true, status: true, origin: true, area: true, explanation: true },
    });
    importedIds.push(...rows.map((row) => row.id));
    expect(rows).toHaveLength(5);
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(["DRAFT"]));
    expect(new Set(rows.map((r) => r.origin))).toEqual(new Set(["AI_ASSISTED"]));
    // No area column was supplied: it came from the topic, which is the one
    // mapping that cannot be wrong.
    expect(new Set(rows.map((r) => r.area))).toEqual(new Set(["QUANTITATIVE"]));
    expect(rows.every((r) => r.explanation.length >= shared.APTITUDE_LIMITS.explanation.min)).toBe(true);
  }, 120_000);

  it("one bad row fails on its own and the rest of the file still imports", async () => {
    // SPEC §5: "so one bad row cannot discard a 300-question file." That
    // sentence, tested.
    const outcome = await importCsv(csv({ rows: 5, withBadKey: true, batch: "mixed" }), `${tag}-mixed`);

    expect(outcome.status).toBe("DONE");
    expect(outcome.total).toBe(5);
    expect(outcome.failed).toBe(1);
    expect(outcome.created).toBe(4);

    const rows = await db.aptitudeQuestion.findMany({
      where: { sourceBatch: `${tag}-mixed` },
      select: { id: true },
    });
    importedIds.push(...rows.map((row) => row.id));
    expect(rows).toHaveLength(4);

    // The reason is on the row, which is where the admin page reads it from.
    const failed = await db.aptitudeImportRow.findMany({
      where: { importId: outcome.importId, status: "FAILED" },
      select: { line: true, errors: true },
    });
    expect(failed).toHaveLength(1);
    expect(JSON.stringify(failed[0]!.errors)).toMatch(/not one of the 4 options/i);
  }, 120_000);

  it("refuses to let the author publish their own question", async () => {
    // The second pair of eyes, and the reason Phase 16k closes only half of
    // §1.2: a worked explanation nobody else has read is one nobody has
    // checked, so the review is a person's and not a script's.
    const mine = await db.aptitudeQuestion.findFirstOrThrow({
      where: { id: { in: importedIds } },
      select: { id: true },
    });
    await db.aptitudeQuestion.update({ where: { id: mine.id }, data: { authorId } });

    const reviewer = actorId;
    actorId = authorId;
    const refused = await publishAptitudeQuestion({ questionId: mine.id });
    actorId = reviewer;

    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/second pair of eyes/i);
    // Still a DRAFT, so the teardown can remove it.
    const after = await db.aptitudeQuestion.findUniqueOrThrow({
      where: { id: mine.id },
      select: { status: true },
    });
    expect(after.status).toBe("DRAFT");
    await db.aptitudeQuestion.update({ where: { id: mine.id }, data: { authorId: null } });
  }, 120_000);

  it("re-importing the same content creates nothing", async () => {
    const again = await importCsv(csv({ rows: 5, withBadKey: false, batch: "clean" }), `${tag}-again`);
    expect(again.status).toBe("DONE");
    expect(again.created).toBe(0);
    expect(again.unchanged).toBe(5);
    expect(again.failed).toBe(0);
    // Which is also why the authored bank is imported ONCE per database:
    // the hash is content-based, so a second run of the real files reports
    // UNCHANGED rather than creating a second copy.
  }, 120_000);

  it("re-importing with better explanations updates them, drafts and published alike, and nothing else", async () => {
    const batch = `${tag}-working`;
    const original = csv({ rows: 3, withBadKey: false, batch: "working" });
    expect((await importCsv(original, batch)).created).toBe(3);
    const before = await db.aptitudeQuestion.findMany({ where: { sourceBatch: batch }, orderBy: { displayCode: "asc" } });
    const [short, live, same] = before as [(typeof before)[0], (typeof before)[0], (typeof before)[0]];
    publishedIds.push(live.id);
    importedIds.push(short.id, same.id);
    // The case that started this: a draft too thin to publish, beside a live one.
    await db.aptitudeQuestion.update({ where: { id: short.id }, data: { explanation: "It is 1." } });
    await db.aptitudeQuestion.update({ where: { id: live.id }, data: { status: "PUBLISHED", publishedAt: new Date() } });

    const improved = original.replace("Adding one to 1 gives 2, which is", "Start at 1 and count on by one to reach 2. That is");
    expect(improved).not.toBe(original);
    const again = await importCsv(improved, `${batch}-again`);
    expect(again).toMatchObject({ created: 0, revised: 2, unchanged: 1, failed: 0 });

    const after = new Map(
      (await db.aptitudeQuestion.findMany({ where: { id: { in: before.map((q) => q.id) } } })).map((q) => [q.id, q]),
    );
    expect(after.get(short.id)!.explanation).toBe(short.explanation);
    expect(after.get(live.id)!.explanation).toMatch(/^Start at 1 and count on/);
    expect(after.get(live.id)!.status).toBe("PUBLISHED");
    // Nothing but the explanation moved: not the batch it came from, not its author.
    for (const question of [short, live]) {
      const now = after.get(question.id)!;
      expect({ ...now, explanation: "", status: "", publishedAt: null, updatedAt: null }).toEqual({
        ...question,
        explanation: "",
        status: "",
        publishedAt: null,
        updatedAt: null,
      });
    }

    const rows = await db.aptitudeImportRow.findMany({
      where: { importId: again.importId, status: "NEW_REVISION" },
      select: { questionId: true, warnings: true },
    });
    expect(new Set(rows.map((r) => r.questionId))).toEqual(new Set([short.id, live.id]));
    expect(JSON.stringify(rows[0]!.warnings)).toContain("Worked explanation updated");

    // The import page now offers the fixed draft for publishing, and not the live one.
    const pending = await publish.unpublishedFromImport(db, again.importId);
    expect(pending.map((p) => p.questionId)).toEqual([short.id]);
  }, 120_000);

  it("lets a super admin publish their own question without review, recording that nobody else read it", async () => {
    const mine = await db.aptitudeQuestion.findFirstOrThrow({
      where: { id: { in: importedIds }, status: "DRAFT" },
      select: { id: true },
    });
    await db.aptitudeQuestion.update({ where: { id: mine.id }, data: { authorId } });

    await rolledBack(async (tx) => {
      // The ordinary publish still refuses the author...
      await expect(
        publish.publishQuestion(tx, { actorId: authorId, questionId: mine.id, skipReview: false, now: new Date() }),
      ).rejects.toThrow(/second pair of eyes/i);
      // ...and the explicit waiver does not.
      const done = await publish.publishQuestion(tx, {
        actorId: authorId,
        questionId: mine.id,
        skipReview: true,
        now: new Date(),
      });
      expect(done.reviewSkipped).toBe(true);
      const row = await tx.aptitudeQuestion.findUniqueOrThrow({
        where: { id: mine.id },
        select: { status: true, reviewedById: true, publishedAt: true },
      });
      expect(row.status).toBe("PUBLISHED");
      expect(row.reviewedById).toBeNull();
      expect(row.publishedAt).not.toBeNull();
    });

    const after = await db.aptitudeQuestion.findUniqueOrThrow({ where: { id: mine.id }, select: { status: true } });
    expect(after.status).toBe("DRAFT");
    await db.aptitudeQuestion.update({ where: { id: mine.id }, data: { authorId: null } });
  }, 120_000);

  it("publishes a whole import without review, and a question that fails the gate stays a draft with its reason", async () => {
    const outcome = await importCsv(csv({ rows: 4, withBadKey: false, batch: "bulk" }), `${tag}-bulk`);
    expect(outcome.created).toBe(4);
    const rows = await db.aptitudeQuestion.findMany({
      where: { sourceBatch: `${tag}-bulk` },
      select: { id: true, displayCode: true },
      orderBy: { displayCode: "asc" },
    });
    importedIds.push(...rows.map((row) => row.id));
    // A draft may hold a short explanation; publishing may not.
    await db.aptitudeQuestion.update({ where: { id: rows[0]!.id }, data: { explanation: "Too short." } });

    const pending = await publish.unpublishedFromImport(db, outcome.importId);
    expect(pending.map((row) => row.questionId).sort()).toEqual(rows.map((row) => row.id).sort());

    await rolledBack(async (tx) => {
      const result = await publish.publishImportWithoutReview(tx, {
        actorId: authorId,
        importId: outcome.importId,
        now: new Date(),
      });
      expect(result.published).toHaveLength(3);
      expect(result.failed).toHaveLength(1);
      expect(result.failed[0]!.displayCode).toBe(rows[0]!.displayCode);
      expect(result.failed[0]!.message).toMatch(/explanation/i);
      const statuses = await tx.aptitudeQuestion.findMany({
        where: { id: { in: rows.map((row) => row.id) } },
        select: { id: true, status: true },
      });
      expect(statuses.filter((row) => row.status === "PUBLISHED")).toHaveLength(3);
      expect(statuses.find((row) => row.id === rows[0]!.id)!.status).toBe("DRAFT");
      // Nothing left to publish but the one that failed.
      expect((await publish.unpublishedFromImport(tx, outcome.importId)).map((row) => row.questionId)).toEqual([
        rows[0]!.id,
      ]);
    });

    const after = await db.aptitudeQuestion.findMany({
      where: { id: { in: rows.map((row) => row.id) } },
      select: { status: true },
    });
    expect(new Set(after.map((row) => row.status))).toEqual(new Set(["DRAFT"]));
  }, 120_000);

  it("will not publish an import without the explicit confirmation", async () => {
    const latest = await db.aptitudeImport.findFirstOrThrow({
      where: { uploadedById: authorId },
      orderBy: { startedAt: "desc" },
      select: { id: true },
    });
    const refused = await publishAptitudeImportWithoutReview({ importId: latest.id });
    expect(refused.ok).toBe(false);
    const stillDraft = await db.aptitudeQuestion.count({
      where: { id: { in: importedIds }, status: "PUBLISHED" },
    });
    expect(stillDraft).toBe(0);
  }, 120_000);

  it("publishes the questions ticked on the bank list, and reports each one it could not", async () => {
    const outcome = await importCsv(csv({ rows: 3, withBadKey: false, batch: "picked" }), `${tag}-picked`);
    expect(outcome.created).toBe(3);
    const rows = await db.aptitudeQuestion.findMany({
      where: { sourceBatch: `${tag}-picked` },
      select: { id: true, displayCode: true },
      orderBy: { displayCode: "asc" },
    });
    importedIds.push(...rows.map((row) => row.id));
    const [good, short, untouched] = rows as [(typeof rows)[0], (typeof rows)[0], (typeof rows)[0]];
    await db.aptitudeQuestion.update({ where: { id: short.id }, data: { explanation: "Too short." } });

    await rolledBack(async (tx) => {
      const result = await publish.publishSelectionWithoutReview(tx, {
        actorId: authorId,
        // A duplicate tick, and an id that does not exist.
        questionIds: [good.id, short.id, good.id, "no-such-question"],
        now: new Date(),
      });
      expect(result.published.map((question) => question.id)).toEqual([good.id]);
      expect(result.failed).toHaveLength(2);
      expect(result.failed.find((failure) => failure.questionId === short.id)!.message).toMatch(/explanation/i);
      expect(result.failed.find((failure) => failure.questionId === short.id)!.displayCode).toBe(short.displayCode);
      expect(result.failed.find((failure) => failure.questionId === "no-such-question")!.message).toMatch(/not found/i);

      const after = await tx.aptitudeQuestion.findMany({
        where: { id: { in: rows.map((row) => row.id) } },
        select: { id: true, status: true },
      });
      const status = new Map(after.map((row) => [row.id, row.status]));
      expect(status.get(good.id)).toBe("PUBLISHED");
      expect(status.get(short.id)).toBe("DRAFT");
      // Not ticked, so not touched.
      expect(status.get(untouched.id)).toBe("DRAFT");

      // Ticking it again is reported, not an error.
      const again = await publish.publishSelectionWithoutReview(tx, {
        actorId: authorId,
        questionIds: [good.id],
        now: new Date(),
      });
      expect(again.published).toHaveLength(0);
      expect(again.failed[0]!.message).toMatch(/already published/i);
    });

    const after = await db.aptitudeQuestion.count({ where: { id: { in: rows.map((row) => row.id) }, status: "PUBLISHED" } });
    expect(after).toBe(0);
  }, 120_000);

  it("will not publish a selection without the confirmation, or an empty one", async () => {
    const one = await db.aptitudeQuestion.findFirstOrThrow({ where: { id: { in: importedIds } }, select: { id: true } });
    expect((await publishSelectedAptitudeQuestions({ questionIds: [one.id] })).ok).toBe(false);
    expect((await publishSelectedAptitudeQuestions({ questionIds: [], confirm: true })).ok).toBe(false);
    expect(await db.aptitudeQuestion.count({ where: { id: { in: importedIds }, status: "PUBLISHED" } })).toBe(0);
  }, 120_000);
});

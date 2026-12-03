import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * "Publish now": a NEW problem's first revision published by one admin,
 * without a second admin's approval (and, when asked, without validation),
 * against a real Postgres (recx_test), through publishProblemVersion with
 * the real guards and the real audit chain.
 *
 *   - It needs the originality attestation, recorded as a SUBMITTED review.
 *   - It is only for a problem that has never been published: a live
 *     problem's new revision still needs a second admin.
 *   - Content errors, a retired problem and concurrency still refuse.
 *   - The frozen revision (publishedWithoutReview) and the SENSITIVE audit
 *     row (reviewSkipped) record it; the CHECK guard refuses the flag on a
 *     revision that is not frozen.
 *
 * Opt-in: RECX_DB_TESTS=1 (RECX_TEST_DATABASE_URL overrides the URL; it must
 * name a *_test database).
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";
const TEST_URL = process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";

const h = await vi.hoisted(async () => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL = process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const objects = new Map<string, Buffer>();
  return {
    als: new AsyncLocalStorage<{ id: string; role: string }>(),
    store: {
      driver: "local" as const,
      async put(key: string, bytes: Buffer) {
        const seen = objects.get(key);
        if (seen && !seen.equals(bytes)) throw new Error(`ImmutableKeyError: ${key}`);
        objects.set(key, bytes);
      },
      async get(key: string) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error(`missing ${key}`);
        return bytes;
      },
      async exists(key: string) {
        return objects.has(key);
      },
      async stream(key: string): Promise<ReadableStream<Uint8Array>> {
        return new Blob([new Uint8Array(objects.get(key) ?? Buffer.alloc(0))]).stream();
      },
    },
  };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => h.als.getStore() ?? null }));
vi.mock("@/lib/judge/queue", () => ({ enqueueJudge: async () => true }));
vi.mock("@/lib/redis", () => ({
  redis: () => ({ publish: async () => 1 }),
  newSubscriber: () => {
    throw new Error("no subscribers in this test");
  },
}));
vi.mock("@/lib/testdata/store", () => ({ getTestDataStore: () => h.store }));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

type Modules = {
  db: (typeof import("@/lib/db"))["db"];
  actions: typeof import("@/server/actions/admin-problems");
  validation: typeof import("@/lib/judge/validation");
  readiness: typeof import("@/lib/authoring/readiness");
  blobs: typeof import("@/lib/testdata/blobs");
  fixtures: typeof import("./support/authoring-fixtures");
};

const BASE_MS = 1500;
const MEMORY_KB = 131_072;

describe.skipIf(!ENABLED)("publishing a new problem without review (recx_test)", () => {
  const tag = `pwr-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let m: Modules;
  const problemIds: string[] = [];
  const userIds: string[] = [];
  const blobShas: string[] = [];
  let author: { id: string; role: string };
  let student: { id: string; role: string };
  let seq = 0;

  const as = <T>(user: { id: string; role: string }, fn: () => Promise<T>) => h.als.run(user, fn);

  async function createProblem(): Promise<string> {
    const n = ++seq;
    const p = await m.db.problem.create({
      data: { slug: `${tag}-p${n}`, displayCode: `${tag}-R${n}`.toUpperCase(), title: "Unreviewed fixture", difficulty: "EASY" },
      select: { id: true },
    });
    problemIds.push(p.id);
    return p.id;
  }

  /** A DRAFT by `author` with a C++ model and no validation. */
  async function draft(problemId: string, options: { revision?: number; tests?: boolean } = {}): Promise<string> {
    const { revision = 1, tests = true } = options;
    const blob = async (text: string) => {
      const b = await m.blobs.ensureTestBlob(m.db, h.store, Buffer.from(text, "utf8"));
      blobShas.push(b.sha256);
      return b.sha256;
    };
    const v = await m.db.problemVersion.create({
      data: {
        problemId,
        revision,
        status: "DRAFT",
        title: "Unreviewed fixture",
        difficulty: "EASY",
        statementMd: "Print the input in upper case.",
        ioMode: "STDIN",
        compareMode: "TOKEN",
        timeLimitMs: BASE_MS,
        memoryLimitKb: MEMORY_KB,
        createdById: author.id,
        lastEditedById: author.id,
      },
      select: { id: true },
    });
    if (tests) {
      await m.db.testCase.createMany({
        data: [
          { problemVersionId: v.id, index: 0, isSample: true, inputSha256: await blob(`${tag} in a\n`), outputSha256: await blob(`${tag} OUT A\n`) },
          { problemVersionId: v.id, index: 1, isSample: false, inputSha256: await blob(`${tag} in b\n`), outputSha256: await blob(`${tag} OUT B\n`) },
        ],
      });
    }
    await m.db.referenceSolution.create({
      data: { problemVersionId: v.id, language: "cpp20", label: "Model", source: `// ${tag}\nint main(){}\n`, expectedVerdict: "AC" },
    });
    return v.id;
  }

  const problemVersionOf = async (problemId: string) =>
    (await m.db.problem.findUniqueOrThrow({ where: { id: problemId }, select: { version: true } })).version;
  const publishNow = (versionId: string, expectedProblemVersion: number, extra: { attestOriginal?: boolean; skipValidation?: boolean } = {}) =>
    as(author, () =>
      m.actions.publishProblemVersion({ versionId, expectedProblemVersion, skipReview: true, attestOriginal: true, skipValidation: true, ...extra }),
    );

  beforeAll(async () => {
    if (!new URL(TEST_URL).pathname.endsWith("_test")) {
      throw new Error(`Refusing to run against a non-test database: ${new URL(TEST_URL).pathname}`);
    }
    const [dbModule, actions, validation, readiness, blobs, fixtures] = await Promise.all([
      import("@/lib/db"),
      import("@/server/actions/admin-problems"),
      import("@/lib/judge/validation"),
      import("@/lib/authoring/readiness"),
      import("@/lib/testdata/blobs"),
      import("./support/authoring-fixtures"),
    ]);
    m = { db: dbModule.db, actions, validation, readiness, blobs, fixtures };
    await fixtures.enableLanguages(m.db);
    author = await fixtures.createUser(m.db, tag, "author", "ADMIN");
    student = await fixtures.createUser(m.db, tag, "student", "STUDENT");
    userIds.push(author.id, student.id);
  }, 60_000);

  afterAll(async () => {
    if (!m) return;
    try {
      await m.fixtures.cleanup(m.db, { problemIds, userIds, blobShas });
    } finally {
      await m.db.$disconnect();
    }
  }, 60_000);

  it("the author publishes a new problem's draft directly: attested, recorded, audited", async () => {
    const problemId = await createProblem();
    const versionId = await draft(problemId);
    const t0 = new Date(Date.now() - 1000);

    expect(await m.readiness.getPublishReadiness(versionId)).toMatchObject({ canPublishWithoutReview: true, publishable: false });

    // The default publish still needs approval.
    const expected = await problemVersionOf(problemId);
    const plain = await as(author, () => m.actions.publishProblemVersion({ versionId, expectedProblemVersion: expected, skipValidation: true }));
    expect(plain).toMatchObject({ ok: false, error: `Publishing is blocked: ${m.validation.NOT_APPROVED_BLOCKER}` });
    // The attestation is required.
    const unattested = await publishNow(versionId, expected, { attestOriginal: false });
    expect(unattested).toMatchObject({ ok: false, error: expect.stringMatching(/originally authored/) });
    // Validation is not waived unless asked for.
    const validating = await publishNow(versionId, expected, { skipValidation: false });
    expect(validating).toMatchObject({ ok: false, error: expect.stringMatching(/Publishing is blocked: Validation has not been started/) });
    // Students cannot.
    const byStudent = await as(student, () =>
      m.actions.publishProblemVersion({ versionId, expectedProblemVersion: expected, skipReview: true, attestOriginal: true }),
    );
    expect(byStudent).toMatchObject({ ok: false });
    expect((await m.db.problemVersion.findUniqueOrThrow({ where: { id: versionId } })).frozenAt).toBeNull();

    expect(await publishNow(versionId, expected)).toEqual({ ok: true, data: { problemId, revision: 1 } });
    const version = await m.db.problemVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "PUBLISHED", publishedWithoutReview: true, publishedWithoutValidation: true, approvedAt: null });
    expect(version.frozenAt).not.toBeNull();
    expect(await m.db.problem.findUniqueOrThrow({ where: { id: problemId } })).toMatchObject({
      liveVersionId: versionId,
      status: "PUBLISHED",
      version: expected + 1,
    });
    const reviews = await m.db.problemReview.findMany({ where: { problemVersionId: versionId } });
    expect(reviews).toEqual([expect.objectContaining({ action: "SUBMITTED", actorId: author.id, attestedOriginal: true })]);
    const audits = await m.db.auditLog.findMany({ where: { action: "problem.published", entityId: problemId, createdAt: { gte: t0 } } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorId: author.id, sensitivity: "SENSITIVE" });
    expect(audits[0]!.metadata).toMatchObject({ versionId, reviewSkipped: true, attestedOriginal: true, validationSkipped: true });
    expect(await m.readiness.getPublishReadiness(versionId)).toMatchObject({
      frozen: true,
      publishedWithoutReview: true,
      canPublishWithoutReview: false,
    });

    // A new revision of the now-live problem needs a second admin again.
    const next = await draft(problemId, { revision: 2 });
    expect((await m.readiness.getPublishReadiness(next)).canPublishWithoutReview).toBe(false);
    const revision = await publishNow(next, await problemVersionOf(problemId));
    expect(revision).toMatchObject({ ok: false, error: `Publishing is blocked: ${m.validation.REVIEW_NEEDED_FOR_REVISION_BLOCKER}` });
    expect(await m.db.problemVersion.findUniqueOrThrow({ where: { id: next } })).toMatchObject({ frozenAt: null, publishedWithoutReview: false });
    expect(await m.db.problemReview.count({ where: { problemVersionId: next } })).toBe(0);
  }, 120_000);

  it("content errors, a retired problem and a stale version still refuse", async () => {
    const noTestsProblem = await createProblem();
    const noTests = await draft(noTestsProblem, { tests: false });
    expect((await m.readiness.getPublishReadiness(noTests)).canPublishWithoutReview).toBe(false);
    const content = await publishNow(noTests, await problemVersionOf(noTestsProblem));
    expect(content).toMatchObject({ ok: false, error: expect.stringMatching(/Publishing is blocked/) });
    expect(content).not.toMatchObject({ error: expect.stringMatching(/approved|Validation/) });

    const retiredProblem = await createProblem();
    const retired = await draft(retiredProblem);
    await m.db.problem.update({ where: { id: retiredProblem }, data: { status: "RETIRED" } });
    expect(await publishNow(retired, await problemVersionOf(retiredProblem))).toMatchObject({
      ok: false,
      error: `Publishing is blocked: ${m.validation.RETIRED_BLOCKER}`,
    });

    const staleProblem = await createProblem();
    const stale = await draft(staleProblem);
    expect(await publishNow(stale, (await problemVersionOf(staleProblem)) + 3)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/changed concurrently/),
    });

    for (const id of [noTests, retired, stale]) {
      expect(await m.db.problemVersion.findUniqueOrThrow({ where: { id } })).toMatchObject({ frozenAt: null, publishedWithoutReview: false });
      expect(await m.db.problemReview.count({ where: { problemVersionId: id } })).toBe(0);
    }
  }, 120_000);

  it("the database refuses publishedWithoutReview on a revision that is not frozen", async () => {
    const versionId = await draft(await createProblem());
    await expect(m.db.problemVersion.update({ where: { id: versionId }, data: { publishedWithoutReview: true } })).rejects.toThrow(
      /ProblemVersion_review_skipped_when_frozen/,
    );
  });
});

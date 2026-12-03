import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deriveTimeLimitMs, JUDGE_PROTOCOL_VERSION, LANGUAGE_CATALOG } from "@recx/shared";

/**
 * Publishing a revision WITHOUT validation, against a real Postgres
 * (recx_test), through the server actions approveVersion and
 * publishProblemVersion with the real guards and the real audit chain.
 *
 *   - The waiver is explicit: the default approve and publish still refuse
 *     an unvalidated revision.
 *   - It waives the validation blockers only: content errors, the approval
 *     requirement, self-approval, a retired problem, optimistic concurrency
 *     and the frozen rules all still refuse.
 *   - Limits are still written (the declared base limit × each language's
 *     fallback multiplier), and a submission to the published revision is
 *     claimed by a judge node with exactly those limits.
 *   - The approval's review row, the frozen revision and both SENSITIVE
 *     audit rows record validationSkipped; the two CHECK guards refuse the
 *     flag anywhere else.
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
  claim: typeof import("@/lib/judge/claim");
  nodeAuth: typeof import("@/lib/judge/node-auth");
  blobs: typeof import("@/lib/testdata/blobs");
  fixtures: typeof import("./support/authoring-fixtures");
};

type Runs = "none" | "matched" | "failed";

const BASE_MS = 1500;
const MEMORY_KB = 131_072;

describe.skipIf(!ENABLED)("publishing without validation (recx_test)", () => {
  const tag = `pwv-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let m: Modules;
  const problemIds: string[] = [];
  const userIds: string[] = [];
  const blobShas: string[] = [];
  const nodeIds: string[] = [];
  let configIds: Record<string, string> = {};
  let author: { id: string; role: string };
  let reviewer: { id: string; role: string };
  let publisher: { id: string; role: string };
  let student: { id: string; role: string };
  let seq = 0;

  const as = <T>(user: { id: string; role: string }, fn: () => Promise<T>) => h.als.run(user, fn);

  async function createProblem(): Promise<string> {
    const n = ++seq;
    const p = await m.db.problem.create({
      data: { slug: `${tag}-p${n}`, displayCode: `${tag}-W${n}`.toUpperCase(), title: "Unvalidated fixture", difficulty: "EASY" },
      select: { id: true },
    });
    problemIds.push(p.id);
    return p.id;
  }

  /** An IN_REVIEW draft by `author` (approved by `reviewer` when asked), with a C++ model whose validation is `runs`. */
  async function draft(problemId: string, options: { approved?: boolean; tests?: boolean; runs?: Runs } = {}): Promise<string> {
    const { approved = false, tests = true, runs = "none" } = options;
    const blob = async (text: string) => {
      const b = await m.blobs.ensureTestBlob(m.db, h.store, Buffer.from(text, "utf8"));
      blobShas.push(b.sha256);
      return b.sha256;
    };
    const v = await m.db.problemVersion.create({
      data: {
        problemId,
        revision: 1,
        status: "IN_REVIEW",
        title: "Unvalidated fixture",
        difficulty: "EASY",
        statementMd: "Print the input in upper case.",
        ioMode: "STDIN",
        compareMode: "TOKEN",
        timeLimitMs: BASE_MS,
        memoryLimitKb: MEMORY_KB,
        createdById: author.id,
        lastEditedById: author.id,
        submittedById: author.id,
        submittedForReviewAt: new Date(),
        ...(approved ? { approvedAt: new Date(), approvedById: reviewer.id } : {}),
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
    const ref = await m.db.referenceSolution.create({
      data: { problemVersionId: v.id, language: "cpp20", label: "Model", source: `// ${tag}\nint main(){}\n`, expectedVerdict: "AC" },
      select: { id: true },
    });
    if (runs !== "none") {
      await m.db.validationRun.create({
        data: {
          problemVersionId: v.id,
          referenceSolutionId: ref.id,
          language: "cpp20",
          languageConfigId: configIds["cpp20"]!,
          status: "DONE",
          judgeState: "DONE",
          verdict: runs === "matched" ? "AC" : "TLE",
          outcome: runs === "matched" ? "MATCHED" : "MISMATCHED",
          // A failed model measured at the ceiling: it must never set a limit.
          measuredMs: runs === "matched" ? 900 : 10_000,
          judgeSeq: 0,
          judgedAt: new Date(),
        },
      });
    }
    return v.id;
  }

  const problemVersionOf = async (problemId: string) =>
    (await m.db.problem.findUniqueOrThrow({ where: { id: problemId }, select: { version: true } })).version;
  const fallbackMs = (key: "cpp20" | "py312") =>
    deriveTimeLimitMs({
      baseMs: BASE_MS,
      measuredModelMs: null,
      multiplier: LANGUAGE_CATALOG[key].fallbackMultiplier,
      extraMs: LANGUAGE_CATALOG[key].fallbackExtraMs,
    });
  const limitsOf = (versionId: string) =>
    m.db.problemLanguageLimit.findMany({ where: { problemVersionId: versionId }, orderBy: { language: "asc" } });
  const publish = (user: { id: string; role: string }, versionId: string, expectedProblemVersion: number, skipValidation?: boolean) =>
    as(user, () => m.actions.publishProblemVersion({ versionId, expectedProblemVersion, ...(skipValidation ? { skipValidation } : {}) }));

  beforeAll(async () => {
    if (!new URL(TEST_URL).pathname.endsWith("_test")) {
      throw new Error(`Refusing to run against a non-test database: ${new URL(TEST_URL).pathname}`);
    }
    const [dbModule, actions, validation, readiness, claim, nodeAuth, blobs, fixtures] = await Promise.all([
      import("@/lib/db"),
      import("@/server/actions/admin-problems"),
      import("@/lib/judge/validation"),
      import("@/lib/authoring/readiness"),
      import("@/lib/judge/claim"),
      import("@/lib/judge/node-auth"),
      import("@/lib/testdata/blobs"),
      import("./support/authoring-fixtures"),
    ]);
    m = { db: dbModule.db, actions, validation, readiness, claim, nodeAuth, blobs, fixtures };
    configIds = await fixtures.enableLanguages(m.db);
    author = await fixtures.createUser(m.db, tag, "author", "ADMIN");
    reviewer = await fixtures.createUser(m.db, tag, "reviewer", "ADMIN");
    publisher = await fixtures.createUser(m.db, tag, "publisher", "ADMIN");
    student = await fixtures.createUser(m.db, tag, "student", "STUDENT");
    userIds.push(author.id, reviewer.id, publisher.id, student.id);
  }, 60_000);

  afterAll(async () => {
    if (!m) return;
    try {
      await m.fixtures.cleanup(m.db, { problemIds, userIds, blobShas });
      await m.db.judgeNode.deleteMany({ where: { id: { in: nodeIds } } });
    } finally {
      await m.db.$disconnect();
    }
  }, 60_000);

  it("approve and publish without validation, explicitly; fallback limits; audited; a submission is judged with those limits", async () => {
    const problemId = await createProblem();
    const versionId = await draft(problemId);
    const t0 = new Date(Date.now() - 1000);
    expect((await m.validation.getValidationStatus(versionId)).phase).toBe("NOT_STARTED");

    // The default approve is unchanged: validation must be complete.
    const refused = await as(reviewer, () => m.actions.approveVersion({ versionId }));
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/Approval is blocked: Validation has not been started/) });
    // Two-person review stays: the author cannot approve, with or without validation.
    const self = await as(author, () => m.actions.approveVersion({ versionId, skipValidation: true }));
    expect(self).toMatchObject({ ok: false, error: expect.stringMatching(/cannot approve it/) });

    expect(await as(reviewer, () => m.actions.approveVersion({ versionId, skipValidation: true }))).toMatchObject({ ok: true });
    const approval = await m.db.problemReview.findFirstOrThrow({ where: { problemVersionId: versionId, action: "APPROVED" } });
    expect(approval).toMatchObject({ actorId: reviewer.id, validationSkipped: true });
    const approvedAudit = await m.db.auditLog.findFirstOrThrow({ where: { action: "problem.review.approved", entityId: versionId } });
    expect(approvedAudit).toMatchObject({ actorId: reviewer.id, sensitivity: "SENSITIVE" });
    expect(approvedAudit.metadata).toMatchObject({ validationSkipped: true });

    const ready = await m.readiness.getPublishReadiness(versionId);
    expect(ready).toMatchObject({
      approved: true,
      approvedWithoutValidation: true,
      publishable: false,
      publishableWithoutValidation: true,
      publishedWithoutValidation: false,
    });

    // The default publish is unchanged: still blocked by validation.
    const expected = await problemVersionOf(problemId);
    const blocked = await publish(publisher, versionId, expected);
    expect(blocked).toMatchObject({ ok: false, error: expect.stringMatching(/Publishing is blocked: Validation has not been started/) });
    expect((await m.db.problemVersion.findUniqueOrThrow({ where: { id: versionId } })).frozenAt).toBeNull();

    expect(await publish(publisher, versionId, expected, true)).toEqual({ ok: true, data: { problemId, revision: 1 } });
    const version = await m.db.problemVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "PUBLISHED", publishedWithoutValidation: true });
    expect(version.frozenAt).not.toBeNull();
    expect(version.bundleKey).toMatch(/\/tests\.tar\.zst$/);
    expect(await m.db.problem.findUniqueOrThrow({ where: { id: problemId } })).toMatchObject({
      liveVersionId: versionId,
      status: "PUBLISHED",
      version: expected + 1,
    });

    // Limits are written for every enabled language: the declared base limit × its fallback multiplier.
    const limits = await limitsOf(versionId);
    const byLanguage = Object.fromEntries(limits.map((l) => [l.language, l]));
    for (const key of ["cpp20", "py312"] as const) {
      expect(byLanguage[key]).toMatchObject({ timeLimitMs: fallbackMs(key), memoryLimitKb: MEMORY_KB, measuredModelMs: null, measuredOnGeneration: null });
    }
    // Nothing was measured, so the reference solution has no timing either.
    expect((await m.db.referenceSolution.findFirstOrThrow({ where: { problemVersionId: versionId } })).measuredMs).toBeNull();

    const publishedAudits = await m.db.auditLog.findMany({ where: { action: "problem.published", entityId: problemId, createdAt: { gte: t0 } } });
    expect(publishedAudits).toHaveLength(1);
    expect(publishedAudits[0]).toMatchObject({ actorId: publisher.id, sensitivity: "SENSITIVE" });
    expect(publishedAudits[0]!.metadata).toMatchObject({ versionId, validationSkipped: true });

    const live = await m.readiness.getPublishReadiness(versionId);
    expect(live).toMatchObject({ frozen: true, publishedWithoutValidation: true, publishableWithoutValidation: false });

    // The frozen rules still apply: a second publish, waiver or not, is refused.
    const again = await publish(publisher, versionId, expected + 1, true);
    expect(again).toMatchObject({ ok: false, error: expect.stringMatching(/already published/) });

    // A submission to it is judged: the claim reads the fallback limit rows.
    const token = randomBytes(32).toString("base64url");
    const nodeId = `${tag}-node`;
    await m.db.judgeNode.create({
      data: {
        id: nodeId,
        hostname: "publish-without-validation-test",
        tokenHash: m.nodeAuth.hashNodeToken(token),
        status: "ONLINE",
        sensitiveLanesOk: false,
        startupMs: {},
        workerVersion: "0.4.0-test",
        calibrationScore: 1000,
      },
    });
    nodeIds.push(nodeId);
    const submission = await m.db.submission.create({
      data: {
        userId: student.id,
        problemId,
        problemVersionId: versionId,
        languageConfigId: configIds["py312"]!,
        language: "py312",
        origin: "PRACTICE",
        lane: "PRACTICE",
        status: "QUEUED",
        judgeState: "DISPATCHED",
        totalCases: 2,
        sourceSha256: "0".repeat(64),
        sourceBytes: 22,
        source: { create: { source: "print(input().upper())\n" } },
      },
      select: { id: true },
    });
    const node = await m.db.judgeNode.findUniqueOrThrow({ where: { id: nodeId } });
    const outcome = await m.claim.claimJob(node, { protocolVersion: JUDGE_PROTOCOL_VERSION, kind: "submission", id: submission.id });
    if (!outcome.claimed) throw new Error(`claim refused: ${outcome.refusal.reason}`);
    if (outcome.spec.engine !== "isolate") throw new Error(`expected an isolate spec, got ${outcome.spec.engine}`);
    expect(outcome.spec.timeLimitMs).toBe(fallbackMs("py312"));
    expect(outcome.spec.memoryLimitKb).toBe(MEMORY_KB);
    expect(outcome.spec.tests).toHaveLength(2);
  }, 120_000);

  it("waives only validation: content errors, approval, a retired problem and a stale version still refuse", async () => {
    // Content errors (no tests) block approval and publishing, waiver or not.
    const noTestsProblem = await createProblem();
    const noTests = await draft(noTestsProblem, { tests: false });
    const contentApprove = await as(reviewer, () => m.actions.approveVersion({ versionId: noTests, skipValidation: true }));
    expect(contentApprove).toMatchObject({ ok: false, error: expect.stringMatching(/Approval is blocked/) });
    expect(contentApprove).not.toMatchObject({ error: expect.stringMatching(/Validation/) });
    expect(await m.db.problemReview.count({ where: { problemVersionId: noTests, action: "APPROVED" } })).toBe(0);
    await m.db.problemVersion.update({ where: { id: noTests }, data: { approvedAt: new Date(), approvedById: reviewer.id } });
    const contentPublish = await publish(publisher, noTests, await problemVersionOf(noTestsProblem), true);
    expect(contentPublish).toMatchObject({ ok: false, error: expect.stringMatching(/Publishing is blocked/) });
    expect(contentPublish).not.toMatchObject({ error: expect.stringMatching(/Validation/) });
    expect((await m.readiness.getPublishReadiness(noTests)).publishableWithoutValidation).toBe(false);

    // Not approved: the two-person review is never waived.
    const unapprovedProblem = await createProblem();
    const unapproved = await draft(unapprovedProblem);
    const notApproved = await publish(publisher, unapproved, await problemVersionOf(unapprovedProblem), true);
    expect(notApproved).toMatchObject({ ok: false, error: `Publishing is blocked: ${m.validation.NOT_APPROVED_BLOCKER}` });
    expect((await m.readiness.getPublishReadiness(unapproved)).publishableWithoutValidation).toBe(false);

    // A retired problem.
    const retiredProblem = await createProblem();
    const retired = await draft(retiredProblem, { approved: true });
    await m.db.problem.update({ where: { id: retiredProblem }, data: { status: "RETIRED" } });
    const retiredPublish = await publish(publisher, retired, await problemVersionOf(retiredProblem), true);
    expect(retiredPublish).toMatchObject({ ok: false, error: `Publishing is blocked: ${m.validation.RETIRED_BLOCKER}` });

    // Optimistic concurrency.
    const staleProblem = await createProblem();
    const stale = await draft(staleProblem, { approved: true });
    const conflict = await publish(publisher, stale, (await problemVersionOf(staleProblem)) + 3, true);
    expect(conflict).toMatchObject({ ok: false, error: expect.stringMatching(/changed concurrently/) });

    for (const id of [noTests, unapproved, retired, stale]) {
      const v = await m.db.problemVersion.findUniqueOrThrow({ where: { id }, include: { languageLimits: true } });
      expect(v.frozenAt).toBeNull();
      expect(v.publishedWithoutValidation).toBe(false);
      expect(v.languageLimits).toEqual([]);
    }
  }, 120_000);

  it("a failed model never sets a limit; a complete validation published with the option is recorded as validated", async () => {
    // Stage 1 failed (a TLE at the ceiling): the waiver falls back, it does not use the failed timing.
    const failedProblem = await createProblem();
    const failed = await draft(failedProblem, { approved: true, runs: "failed" });
    expect((await m.validation.getValidationStatus(failed)).phase).toBe("STAGE1_FAILED");
    expect(await publish(publisher, failed, await problemVersionOf(failedProblem), true)).toMatchObject({ ok: true });
    const failedLimits = await limitsOf(failed);
    expect(failedLimits.find((l) => l.language === "cpp20")).toMatchObject({ timeLimitMs: fallbackMs("cpp20"), measuredModelMs: null });
    expect((await m.db.referenceSolution.findFirstOrThrow({ where: { problemVersionId: failed } })).measuredMs).toBeNull();
    expect((await m.db.problemVersion.findUniqueOrThrow({ where: { id: failed } })).publishedWithoutValidation).toBe(true);

    // Validation complete: the option waives nothing, so nothing is recorded as skipped and the measured limits apply.
    const validatedProblem = await createProblem();
    const validated = await draft(validatedProblem, { runs: "matched" });
    expect(await as(reviewer, () => m.actions.approveVersion({ versionId: validated, skipValidation: true }))).toMatchObject({ ok: true });
    expect(await m.db.problemReview.findFirstOrThrow({ where: { problemVersionId: validated, action: "APPROVED" } })).toMatchObject({
      validationSkipped: false,
    });
    const t0 = new Date(Date.now() - 1000);
    expect(await publish(publisher, validated, await problemVersionOf(validatedProblem), true)).toMatchObject({ ok: true });
    expect((await m.db.problemVersion.findUniqueOrThrow({ where: { id: validated } })).publishedWithoutValidation).toBe(false);
    expect((await limitsOf(validated)).find((l) => l.language === "cpp20")).toMatchObject({ measuredModelMs: 900 });
    const audit = await m.db.auditLog.findFirstOrThrow({ where: { action: "problem.published", entityId: validatedProblem, createdAt: { gte: t0 } } });
    expect(audit.metadata).not.toHaveProperty("validationSkipped");
  }, 120_000);

  it("the database refuses the waiver flag anywhere but an approval and a frozen revision", async () => {
    const problemId = await createProblem();
    const versionId = await draft(problemId);
    await expect(
      m.db.problemReview.create({ data: { problemVersionId: versionId, action: "SUBMITTED", actorId: author.id, validationSkipped: true } }),
    ).rejects.toThrow(/ProblemReview_validation_skipped_approval_only/);
    await expect(m.db.problemVersion.update({ where: { id: versionId }, data: { publishedWithoutValidation: true } })).rejects.toThrow(
      /ProblemVersion_validation_skipped_when_frozen/,
    );
  });
});

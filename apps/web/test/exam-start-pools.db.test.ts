import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { freeDisplayCode } from "./support/display-code";

/**
 * Question pools, through the real `startOrResumeAttempt` against a real
 * PostgreSQL: several problems for one question number, one drawn per
 * candidate, and never the same problem for two candidates who start one
 * after the other.
 *
 * The pure rule is unit-tested in packages/shared/test/exam-pools.test.ts.
 * What only a database can show is the part that makes "one after the
 * other" mean something: the predecessor read and the new sitting written
 * under one lock, so candidates pressing Start in the same instant are
 * still drawn in a single line rather than each against the same
 * predecessor -- which would let two of them draw the same problem.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";
const URL_ = () => process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";

vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "exam-pools-test" }),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/lib/ip", async () => {
  const { createHash } = await import("node:crypto");
  const hash = (value: string) => createHash("sha256").update(`${value}:test-pepper`).digest("hex");
  return {
    requestIp: async () => "10.0.0.1",
    requestIpHash: async () => hash("10.0.0.1"),
    hashIp: (ip: string) => hash(ip),
    hashUserAgent: (ua: string) => hash(ua),
  };
});
vi.mock("@/lib/exam/webauthn", () => ({
  freshAssertionFor: async () => ({ deviceId: null, isLoaner: false }),
  consumeLoaner: async () => undefined,
}));

describe.skipIf(!ENABLED)("question pools at the start of a sitting, against recx_test", () => {
  const tag = `pool-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let db: import("@recx/db").Db;
  let start: typeof import("@/lib/exam/start");
  let actorId = "";
  let assessmentId = "";
  const studentIds: string[] = [];
  const problemIds: string[] = [];
  /** The plain question's version, and the pooled question's three. */
  let plainVersion = "";
  const pool: string[] = [];
  let plainQuestionId = "";
  let pooledQuestionId = "";

  const request = () => new Request("https://code.rec.edu.in/api/exam/start/" + tag, { method: "POST" });

  async function frozenProblem(suffix: string): Promise<string> {
    const problem = await db.problem.create({
      data: {
        slug: `${tag}-${suffix}`,
        displayCode: await freeDisplayCode(db),
        title: `Pool ${suffix}`,
        difficulty: "EASY",
        status: "PUBLISHED",
      },
      select: { id: true },
    });
    problemIds.push(problem.id);
    const version = await db.problemVersion.create({
      data: {
        problemId: problem.id,
        revision: 1,
        status: "PUBLISHED",
        title: `Pool ${suffix}`,
        difficulty: "EASY",
        statementMd: "Work it out.",
        ioMode: "STDIN",
        compareMode: "TOKEN",
        scoringMode: "ICPC",
        stopOnFirstFailure: true,
        timeLimitMs: 2000,
      } as never,
      select: { id: true },
    });
    // Frozen by UPDATE, because the guard refuses a row that arrives frozen.
    await db.$executeRawUnsafe(`UPDATE "ProblemVersion" SET "frozenAt" = now() WHERE id = $1`, version.id);
    await db.problem.update({ where: { id: problem.id }, data: { liveVersionId: version.id } });
    return version.id;
  }

  async function candidates(n: number): Promise<string[]> {
    const { recordConsent } = await import("@/lib/exam/consent");
    const made: string[] = [];
    for (let i = 0; i < n; i++) {
      const suffix = `${studentIds.length}`;
      const row = await db.user.create({
        data: {
          collegeId: `${tag}-s${suffix}`.slice(0, 32),
          email: `${tag}-s${suffix}@rec-code.example`,
          firstName: "Pool",
          lastName: `Candidate ${suffix}`,
          handle: `${tag}-s${suffix}`.slice(0, 30),
          role: "STUDENT",
        },
        select: { id: true },
      });
      studentIds.push(row.id);
      made.push(row.id);
      await recordConsent({ userId: row.id, assessmentId, ipHash: null });
    }
    return made;
  }

  async function startFor(userId: string) {
    const result = await start.startOrResumeAttempt({ request: request(), slug: tag, userId, sessionId: null });
    expect(result.ok, result.ok ? "" : JSON.stringify(result)).toBe(true);
    return result;
  }

  /** Every sitting of the paper, in the order they were drawn. */
  async function drawsInOrder(): Promise<Array<{ plain: string; pooled: string }>> {
    const rows = await db.assessmentAttempt.findMany({
      where: { assessmentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { layout: true },
    });
    const { parseAttemptLayout } = await import("@recx/shared");
    return rows.map((row) => {
      const questions = parseAttemptLayout(row.layout).questions;
      return {
        plain: questions.find((q) => q.questionId === plainQuestionId)!.problemVersionId,
        pooled: questions.find((q) => q.questionId === pooledQuestionId)!.problemVersionId,
      };
    });
  }

  beforeAll(async () => {
    const { createPrismaClient } = await import("@recx/db");
    db = createPrismaClient({ url: URL_(), log: [] });
    start = await import("@/lib/exam/start");

    const staff = await db.user.create({
      data: {
        collegeId: `${tag}-staff`.slice(0, 32),
        email: `${tag}-staff@rec-code.example`,
        firstName: "Pool",
        lastName: "Setter",
        handle: `${tag}-staff`.slice(0, 30),
        role: "ADMIN",
      },
      select: { id: true },
    });
    actorId = staff.id;

    plainVersion = await frozenProblem("plain");
    for (const suffix of ["a", "b", "c"]) pool.push(await frozenProblem(suffix));

    const assessment = await db.assessment.create({
      data: {
        slug: tag,
        title: "A paper with a pool",
        instructions: "Answer it.",
        status: "DRAFT",
        proctorMode: "ADVISORY",
        opensAt: new Date(Date.now() - 3_600_000),
        closesAt: new Date(Date.now() + 3_600_000),
        durationSec: 3_600,
        maxAttempts: 1,
        createdById: actorId,
      } as never,
      select: { id: true },
    });
    assessmentId = assessment.id;
    const plain = await db.assessmentProblem.create({
      data: { assessmentId, problemVersionId: plainVersion, position: 1, points: 5 },
      select: { id: true },
    });
    plainQuestionId = plain.id;
    const pooled = await db.assessmentProblem.create({
      data: { assessmentId, problemVersionId: pool[0]!, position: 2, points: 10 },
      select: { id: true },
    });
    pooledQuestionId = pooled.id;
    for (const version of pool.slice(1)) {
      await db.assessmentProblemAlternative.create({
        data: { assessmentProblemId: pooledQuestionId, assessmentId, problemVersionId: version },
      });
    }
    // Opened only once the paper is complete, as the action requires.
    await db.assessment.update({ where: { id: assessmentId }, data: { status: "OPEN" } });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.$executeRawUnsafe(
        `DELETE FROM "AuditLog" WHERE "entityType" = 'AssessmentAttempt' AND "entityId" IN (SELECT id FROM "AssessmentAttempt" WHERE "assessmentId" = $1)`,
        assessmentId,
      );
      await db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" DISABLE TRIGGER "AssessmentAttempt_machine"`);
      try {
        await db.$executeRawUnsafe(`DELETE FROM "AssessmentAttempt" WHERE "assessmentId" = $1`, assessmentId);
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" ENABLE TRIGGER "AssessmentAttempt_machine"`);
      }
      await db.$executeRawUnsafe(`ALTER TABLE "ConsentRecord" DISABLE TRIGGER "ConsentRecord_append_only"`);
      await db.$executeRawUnsafe(`DELETE FROM "ConsentRecord" WHERE "assessmentId" = $1`, assessmentId);
      await db.$executeRawUnsafe(`ALTER TABLE "ConsentRecord" ENABLE TRIGGER "ConsentRecord_append_only"`);
      await db.$executeRawUnsafe(`DELETE FROM "AssessmentProblem" WHERE "assessmentId" = $1`, assessmentId);
      await db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" DISABLE TRIGGER "Assessment_published_immutable"`);
      try {
        await db.$executeRawUnsafe(`DELETE FROM "Assessment" WHERE id = $1`, assessmentId);
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" ENABLE TRIGGER "Assessment_published_immutable"`);
      }
      await db.auditLog.deleteMany({ where: { actorId: { in: [actorId, ...studentIds] } } });
      await db.session.deleteMany({ where: { userId: { in: studentIds } } });
      await db.user.deleteMany({ where: { id: { in: [actorId, ...studentIds] } } });
      if (problemIds.length > 0) {
        const { cleanup } = await import("./support/authoring-fixtures");
        await cleanup(db as never, { problemIds, userIds: [], blobShas: [] });
      }
    } finally {
      await db.$disconnect();
    }
  }, 120_000);

  it("candidates starting one after another: each gets one problem of the pool, never their predecessor's", async () => {
    for (const userId of await candidates(12)) await startFor(userId);

    const draws = await drawsInOrder();
    expect(draws).toHaveLength(12);
    for (const [i, draw] of draws.entries()) {
      // The ordinary question is everybody's.
      expect(draw.plain).toBe(plainVersion);
      expect(pool).toContain(draw.pooled);
      if (i > 0) expect(draw.pooled, `candidates ${i} and ${i + 1} share a problem`).not.toBe(draws[i - 1]!.pooled);
    }
    // Random, not a rotation through two of them: across twelve sittings
    // more than two of the three problems turn up.
    expect(new Set(draws.map((d) => d.pooled)).size).toBeGreaterThan(1);
  }, 180_000);

  it("candidates pressing Start in the same instant are still drawn in one line", async () => {
    const together = await candidates(8);
    await Promise.all(together.map((userId) => startFor(userId)));

    const draws = await drawsInOrder();
    expect(draws).toHaveLength(20);
    for (let i = 1; i < draws.length; i++) {
      expect(draws[i]!.pooled, `sittings ${i} and ${i + 1} share a problem`).not.toBe(draws[i - 1]!.pooled);
    }
  }, 180_000);

  it("a resumed sitting keeps the problem it drew", async () => {
    const [userId] = studentIds;
    const before = await db.assessmentAttempt.findFirstOrThrow({
      where: { assessmentId, userId },
      select: { id: true, layout: true },
    });
    const resumed = await start.startOrResumeAttempt({ request: request(), slug: tag, userId: userId!, sessionId: null });
    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.resumed).toBe(true);
    expect(resumed.attempt.id).toBe(before.id);
    expect(resumed.layout).toEqual(before.layout);
  }, 60_000);
});

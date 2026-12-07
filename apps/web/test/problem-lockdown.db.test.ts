import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { freeDisplayCode } from "./support/display-code";

/**
 * A practice problem the admin has put behind REC Exam Browser, against
 * recx_test: the launch token, the exchange that lands the application on
 * the problem, a signed request the lockdown check accepts, and the CHECK
 * that keeps a sitting pointed at exactly one of a paper or a problem.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";
const URL_ = () => process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";

vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "problem-lockdown-test-pepper";
  }
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "exam-test" }),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

vi.mock("@/lib/ip", async () => {
  const { createHash } = await import("node:crypto");
  const hash = (value: string) => createHash("sha256").update(`${value}:test-pepper`).digest("hex");
  return {
    requestIp: async () => "10.12.3.4",
    requestIpHash: async () => hash("10.12.3.4"),
    hashIp: (ip: string) => hash(ip),
    hashUserAgent: (ua: string) => hash(ua),
  };
});

describe.skipIf(!ENABLED)("a practice problem behind REC Exam Browser, against recx_test", () => {
  const tag = `plock-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

  let db: import("@recx/db").Db;
  let browser: typeof import("@/lib/exam/exam-browser");
  let lockdown: typeof import("@/lib/problems/lockdown");
  let shared: typeof import("@recx/shared");

  let studentId = "";
  let otherStudentId = "";
  let problemId = "";
  const slug = `${tag}-locked`;
  const PAGE_URL = `https://code.rec.edu.in/problems/${slug}`;

  function signedFor(sitting: { sittingId: string; sittingKey: string }, key?: string): Request {
    const nonce = randomBytes(16).toString("base64url");
    const timestamp = Date.now();
    const signature = createHmac("sha256", key ?? sitting.sittingKey)
      .update(
        shared.examBrowserSigningInput({
          method: "POST",
          url: PAGE_URL,
          nonce,
          timestamp,
          sittingId: sitting.sittingId,
        }),
      )
      .digest("hex");
    return new Request(PAGE_URL, {
      method: "POST",
      headers: {
        [shared.RECX_PROTOCOL_HEADER]: String(shared.EXAM_BROWSER_PROTOCOL_VERSION),
        [shared.RECX_VERSION_HEADER]: "1.1.0",
        [shared.RECX_SITTING_HEADER]: sitting.sittingId,
        [shared.RECX_NONCE_HEADER]: nonce,
        [shared.RECX_TIMESTAMP_HEADER]: String(timestamp),
        [shared.RECX_SIGNATURE_HEADER]: signature,
      },
    });
  }

  async function clearSittings(): Promise<void> {
    const sittings = await db.examBrowserSitting.findMany({ where: { problemId }, select: { sessionId: true } });
    const sessionIds = sittings.map((row) => row.sessionId).filter((id): id is string => id !== null);
    if (sessionIds.length > 0) await db.session.deleteMany({ where: { id: { in: sessionIds } } });
    await db.examBrowserSitting.deleteMany({ where: { problemId } });
  }

  beforeAll(async () => {
    const { createPrismaClient } = await import("@recx/db");
    db = createPrismaClient({ url: URL_(), log: [] });
    browser = await import("@/lib/exam/exam-browser");
    lockdown = await import("@/lib/problems/lockdown");
    shared = await import("@recx/shared");

    for (const who of ["stu", "other"]) {
      const row = await db.user.create({
        data: {
          collegeId: `${tag}-${who}`,
          email: `${tag}-${who}@rec-code.example`,
          firstName: "Locked",
          lastName: who === "stu" ? "Solver" : "Neighbour",
          handle: `${tag}-${who}`,
          role: "STUDENT",
        },
        select: { id: true },
      });
      if (who === "stu") studentId = row.id;
      else otherStudentId = row.id;
    }

    const problem = await db.problem.create({
      data: {
        slug,
        displayCode: await freeDisplayCode(db),
        title: "Add them up, in the exam browser",
        difficulty: "EASY",
        status: "PUBLISHED",
        lockdown: "RECX",
      },
      select: { id: true },
    });
    problemId = problem.id;
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await clearSittings();
      await db.problem.deleteMany({ where: { id: problemId } });
      await db.user.deleteMany({ where: { id: { in: [studentId, otherStudentId] } } });
    } finally {
      await db.$disconnect();
    }
  }, 90_000);

  beforeEach(async () => {
    await clearSittings();
  });

  it("lands the application on the problem, not on a paper's readiness page", async () => {
    const { token } = await browser.mintLaunchToken({ userId: studentId, problemId });
    const result = await browser.exchangeLaunchToken(token);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.problemId).toBe(problemId);
    expect(result.assessmentId).toBe("");
    expect(result.landingPath).toBe(`/problems/${slug}`);

    // A practice sitting has no paper clock: the session gets the slack alone.
    const sitting = await db.examBrowserSitting.findUniqueOrThrow({
      where: { id: result.sittingId },
      select: { assessmentId: true, problemId: true, session: { select: { expiresAt: true } } },
    });
    expect(sitting.assessmentId).toBeNull();
    expect(sitting.problemId).toBe(problemId);
    const left = (sitting.session?.expiresAt.getTime() ?? 0) - Date.now();
    expect(left).toBeGreaterThan(3.5 * 3_600_000);
    expect(left).toBeLessThanOrEqual(4 * 3_600_000 + 5_000);
  });

  it("accepts a signed request from the student's own sitting, and refuses everyone else's", async () => {
    const { token } = await browser.mintLaunchToken({ userId: studentId, problemId });
    const result = await browser.exchangeLaunchToken(token);
    if (!result.ok) throw new Error(`exchange failed: ${result.reason}`);
    const sitting = { sittingId: result.sittingId, sittingKey: result.sittingKey };
    const problem = { id: problemId, slug, lockdown: "RECX" as const };

    const own = await lockdown.checkProblemLockdown({ request: signedFor(sitting), userId: studentId, problem });
    expect(own.ok).toBe(true);
    const seen = await db.examBrowserSitting.findUniqueOrThrow({
      where: { id: sitting.sittingId },
      select: { lastSeenVersion: true },
    });
    expect(seen.lastSeenVersion).toBe("1.1.0");

    // The same sitting header from another student finds no sitting of theirs.
    const neighbour = await lockdown.checkProblemLockdown({
      request: signedFor(sitting),
      userId: otherStudentId,
      problem,
    });
    expect(neighbour).toMatchObject({ ok: false, refusal: "recx_required", detail: "absent" });

    // A wrong key is a signature that does not verify.
    const forged = await lockdown.checkProblemLockdown({
      request: signedFor(sitting, "not-the-sitting-key"),
      userId: studentId,
      problem,
    });
    expect(forged.ok).toBe(false);

    // An ordinary browser sends no sitting at all.
    const plain = await lockdown.checkProblemLockdown({
      request: new Request(PAGE_URL, { method: "POST" }),
      userId: studentId,
      problem,
    });
    expect(plain).toMatchObject({ ok: false, refusal: "recx_required", detail: "absent" });
  });

  it("refuses a sitting that names neither a paper nor a problem, or both", async () => {
    const assessment = await db.assessment.findFirst({ select: { id: true } });
    const row = (target: { assessmentId: string | null; problemId: string | null }) =>
      db.examBrowserSitting.create({
        data: {
          userId: studentId,
          ...target,
          launchTokenHash: randomBytes(32).toString("hex"),
          expiresAt: new Date(Date.now() + 60_000),
        },
        select: { id: true },
      });

    await expect(row({ assessmentId: null, problemId: null })).rejects.toThrow(/ExamBrowserSitting_one_target/);
    if (assessment) {
      await expect(row({ assessmentId: assessment.id, problemId })).rejects.toThrow(
        /ExamBrowserSitting_one_target/,
      );
    }
    await expect(row({ assessmentId: null, problemId })).resolves.toMatchObject({ id: expect.any(String) });
  });
});

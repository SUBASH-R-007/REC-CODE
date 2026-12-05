import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { freeDisplayCode } from "./support/display-code";

/**
 * The trial-run changes to authoring a paper, through the real server
 * actions and the real `startOrResumeAttempt` against a real PostgreSQL:
 *
 *   - random sets: "give each candidate n of these K, never one twice";
 *   - points and multiple-choice questions editable until the paper opens;
 *   - terms editable until it closes (proctor mode fixed while open);
 *   - the proctor code, asked for on the readiness page;
 *   - a closed paper reopened.
 *
 * The pure draw is unit-tested in packages/shared/test/exam-pools.test.ts.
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
  headers: async () => new Headers({ "user-agent": "trial-fixes-test" }),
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
let actorId = "";
vi.mock("@/lib/auth/guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/guards")>();
  return { ...actual, requireActionRole: async () => ({ id: actorId, role: "SUPER_ADMIN" as const }) };
});

describe.skipIf(!ENABLED)("authoring changes from the trial run, against recx_test", () => {
  const tag = `trial-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let db: import("@recx/db").Db;
  let actions: typeof import("@/server/actions/admin-assessments");
  let start: typeof import("@/lib/exam/start");
  let assessmentId = "";
  const studentIds: string[] = [];
  const problemIds: string[] = [];
  /** Five problems, one per question 1..5 to begin with. */
  const versions: string[] = [];
  const questionIds: string[] = [];
  let mcqId = "";
  let code = "";

  const request = () => new Request("https://code.rec.edu.in/api/exam/start/" + tag, { method: "POST" });

  async function frozenProblem(suffix: string): Promise<string> {
    const problem = await db.problem.create({
      data: {
        slug: `${tag}-${suffix}`,
        displayCode: await freeDisplayCode(db),
        title: `Trial ${suffix}`,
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
        title: `Trial ${suffix}`,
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
          firstName: "Trial",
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

  const terms = async (overrides: Record<string, unknown> = {}) => {
    const row = await db.assessment.findUniqueOrThrow({ where: { id: assessmentId } });
    return {
      assessmentId,
      title: row.title,
      instructions: row.instructions,
      proctorMode: row.proctorMode,
      affectsPlacementEligibility: row.affectsPlacementEligibility,
      opensAt: row.opensAt.toISOString(),
      closesAt: row.closesAt.toISOString(),
      durationMinutes: String(row.durationSec / 60),
      maxAttempts: String(row.maxAttempts),
      maxFocusWarnings: String(row.maxFocusWarnings),
      onLimit: row.onLimit,
      strictMode: row.strictMode,
      refuseOutsidePaste: row.refuseOutsidePaste,
      sitInPopup: row.sitInPopup,
      audienceBatchYear: null,
      audienceDepartmentCode: null,
      audienceSection: null,
      ...overrides,
    };
  };

  beforeAll(async () => {
    const { createPrismaClient } = await import("@recx/db");
    db = createPrismaClient({ url: URL_(), log: [] });
    actions = await import("@/server/actions/admin-assessments");
    start = await import("@/lib/exam/start");

    const staff = await db.user.create({
      data: {
        collegeId: `${tag}-staff`.slice(0, 32),
        email: `${tag}-staff@rec-code.example`,
        firstName: "Trial",
        lastName: "Setter",
        handle: `${tag}-staff`.slice(0, 30),
        role: "SUPER_ADMIN",
      },
      select: { id: true },
    });
    actorId = staff.id;

    for (const suffix of ["a", "b", "c", "d", "e"]) versions.push(await frozenProblem(suffix));
    const assessment = await db.assessment.create({
      data: {
        slug: tag,
        title: "The trial-run paper",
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
    for (const [i, version] of versions.entries()) {
      const row = await db.assessmentProblem.create({
        data: { assessmentId, problemVersionId: version, position: i + 1, points: 10 },
        select: { id: true },
      });
      questionIds.push(row.id);
    }
    const mcq = await actions.addAssessmentMcq({
      assessmentId,
      position: "6",
      points: "1",
      stem: "Which is a stable sort?",
      options: "Quicksort\nMerge sort\nHeapsort",
      answer: "2",
    });
    expect(mcq.ok, JSON.stringify(mcq)).toBe(true);
    mcqId = (await db.assessmentMcq.findFirstOrThrow({ where: { assessmentId }, select: { id: true } })).id;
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
      await db.$executeRawUnsafe(`DELETE FROM "AssessmentMcq" WHERE "assessmentId" = $1`, assessmentId);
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

  it("refuses a set that would hand every candidate all of it", async () => {
    const result = await actions.makeRandomSet({
      assessmentId,
      questionIds: [questionIds[1]!, questionIds[2]!],
      count: "2",
      points: "10",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/would get all of them/);
  });

  it("makes a set of 2 from questions 2..5: two numbers keep it, the other problems become what they draw from", async () => {
    const result = await actions.makeRandomSet({
      assessmentId,
      questionIds: questionIds.slice(1),
      count: "2",
      points: "15",
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    expect(result.data).toEqual({ positions: [2, 3], problems: 4, count: 2 });

    const rows = await db.assessmentProblem.findMany({
      where: { assessmentId },
      orderBy: { position: "asc" },
      select: { position: true, points: true, bankGroup: true, _count: { select: { alternatives: true } } },
    });
    expect(rows.map((r) => r.position)).toEqual([1, 2, 3]);
    expect(rows[0]!.bankGroup).toBeNull();
    expect(rows[1]!.bankGroup).not.toBeNull();
    expect(rows[2]!.bankGroup).toBe(rows[1]!.bankGroup);
    expect(rows.slice(1).map((r) => r.points)).toEqual([15, 15]);
    expect(rows.slice(1).reduce((n, r) => n + r._count.alternatives, 0)).toBe(2);
  });

  it("will not put a question in two sets, and splitting gives ordinary pools back", async () => {
    const again = await actions.makeRandomSet({
      assessmentId,
      questionIds: [questionIds[0]!, questionIds[1]!],
      count: "1",
      points: "10",
    });
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error).toMatch(/already in a random set/);

    const split = await actions.splitRandomSet({ assessmentProblemId: questionIds[1]! });
    expect(split.ok && split.data.questions).toBe(2);
    const grouped = await db.assessmentProblem.count({ where: { assessmentId, bankGroup: { not: null } } });
    expect(grouped).toBe(0);

    const remade = await actions.makeRandomSet({
      assessmentId,
      questionIds: [questionIds[1]!, questionIds[2]!],
      count: "2",
      points: "15",
    });
    expect(remade.ok, JSON.stringify(remade)).toBe(true);
  });

  it("re-marks a whole set together, and edits a multiple-choice question in place, before the paper opens", async () => {
    const points = await actions.setQuestionPoints({ assessmentProblemId: questionIds[2]!, points: "20" });
    expect(points.ok && points.data.questions).toBe(2);
    const marks = await db.assessmentProblem.findMany({ where: { assessmentId, bankGroup: { not: null } }, select: { points: true } });
    expect(marks.map((m) => m.points)).toEqual([20, 20]);

    const edited = await actions.updateAssessmentMcq({
      assessmentMcqId: mcqId,
      points: "2",
      stem: "Which of these is a stable sort?",
      options: "Quicksort\nHeapsort\nMerge sort",
      answer: "3",
      explanation: "Merge sort keeps equal keys in order.",
    });
    expect(edited.ok, JSON.stringify(edited)).toBe(true);
    const mcq = await db.assessmentMcq.findUniqueOrThrow({ where: { id: mcqId } });
    expect(mcq.options).toEqual(["Quicksort", "Heapsort", "Merge sort"]);
    expect(mcq.correctIndex).toBe(2);
    expect(mcq.points).toBe(2);
  });

  it("a published paper's questions and terms are still editable", async () => {
    const published = await actions.setAssessmentStatus({ assessmentId, to: "PUBLISHED" });
    expect(published.ok, JSON.stringify(published)).toBe(true);
    const points = await actions.setQuestionPoints({ assessmentProblemId: questionIds[0]!, points: "12" });
    expect(points.ok, JSON.stringify(points)).toBe(true);
    const changed = await actions.updateAssessmentTerms(await terms({ maxAttempts: "2", proctorMode: "REMOTE_MONITORED" }));
    expect(changed.ok, JSON.stringify(changed)).toBe(true);
    if (changed.ok) expect(changed.data.changed).toEqual(expect.arrayContaining(["maxAttempts", "proctorMode"]));
    const back = await actions.updateAssessmentTerms(await terms({ proctorMode: "ADVISORY" }));
    expect(back.ok, JSON.stringify(back)).toBe(true);
  });

  it("turns a proctor code on; the code is six characters from the unambiguous alphabet", async () => {
    const on = await actions.setAssessmentProctorCode({ assessmentId, mode: "on" });
    expect(on.ok, JSON.stringify(on)).toBe(true);
    if (!on.ok) return;
    expect(on.data.proctorCode).toMatch(/^[A-HJ-KM-NP-Z2-9]{6}$/);
    code = on.data.proctorCode!;
    // "on" again keeps it; "regenerate" replaces it.
    const still = await actions.setAssessmentProctorCode({ assessmentId, mode: "on" });
    expect(still.ok && still.data.proctorCode).toBe(code);
    const audits = await db.auditLog.findMany({
      where: { entityId: assessmentId, action: "assessment.proctor_code_changed" },
      select: { metadata: true },
    });
    // The audit row says it changed, never what to.
    expect(JSON.stringify(audits)).not.toContain(code);
  });

  it("opening fixes the questions", async () => {
    const opened = await actions.setAssessmentStatus({ assessmentId, to: "OPEN" });
    expect(opened.ok, JSON.stringify(opened)).toBe(true);
    const points = await actions.setQuestionPoints({ assessmentProblemId: questionIds[0]!, points: "11" });
    expect(points.ok).toBe(false);
    const set = await actions.makeRandomSet({ assessmentId, questionIds: [questionIds[0]!, questionIds[1]!], count: "1", points: "5" });
    expect(set.ok).toBe(false);
  });

  it("an open paper: the window and attempts may change, the proctor mode may not", async () => {
    const attempts = await actions.updateAssessmentTerms(await terms({ maxAttempts: "3" }));
    expect(attempts.ok, JSON.stringify(attempts)).toBe(true);
    const mode = await actions.updateAssessmentTerms(await terms({ proctorMode: "REMOTE_MONITORED" }));
    expect(mode.ok).toBe(false);
    if (!mode.ok) expect(mode.error).toMatch(/open/);
  });

  it("asks for the proctor code before a sitting starts, and refuses a wrong one", async () => {
    const [userId] = await candidates(1);
    const none = await start.startOrResumeAttempt({ request: request(), slug: tag, userId: userId!, sessionId: null });
    expect(none.ok === false && none.refusal).toBe("needs_proctor_code");
    const wrong = code === "AAAAAA" ? "BBBBBB" : "AAAAAA";
    const bad = await start.startOrResumeAttempt({
      request: request(),
      slug: tag,
      userId: userId!,
      sessionId: null,
      proctorCode: wrong,
    });
    expect(bad.ok === false && bad.refusal).toBe("wrong_proctor_code");
    // Typed loosely -- lower case, a space -- it is still the code.
    const loose = `${code.slice(0, 3).toLowerCase()} ${code.slice(3)}`;
    const good = await start.startOrResumeAttempt({
      request: request(),
      slug: tag,
      userId: userId!,
      sessionId: null,
      proctorCode: loose,
    });
    expect(good.ok, JSON.stringify(good)).toBe(true);
  }, 60_000);

  it("each candidate gets two DIFFERENT problems of the set, never their predecessor's", async () => {
    for (const userId of await candidates(10)) {
      const result = await start.startOrResumeAttempt({ request: request(), slug: tag, userId, sessionId: null, proctorCode: code });
      expect(result.ok, JSON.stringify(result)).toBe(true);
    }
    const { parseAttemptLayout } = await import("@recx/shared");
    const rows = await db.assessmentAttempt.findMany({
      where: { assessmentId },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { layout: true },
    });
    expect(rows).toHaveLength(11);
    const setVersions = new Set(versions.slice(1));
    let previous: Set<string> | null = null;
    const seen = new Set<string>();
    for (const row of rows) {
      const questions = parseAttemptLayout(row.layout).questions;
      expect(questions.find((q) => q.sourcePosition === 1)!.problemVersionId).toBe(versions[0]);
      const drawn = questions.filter((q) => q.sourcePosition === 2 || q.sourcePosition === 3).map((q) => q.problemVersionId);
      expect(drawn).toHaveLength(2);
      expect(new Set(drawn).size).toBe(2);
      for (const version of drawn) {
        expect(setVersions.has(version)).toBe(true);
        seen.add(version);
        if (previous) expect(previous.has(version)).toBe(false);
      }
      previous = new Set(drawn);
    }
    expect(seen.size).toBe(4);
  }, 180_000);

  it("a closed paper's terms are fixed until it is reopened", async () => {
    const closed = await actions.setAssessmentStatus({ assessmentId, to: "CLOSED" });
    expect(closed.ok, JSON.stringify(closed)).toBe(true);
    const refused = await actions.updateAssessmentTerms(await terms({ maxAttempts: "4" }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error).toMatch(/closed/);
    const reopened = await actions.setAssessmentStatus({ assessmentId, to: "OPEN" });
    expect(reopened.ok, JSON.stringify(reopened)).toBe(true);
    const later = new Date(Date.now() + 7_200_000).toISOString();
    const extended = await actions.updateAssessmentTerms(await terms({ closesAt: later }));
    expect(extended.ok, JSON.stringify(extended)).toBe(true);
  });
});

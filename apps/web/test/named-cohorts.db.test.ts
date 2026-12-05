import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanupAdminRows, createUsers, grantScope, type TestUser } from "./support/admin-db";

/**
 * Named cohorts (December 2026), through the real server actions, the real
 * start check, the student's list and the staff roster, against a real
 * PostgreSQL:
 *
 *   - a student in any number of cohorts, added by roll number, email or
 *     class, inside the actor's AdminScope only;
 *   - a paper set for everyone, or any mix of cohorts and classes, and every
 *     reader agreeing who that is;
 *   - the old class-only audience unchanged;
 *   - a closed paper's audience fixed, by the action and by the database;
 *   - a cohort a paper is set for cannot be deleted.
 *
 * The pure rules are apps/web/test/audience.test.ts. Opt-in: RECX_DB_TESTS=1.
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
  headers: async () => new Headers({ "user-agent": "named-cohorts-test" }),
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
let actor: { id: string; role: "SUPER_ADMIN" | "ADMIN" } = { id: "", role: "SUPER_ADMIN" };
vi.mock("@/lib/auth/guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/guards")>();
  return { ...actual, requireActionRole: async () => ({ ...actor }) };
});

describe.skipIf(!ENABLED)("named cohorts and who sits a paper, against recx_test", () => {
  const tag = `nc${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const D1 = `D1${tag}`.slice(0, 16).toUpperCase();
  const D2 = `D2${tag}`.slice(0, 16).toUpperCase();
  const BATCH = 2091;
  let db: import("@recx/db").Db;
  let cohortActions: typeof import("@/server/actions/admin-cohorts");
  let paperActions: typeof import("@/server/actions/admin-assessments");
  let start: typeof import("@/lib/exam/start");
  let users: Record<"staff" | "admin" | "a1" | "a2" | "b1" | "b2", TestUser>;
  const assessmentIds: string[] = [];
  const cohortIds: string[] = [];
  let first = ""; // a1, b1 (two departments)
  let second = ""; // a1 again: a student in two cohorts
  let paper = "";

  const request = () => new Request("https://code.rec.edu.in/api/exam/start/x", { method: "POST" });
  const asSuper = () => (actor = { id: users.staff.id, role: "SUPER_ADMIN" });
  const asAdmin = () => (actor = { id: users.admin.id, role: "ADMIN" });

  async function sees(student: TestUser, assessmentId: string): Promise<boolean> {
    const { listMyAssessments } = await import("@/server/queries/assessments");
    const row = await db.user.findUniqueOrThrow({
      where: { id: student.id },
      select: { id: true, batchYear: true, departmentCode: true, section: true },
    });
    const slug = (await db.assessment.findUniqueOrThrow({ where: { id: assessmentId }, select: { slug: true } })).slug;
    return (await listMyAssessments(row)).some((a) => a.slug === slug);
  }

  async function refusal(student: TestUser, assessmentId: string): Promise<string | null> {
    const slug = (await db.assessment.findUniqueOrThrow({ where: { id: assessmentId }, select: { slug: true } })).slug;
    const result = await start.startOrResumeAttempt({ request: request(), slug, userId: student.id, sessionId: null });
    return result.ok ? null : result.refusal;
  }

  async function newPaper(suffix: string, extra: Record<string, unknown> = {}): Promise<string> {
    asSuper();
    const result = await paperActions.createAssessment({
      slug: `${tag}-${suffix}`,
      title: `Cohort paper ${suffix}`,
      instructions: "Answer it.",
      proctorMode: "ADVISORY",
      affectsPlacementEligibility: false,
      opensAt: new Date(Date.now() + 86_400_000).toISOString(),
      closesAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
      durationMinutes: "60",
      maxAttempts: "1",
      maxFocusWarnings: "3",
      onLimit: "AUTOSUBMIT",
      strictMode: false,
      ...extra,
    });
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) throw new Error(result.error);
    assessmentIds.push(result.data.id);
    // Published, so it is on the students' lists; not open, so nobody starts.
    await db.assessment.update({ where: { id: result.data.id }, data: { status: "PUBLISHED" } });
    return result.data.id;
  }

  beforeAll(async () => {
    const { createPrismaClient } = await import("@recx/db");
    db = createPrismaClient({ url: URL_(), log: [] });
    cohortActions = await import("@/server/actions/admin-cohorts");
    paperActions = await import("@/server/actions/admin-assessments");
    start = await import("@/lib/exam/start");
    users = await createUsers(db, tag, {
      staff: { role: "SUPER_ADMIN" },
      admin: { role: "ADMIN" },
      a1: { batchYear: BATCH, departmentCode: D1, section: "A" },
      a2: { batchYear: BATCH, departmentCode: D1, section: "A" },
      b1: { batchYear: BATCH, departmentCode: D2, section: "A" },
      b2: { batchYear: BATCH, departmentCode: D2, section: "B" },
    });
    await grantScope(db, users.admin.id, users.staff.id, { departmentCode: D1, batchYear: null });
    asSuper();
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    try {
      // A closed paper keeps its audience (trigger): set every paper back
      // to DRAFT with the published-paper guard lifted, then delete.
      await db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" DISABLE TRIGGER "Assessment_published_immutable"`);
      try {
        await db.$executeRawUnsafe(`UPDATE "Assessment" SET status = 'DRAFT' WHERE id = ANY($1::text[])`, assessmentIds);
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" ENABLE TRIGGER "Assessment_published_immutable"`);
      }
      await db.assessment.deleteMany({ where: { id: { in: assessmentIds } } });
      await db.namedCohort.deleteMany({ where: { id: { in: cohortIds } } });
      const ids = Object.values(users).map((u) => u.id);
      await db.auditLog.deleteMany({ where: { actorId: { in: ids } } });
      await cleanupAdminRows(db, ids);
    } finally {
      await db.$disconnect();
    }
  }, 120_000);

  // ── Cohorts and their members ──────────────────────────────────────────

  it("makes a cohort with its name tidied, and refuses a second that differs only in case", async () => {
    const made = await cohortActions.createNamedCohort({ name: `  Trial   ${tag} `, description: "" });
    expect(made.ok, JSON.stringify(made)).toBe(true);
    if (!made.ok) return;
    first = made.data.id;
    cohortIds.push(first);
    const row = await db.namedCohort.findUniqueOrThrow({ where: { id: first } });
    expect(row).toMatchObject({ name: `Trial ${tag}`, nameKey: `trial ${tag}`, description: null });

    const clash = await cohortActions.createNamedCohort({ name: `TRIAL ${tag.toUpperCase()}` });
    expect(clash).toMatchObject({ ok: false });
    if (!clash.ok) expect(clash.error).toMatch(/already has that name/);
  });

  it("adds students by roll number and email, case-insensitively, and reports the rest", async () => {
    const result = await cohortActions.addCohortMembers({
      cohortId: first,
      identifiers: `${users.a1.collegeId.toLowerCase()}\n${users.b1.email.toUpperCase()}, nobody-${tag}`,
    });
    expect(result).toMatchObject({ ok: true, data: { added: 2, already: 0, notFound: [`nobody-${tag}`] } });
    const again = await cohortActions.addCohortMembers({ cohortId: first, identifiers: users.a1.collegeId });
    expect(again).toMatchObject({ ok: true, data: { added: 0, already: 1, notFound: [] } });
  });

  it("puts one student in a second cohort: a student is not limited to one", async () => {
    const made = await cohortActions.createNamedCohort({ name: `Second ${tag}` });
    if (!made.ok) throw new Error(made.error);
    second = made.data.id;
    cohortIds.push(second);
    const added = await cohortActions.addStudentToCohort({ cohortId: second, userId: users.a1.id });
    expect(added).toMatchObject({ ok: true, data: { added: true } });
    const memberships = await db.namedCohortMember.findMany({ where: { userId: users.a1.id }, select: { cohortId: true } });
    expect(memberships.map((m) => m.cohortId).sort()).toEqual([first, second].sort());
  });

  it("lets a department admin add only students in their scope, and not delete a cohort holding others", async () => {
    asAdmin();
    try {
      const added = await cohortActions.addCohortMembers({
        cohortId: first,
        identifiers: `${users.a2.collegeId}\n${users.b2.collegeId}`,
      });
      // b2 is in the other department: "not found", exactly like an unknown roll number.
      expect(added).toMatchObject({ ok: true, data: { added: 1, notFound: [users.b2.collegeId] } });
      const outOfScope = await cohortActions.addStudentToCohort({ cohortId: first, userId: users.b2.id });
      expect(outOfScope).toMatchObject({ ok: false });

      const removed = await cohortActions.deleteNamedCohort({ cohortId: first, confirmName: `Trial ${tag}` });
      expect(removed).toMatchObject({ ok: false });
      if (!removed.ok) expect(removed.error).toMatch(/outside your scope/);
    } finally {
      asSuper();
    }
    // a2 joins for real; take them out again so the counts below are a1 + b1.
    const gone = await cohortActions.removeCohortMember({ cohortId: first, userId: users.a2.id });
    expect(gone).toMatchObject({ ok: true, data: { removed: true } });
  });

  it("adds a whole class's current students in scope", async () => {
    const made = await cohortActions.createNamedCohort({ name: `Class ${tag}` });
    if (!made.ok) throw new Error(made.error);
    cohortIds.push(made.data.id);
    const result = await cohortActions.addClassToCohort({ cohortId: made.data.id, batchYear: String(BATCH), departmentCode: D2 });
    expect(result).toMatchObject({ ok: true, data: { added: 2, already: 0 } });
    const nobody = await cohortActions.addClassToCohort({ cohortId: made.data.id, batchYear: "2092", departmentCode: D2 });
    expect(nobody).toMatchObject({ ok: false });
  });

  // ── Who sits a paper ───────────────────────────────────────────────────

  it("sets a new paper for a cohort alone: its members from any class see and may start it, nobody else", async () => {
    paper = await newPaper("cohort", { audienceCohortIds: [first] });
    const row = await db.assessment.findUniqueOrThrow({
      where: { id: paper },
      select: { audienceBatchYear: true, audienceDepartmentCode: true, audienceSection: true, audienceTargets: true },
    });
    expect(row).toMatchObject({ audienceBatchYear: null, audienceDepartmentCode: null, audienceSection: null });
    expect(row.audienceTargets.map((t) => t.cohortId)).toEqual([first]);

    expect(await sees(users.a1, paper)).toBe(true);
    expect(await sees(users.b1, paper)).toBe(true);
    expect(await sees(users.a2, paper)).toBe(false);
    expect(await sees(users.b2, paper)).toBe(false);

    // Not open yet, so members are refused for THAT reason, never the audience.
    expect(await refusal(users.a1, paper)).not.toBe("not_your_audience");
    expect(await refusal(users.b1, paper)).not.toBe("not_your_audience");
    expect(await refusal(users.a2, paper)).toBe("not_your_audience");
  });

  it("counts the cohort as who was expected, for staff, within their scope", async () => {
    const { getAssessmentAttendance } = await import("@/server/queries/admin-assessment-results");
    const all = await getAssessmentAttendance({ kind: "ALL", actorId: users.staff.id } as never, paper);
    expect(all).toMatchObject({ expected: 2, sat: 0, audienceLabels: [`Cohort: Trial ${tag}`] });
    expect(all?.absent.map((r) => r.userId).sort()).toEqual([users.a1.id, users.b1.id].sort());
    const d1Only = await getAssessmentAttendance(
      { kind: "GRANTS", actorId: users.admin.id, grants: [{ departmentCode: D1, batchYear: null }] } as never,
      paper,
    );
    expect(d1Only?.expected).toBe(1);
  });

  it("sets it for a mix -- a cohort and a class -- and anybody in either may sit it", async () => {
    const result = await paperActions.setAssessmentAudience({
      assessmentId: paper,
      everyone: false,
      cohortIds: [second],
      classes: [{ batchYear: String(BATCH), departmentCode: D2, section: "B" }],
    });
    expect(result).toMatchObject({ ok: true, data: { targets: 2 } });
    expect(await sees(users.a1, paper)).toBe(true); // in the second cohort
    expect(await sees(users.b2, paper)).toBe(true); // in the class
    expect(await sees(users.b1, paper)).toBe(false); // first cohort only, now not a target
    expect(await refusal(users.b1, paper)).toBe("not_your_audience");
  });

  it("refuses an audience of nobody, and a class without a batch or department", async () => {
    const empty = await paperActions.setAssessmentAudience({ assessmentId: paper, everyone: false });
    expect(empty).toMatchObject({ ok: false });
    const bare = await paperActions.setAssessmentAudience({
      assessmentId: paper,
      everyone: false,
      classes: [{ batchYear: null, departmentCode: null, section: "A" }],
    });
    expect(bare).toMatchObject({ ok: false });
  });

  it("leaves the audience alone when the terms are edited", async () => {
    const row = await db.assessment.findUniqueOrThrow({ where: { id: paper } });
    const edited = await paperActions.updateAssessmentTerms({
      assessmentId: paper,
      title: "Renamed",
      instructions: row.instructions,
      proctorMode: row.proctorMode,
      affectsPlacementEligibility: false,
      opensAt: row.opensAt.toISOString(),
      closesAt: row.closesAt.toISOString(),
      durationMinutes: "60",
      maxAttempts: "1",
      maxFocusWarnings: "3",
      onLimit: "AUTOSUBMIT",
      strictMode: false,
    });
    expect(edited).toMatchObject({ ok: true });
    expect(await db.assessmentAudience.count({ where: { assessmentId: paper } })).toBe(2);
  });

  it("copies the audience with the paper", async () => {
    const copy = await paperActions.duplicateAssessment({
      assessmentId: paper,
      slug: `${tag}-copy`,
      title: "The copy",
      opensAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
      closesAt: new Date(Date.now() + 4 * 86_400_000).toISOString(),
    });
    expect(copy.ok, JSON.stringify(copy)).toBe(true);
    if (!copy.ok) return;
    assessmentIds.push(copy.data.id);
    const targets = await db.assessmentAudience.findMany({
      where: { assessmentId: copy.data.id },
      select: { cohortId: true, batchYear: true, departmentCode: true, section: true },
    });
    expect(targets).toHaveLength(2);
    expect(targets).toContainEqual({ cohortId: second, batchYear: null, departmentCode: null, section: null });
    expect(targets).toContainEqual({ cohortId: null, batchYear: BATCH, departmentCode: D2, section: "B" });
  });

  it("refuses to delete a cohort a paper is set for, and a wrongly typed name", async () => {
    const inUse = await cohortActions.deleteNamedCohort({ cohortId: second, confirmName: `Second ${tag}` });
    expect(inUse).toMatchObject({ ok: false });
    if (!inUse.ok) expect(inUse.error).toMatch(/Assessments are set for this cohort/);
    const typo = await cohortActions.deleteNamedCohort({ cohortId: first, confirmName: "not it" });
    expect(typo).toMatchObject({ ok: false });
    if (!typo.ok) expect(typo.error).toMatch(/Type the cohort's name/);
  });

  it("sets it back to everyone", async () => {
    const result = await paperActions.setAssessmentAudience({ assessmentId: paper, everyone: true, cohortIds: [second] });
    expect(result).toMatchObject({ ok: true, data: { targets: 0 } });
    for (const u of [users.a1, users.a2, users.b1, users.b2]) expect(await sees(u, paper)).toBe(true);
  });

  it("keeps the old class-only audience exactly as it was", async () => {
    const legacy = await newPaper("legacy", { audienceBatchYear: String(BATCH), audienceDepartmentCode: D1 });
    const row = await db.assessment.findUniqueOrThrow({
      where: { id: legacy },
      select: { audienceBatchYear: true, audienceDepartmentCode: true, _count: { select: { audienceTargets: true } } },
    });
    expect(row).toMatchObject({ audienceBatchYear: BATCH, audienceDepartmentCode: D1, _count: { audienceTargets: 0 } });
    expect(await sees(users.a1, legacy)).toBe(true);
    expect(await sees(users.a2, legacy)).toBe(true);
    expect(await sees(users.b1, legacy)).toBe(false);
    expect(await refusal(users.b1, legacy)).toBe("not_your_audience");
  });

  it("deletes an unused cohort with its memberships, when its name is typed", async () => {
    const made = await cohortActions.createNamedCohort({ name: `Spare ${tag}` });
    if (!made.ok) throw new Error(made.error);
    cohortIds.push(made.data.id);
    await cohortActions.addStudentToCohort({ cohortId: made.data.id, userId: users.b2.id });
    const removed = await cohortActions.deleteNamedCohort({ cohortId: made.data.id, confirmName: ` spare   ${tag} ` });
    // The name is matched as stored (tidied), not case-folded.
    expect(removed).toMatchObject({ ok: false });
    const ok = await cohortActions.deleteNamedCohort({ cohortId: made.data.id, confirmName: `Spare ${tag}` });
    expect(ok).toMatchObject({ ok: true });
    expect(await db.namedCohort.count({ where: { id: made.data.id } })).toBe(0);
    expect(await db.namedCohortMember.count({ where: { cohortId: made.data.id } })).toBe(0);
  });

  // ── A closed paper's audience is who it was set for ───────────────────

  it("refuses to change who sits a closed paper, in the action and in the database", async () => {
    const closed = await newPaper("closed", { audienceCohortIds: [first] });
    await db.assessment.update({ where: { id: closed }, data: { status: "OPEN" } });
    await db.assessment.update({ where: { id: closed }, data: { status: "CLOSED" } });

    const viaAction = await paperActions.setAssessmentAudience({ assessmentId: closed, everyone: true });
    expect(viaAction).toMatchObject({ ok: false });
    if (!viaAction.ok) expect(viaAction.error).toMatch(/closed/);

    await expect(db.assessmentAudience.create({ data: { assessmentId: closed, cohortId: second } })).rejects.toThrow(
      /its audience is the one it was sat under/,
    );
    await expect(db.assessmentAudience.deleteMany({ where: { assessmentId: closed } })).rejects.toThrow(
      /its audience is the one it was sat under/,
    );
    const target = await db.assessmentAudience.findFirstOrThrow({ where: { assessmentId: closed } });
    await expect(
      db.assessmentAudience.update({ where: { id: target.id }, data: { cohortId: second } }),
    ).rejects.toThrow(/never edited/);
  });

  it("refuses a target that is both a cohort and a class, or neither, and the same target twice", async () => {
    await expect(
      db.assessmentAudience.create({ data: { assessmentId: paper, cohortId: first, batchYear: BATCH } }),
    ).rejects.toThrow(/AssessmentAudience_target_check/);
    await expect(db.assessmentAudience.create({ data: { assessmentId: paper } })).rejects.toThrow(
      /AssessmentAudience_target_check/,
    );
    await db.assessmentAudience.create({ data: { assessmentId: paper, batchYear: BATCH, departmentCode: D1 } });
    await expect(
      db.assessmentAudience.create({ data: { assessmentId: paper, batchYear: BATCH, departmentCode: D1 } }),
    ).rejects.toThrow(/Unique constraint/);
    await db.assessmentAudience.create({ data: { assessmentId: paper, cohortId: first } });
    await expect(db.assessmentAudience.create({ data: { assessmentId: paper, cohortId: first } })).rejects.toThrow(
      /Unique constraint/,
    );
  });
});

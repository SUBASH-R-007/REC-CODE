import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NO_ENROLLED_FILTERS } from "@/lib/admin/enrolled-filters";

/**
 * Who enrols students on a sheet (December 2026), against recx_test: a
 * sheet created STAFF-enrolled, staff enrolling by roll number, class and
 * named cohort inside their AdminScope only, the student unable to enrol or
 * leave, staff removing a student, switching back to SELF, and the CHECK
 * that keeps a track self-enrolled. A sheet created without the choice is
 * SELF, as every sheet was before.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  return { user: null as unknown, redirect: "", audits: [] as Array<Record<string, unknown>> };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => state.user, destroyAllSessions: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirect = url;
    throw new Error("NEXT_REDIRECT");
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => null }));
vi.mock("@/lib/audit", () => ({
  audit: async (entry: Record<string, unknown>) => {
    state.audits.push(entry);
  },
}));

type M = {
  db: (typeof import("@/lib/db"))["db"];
  admin: typeof import("@/server/actions/admin-plans");
  student: typeof import("@/server/actions/plans");
  data: typeof import("@/components/plans/data");
  queries: typeof import("@/server/queries/admin-plans");
  scope: typeof import("@/lib/auth/scope");
  support: typeof import("./support/admin-db");
};

type Who = "super" | "admin" | "stuA" | "stuB" | "outsider";

describe.skipIf(!ENABLED)("sheet enrolment by staff, against recx_test", () => {
  const tag = `se${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let m: M;
  let u: Record<Who, import("./support/admin-db").TestUser>;
  let problemId = "";
  let cohortId = "";
  let planId = "";

  const as = async (who: Who) => {
    state.user = await m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  };
  const enrolment = (userId: string) =>
    m.db.studyPlanEnrollment.findUnique({ where: { userId_planId: { userId, planId } } });

  beforeAll(async () => {
    m = {
      db: (await import("@/lib/db")).db,
      admin: await import("@/server/actions/admin-plans"),
      student: await import("@/server/actions/plans"),
      data: await import("@/components/plans/data"),
      queries: await import("@/server/queries/admin-plans"),
      scope: await import("@/lib/auth/scope"),
      support: await import("./support/admin-db"),
    };
    u = await m.support.createUsers(m.db, tag, {
      super: { role: "SUPER_ADMIN" },
      admin: { role: "ADMIN" },
      stuA: { batchYear: 2027, departmentCode: "CSE", section: "A" },
      stuB: { batchYear: 2027, departmentCode: "CSE", section: "A" },
      outsider: { batchYear: 2027, departmentCode: "ECE", section: "A" },
    });
    // The ADMIN reaches CSE 2027 only; the outsider (ECE) is out of scope.
    await m.support.grantScope(m.db, u.admin.id, u.super.id, { departmentCode: "CSE", batchYear: 2027 });

    const { freeDisplayCode } = await import("./support/display-code");
    const problem = await m.db.problem.create({
      data: { slug: `${tag}-p1`, displayCode: await freeDisplayCode(m.db), title: `${tag} problem`, difficulty: "EASY", status: "PUBLISHED" },
      select: { id: true, displayCode: true },
    });
    problemId = problem.id;
    const version = await m.db.problemVersion.create({
      data: { problemId, revision: 1, title: `${tag} problem`, difficulty: "EASY", statementMd: "Test.", ioMode: "STDIN", timeLimitMs: 1000 },
      select: { id: true },
    });
    await m.db.problem.update({ where: { id: problemId }, data: { liveVersionId: version.id } });
    // stuA has already solved it, so an enrolment starts at 1 of 1.
    const now = new Date();
    await m.db.userProblemStatus.create({
      data: { userId: u.stuA.id, problemId, status: "SOLVED", attempts: 1, firstAttemptAt: now, lastAttemptAt: now, firstAcceptedAt: now },
    });

    const cohort = await m.db.namedCohort.create({
      data: { name: `${tag} cohort`, nameKey: `${tag} cohort`, createdById: u.super.id },
      select: { id: true },
    });
    cohortId = cohort.id;
    await m.db.namedCohortMember.createMany({
      data: [u.stuA.id, u.outsider.id].map((userId) => ({ cohortId, userId, addedById: u.super.id })),
    });
  }, 90_000);

  afterAll(async () => {
    if (!m) return;
    try {
      const plans = await m.db.studyPlan.findMany({ where: { slug: { startsWith: tag } }, select: { id: true } });
      const ids = plans.map((p) => p.id);
      await m.db.studyPlanEnrollment.deleteMany({ where: { planId: { in: ids } } });
      await m.db.studyPlan.deleteMany({ where: { id: { in: ids } } });
      await m.db.namedCohort.deleteMany({ where: { id: cohortId } });
      await m.db.userProblemStatus.deleteMany({ where: { problemId } });
      await m.db.problem.updateMany({ where: { id: problemId }, data: { liveVersionId: null } });
      await m.db.problemVersion.deleteMany({ where: { problemId } });
      await m.db.problem.deleteMany({ where: { id: problemId } });
      await m.support.cleanupAdminRows(m.db, Object.values(u ?? {}).map((x) => x.id));
    } finally {
      await m.db.$disconnect();
    }
  }, 90_000);

  it("a sheet created without the choice is self-enrolled, as before", async () => {
    await as("admin");
    await expect(
      m.admin.createStudyPlan({ kind: "SHEET", slug: `${tag}-self`, title: "Self sheet", description: "Students join it themselves.", sortOrder: 1 }),
    ).rejects.toThrow("NEXT_REDIRECT");
    const id = state.redirect.split("/").pop()!;
    expect((await m.db.studyPlan.findUniqueOrThrow({ where: { id } })).enrollmentMode).toBe("SELF");
  });

  it("creates a staff-enrolled sheet, and refuses a staff-enrolled track", async () => {
    await as("admin");
    await expect(
      m.admin.createStudyPlan({
        kind: "SHEET",
        slug: `${tag}-staff`,
        title: "Assigned sheet",
        description: "Staff put students on this sheet.",
        sortOrder: 2,
        enrollmentMode: "STAFF",
      }),
    ).rejects.toThrow("NEXT_REDIRECT");
    planId = state.redirect.split("/").pop()!;
    expect((await m.db.studyPlan.findUniqueOrThrow({ where: { id: planId } })).enrollmentMode).toBe("STAFF");
    expect(state.audits.at(-1)).toMatchObject({ action: "plan.created", metadata: { enrollmentMode: "STAFF" } });

    const track = await m.admin.createStudyPlan({
      kind: "TRACK",
      slug: `${tag}-track`,
      title: "A track",
      description: "Tracks are always self-paced.",
      sortOrder: 3,
      enrollmentMode: "STAFF",
    });
    expect(track).toEqual({ ok: false, error: "Only a sheet can be enrolled by staff." });

    // The database holds the line too.
    const trackRow = await m.db.studyPlan.create({
      data: { slug: `${tag}-track2`, kind: "TRACK", title: "Track", description: "A seeded-style track." },
      select: { id: true },
    });
    await expect(
      m.db.studyPlan.update({ where: { id: trackRow.id }, data: { enrollmentMode: "STAFF" } }),
    ).rejects.toThrow(/StudyPlan_staff_enrollment_sheet_only/);

    // Content for the sheet, then publish it so students can open it.
    const section = await m.admin.addPlanSection({ planId, title: "Only" });
    const sectionId = section.ok ? section.data.id : "";
    const code = (await m.db.problem.findUniqueOrThrow({ where: { id: problemId } })).displayCode;
    expect((await m.admin.addPlanItems({ planId, sectionId, problemCodes: [code] })).ok).toBe(true);
    expect((await m.admin.setStudyPlanPublished({ planId, published: true })).ok).toBe(true);
  });

  it("enrols by roll number inside the admin's scope only, with progress already counted", async () => {
    await as("admin");
    const result = await m.admin.enrollStudentsInPlan({
      planId,
      by: { kind: "list", identifiers: `${u.stuA.collegeId.toLowerCase()}\n${u.outsider.collegeId}, NOPE-123` },
    });
    expect(result).toEqual({
      ok: true,
      data: { enrolled: 1, already: 0, notFound: [u.outsider.collegeId, "NOPE-123"] },
    });
    const a = await enrolment(u.stuA.id);
    expect(a).toMatchObject({ itemsTotal: 1, itemsDone: 1 });
    expect(a?.completedAt).not.toBeNull();
    expect(await enrolment(u.outsider.id)).toBeNull();
  });

  it("enrols a class and a named cohort, again only inside the scope", async () => {
    await as("admin");
    const cls = await m.admin.enrollStudentsInPlan({
      planId,
      by: { kind: "class", batchYear: "2027", departmentCode: "CSE", section: "A" },
    });
    expect(cls).toEqual({ ok: true, data: { enrolled: 1, already: 1, notFound: [] } });
    expect(await enrolment(u.stuB.id)).toMatchObject({ itemsTotal: 1, itemsDone: 0, completedAt: null });

    // The cohort holds stuA (already on) and the outsider (out of scope).
    const cohort = await m.admin.enrollStudentsInPlan({ planId, by: { kind: "cohort", cohortId } });
    expect(cohort).toEqual({ ok: true, data: { enrolled: 0, already: 1, notFound: [] } });
    expect(await enrolment(u.outsider.id)).toBeNull();

    // The same cohort enrolled by a SUPER_ADMIN reaches the outsider too.
    await as("super");
    expect(await m.admin.enrollStudentsInPlan({ planId, by: { kind: "cohort", cohortId } })).toEqual({
      ok: true,
      data: { enrolled: 1, already: 1, notFound: [] },
    });
    expect(await enrolment(u.outsider.id)).not.toBeNull();

    // The admin's list shows only their scope.
    await as("admin");
    const admin = await m.db.user.findUniqueOrThrow({ where: { id: u.admin.id } });
    const { scope } = await (async () => {
      state.user = admin;
      return m.scope.requireAdminScopeAction();
    })();
    const listed = await m.queries.listPlanEnrollees(scope, planId, NO_ENROLLED_FILTERS);
    expect(listed.enrolled).toBe(2);
    expect(listed.rows.map((e) => e.userId).sort()).toEqual([u.stuA.id, u.stuB.id].sort());
  });

  it("a student can neither enrol in nor leave a staff-enrolled sheet", async () => {
    await as("stuB");
    expect(await m.student.leavePlan({ planId })).toEqual({
      ok: false,
      error: "Your staff enrolled you in this sheet, so only they can take you off it.",
    });
    expect(await enrolment(u.stuB.id)).not.toBeNull();

    // A student staff have not enrolled cannot add themselves either, and
    // is told only what an unpublished sheet would tell them.
    await m.db.studyPlanEnrollment.delete({ where: { userId_planId: { userId: u.stuB.id, planId } } });
    expect(await m.student.enrollInPlan({ planId })).toEqual({
      ok: false,
      error: "That study plan is not available.",
    });
    expect(await enrolment(u.stuB.id)).toBeNull();
  });

  it("only an enrolled student sees a staff-enrolled sheet: no list card, no page, no title", async () => {
    const slug = `${tag}-staff`;
    const listed = async (userId: string) =>
      (await m.data.listPublishedPlans("SHEET", userId)).some((p) => p.id === planId);

    // stuA is enrolled: the sheet, its problems and its title.
    expect(await listed(u.stuA.id)).toBe(true);
    const detail = await m.data.getPlanDetail(slug, u.stuA.id);
    expect(detail?.sections.flatMap((s) => s.items)).toHaveLength(1);
    expect(detail?.enrollmentMode).toBe("STAFF");
    expect((await m.data.getPublishedPlanMeta(slug, u.stuA.id))?.id).toBe(planId);

    // stuB is not (removed above): nothing at all.
    expect(await listed(u.stuB.id)).toBe(false);
    expect(await m.data.getPlanDetail(slug, u.stuB.id)).toBeNull();
    expect(await m.data.getPublishedPlanMeta(slug, u.stuB.id)).toBeNull();
    expect(await m.data.getPublishedPlanMeta(slug, null)).toBeNull();
  });

  it("staff remove a student in their scope, and only in their scope", async () => {
    await as("admin");
    expect(await m.admin.unenrollStudentFromPlan({ planId, userId: u.stuA.id })).toEqual({ ok: true, data: { removed: true } });
    expect(await enrolment(u.stuA.id)).toBeNull();
    // Their solved problem stays solved.
    expect(await m.db.userProblemStatus.findUnique({ where: { userId_problemId: { userId: u.stuA.id, problemId } } })).not.toBeNull();
    expect(state.audits.at(-1)).toMatchObject({ action: "plan.student.unenrolled", targetUserId: u.stuA.id });

    expect(await m.admin.unenrollStudentFromPlan({ planId, userId: u.outsider.id })).toEqual({
      ok: false,
      error: "That student was not found.",
    });
    expect(await enrolment(u.outsider.id)).not.toBeNull();
  });

  it("switching back to self-enrolment keeps everyone, and students may then join and leave", async () => {
    await as("admin");
    expect(await m.admin.setStudyPlanEnrollmentMode({ planId, enrollmentMode: "SELF" })).toEqual({
      ok: true,
      data: { enrollmentMode: "SELF" },
    });
    expect(state.audits.at(-1)).toMatchObject({ action: "plan.enrollment_mode.changed", metadata: { from: "STAFF", to: "SELF" } });
    expect(await enrolment(u.outsider.id)).not.toBeNull();

    // Staff enrolment is for STAFF sheets only.
    const refused = await m.admin.enrollStudentsInPlan({ planId, by: { kind: "list", identifiers: u.stuA.collegeId } });
    expect(refused.ok).toBe(false);

    await as("stuB");
    // Back to SELF, the sheet is visible to every student again.
    expect(await m.data.getPlanDetail(`${tag}-staff`, u.stuB.id)).not.toBeNull();
    expect((await m.student.enrollInPlan({ planId })).ok).toBe(true);
    expect((await m.student.leavePlan({ planId })).ok).toBe(true);
    expect(await enrolment(u.stuB.id)).toBeNull();

    await as("admin");
    expect(await m.admin.setStudyPlanEnrollmentMode({ planId, enrollmentMode: "SELF" })).toEqual({
      ok: false,
      error: "Students already enroll themselves.",
    });
  });
});

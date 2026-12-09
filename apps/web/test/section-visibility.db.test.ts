import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Hiding a sheet's section from students (December 2026), against
 * recx_test: a hidden section is not on the student's page or in the list's
 * counts, its problems leave every progress counter (which can complete a
 * student), showing it brings them back, a published sheet keeps at least
 * one problem students can see, and a track's sections cannot be hidden.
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
  support: typeof import("./support/admin-db");
};

describe.skipIf(!ENABLED)("hiding a sheet's section, against recx_test", () => {
  const tag = `sv${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let m: M;
  let u: Record<"admin" | "stu", import("./support/admin-db").TestUser>;
  const problemIds: string[] = [];
  const codes: string[] = [];
  let planId = "";
  let week1 = "";
  let week2 = "";
  const slug = () => `${tag}-sheet`;

  const plan = () => m.db.studyPlan.findUniqueOrThrow({ where: { id: planId } });
  const enrolment = () => m.db.studyPlanEnrollment.findUniqueOrThrow({ where: { userId_planId: { userId: u.stu.id, planId } } });
  const as = async (who: "admin" | "stu") => {
    state.user = await m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  };

  beforeAll(async () => {
    m = {
      db: (await import("@/lib/db")).db,
      admin: await import("@/server/actions/admin-plans"),
      student: await import("@/server/actions/plans"),
      data: await import("@/components/plans/data"),
      support: await import("./support/admin-db"),
    };
    u = await m.support.createUsers(m.db, tag, { admin: { role: "ADMIN" }, stu: { batchYear: 2027, departmentCode: "CSE", section: "A" } });
    const { freeDisplayCode } = await import("./support/display-code");
    for (let i = 1; i <= 3; i += 1) {
      const p = await m.db.problem.create({
        data: { slug: `${tag}-p${i}`, displayCode: await freeDisplayCode(m.db), title: `${tag} problem ${i}`, difficulty: "EASY", status: "PUBLISHED" },
        select: { id: true, displayCode: true },
      });
      const v = await m.db.problemVersion.create({
        data: { problemId: p.id, revision: 1, title: `${tag} problem ${i}`, difficulty: "EASY", statementMd: "Test.", ioMode: "STDIN", timeLimitMs: 1000 },
        select: { id: true },
      });
      await m.db.problem.update({ where: { id: p.id }, data: { liveVersionId: v.id } });
      problemIds.push(p.id);
      codes.push(p.displayCode);
    }
    // The student has solved problem 1 (week 1) only.
    const now = new Date();
    await m.db.userProblemStatus.create({
      data: { userId: u.stu.id, problemId: problemIds[0]!, status: "SOLVED", attempts: 1, firstAttemptAt: now, lastAttemptAt: now, firstAcceptedAt: now },
    });
  }, 90_000);

  afterAll(async () => {
    if (!m) return;
    try {
      const plans = await m.db.studyPlan.findMany({ where: { slug: { startsWith: tag } }, select: { id: true } });
      const ids = plans.map((p) => p.id);
      await m.db.studyPlanEnrollment.deleteMany({ where: { planId: { in: ids } } });
      await m.db.studyPlan.deleteMany({ where: { id: { in: ids } } });
      await m.db.userProblemStatus.deleteMany({ where: { problemId: { in: problemIds } } });
      await m.db.problem.updateMany({ where: { id: { in: problemIds } }, data: { liveVersionId: null } });
      await m.db.problemVersion.deleteMany({ where: { problemId: { in: problemIds } } });
      await m.db.problem.deleteMany({ where: { id: { in: problemIds } } });
      await m.support.cleanupAdminRows(m.db, Object.values(u ?? {}).map((x) => x.id));
    } finally {
      await m.db.$disconnect();
    }
  }, 90_000);

  it("a published sheet with two sections, the student enrolled at 1 of 3", async () => {
    await as("admin");
    await expect(
      m.admin.createStudyPlan({ kind: "SHEET", slug: slug(), title: "Weekly sheet", description: "Released a week at a time.", sortOrder: 1 }),
    ).rejects.toThrow("NEXT_REDIRECT");
    planId = state.redirect.split("/").pop()!;
    const a = await m.admin.addPlanSection({ planId, title: "Week 1" });
    const b = await m.admin.addPlanSection({ planId, title: "Week 2" });
    week1 = a.ok ? a.data.id : "";
    week2 = b.ok ? b.data.id : "";
    expect((await m.admin.addPlanItems({ planId, sectionId: week1, problemCodes: [codes[0]!] })).ok).toBe(true);
    expect((await m.admin.addPlanItems({ planId, sectionId: week2, problemCodes: [codes[1]!, codes[2]!] })).ok).toBe(true);
    expect((await m.admin.setStudyPlanPublished({ planId, published: true })).ok).toBe(true);

    await as("stu");
    expect(await m.student.enrollInPlan({ planId })).toEqual({ ok: true, data: { enrolled: true, itemsTotal: 3, itemsDone: 1 } });
  });

  it("hiding week 2 takes it off the student's page and out of every count, which completes the student", async () => {
    await as("admin");
    expect(await m.admin.setPlanSectionHidden({ sectionId: week2, hidden: true })).toEqual({
      ok: true,
      data: { hidden: true, itemsTotal: 1 },
    });
    expect(state.audits.at(-1)).toMatchObject({ action: "plan.section.hidden", metadata: { sectionId: week2, title: "Week 2" } });
    expect((await plan()).itemsTotal).toBe(1);
    const e = await enrolment();
    expect(e).toMatchObject({ itemsTotal: 1, itemsDone: 1 });
    expect(e.completedAt).not.toBeNull();

    const detail = await m.data.getPlanDetail(slug(), u.stu.id);
    expect(detail?.sections.map((s) => s.title)).toEqual(["Week 1"]);
    expect(detail?.itemCount).toBe(1);
    const card = (await m.data.listPublishedPlans("SHEET", u.stu.id)).find((p) => p.id === planId);
    expect(card).toMatchObject({ itemCount: 1, sectionCount: 1 });

    // Hiding it again is refused.
    expect(await m.admin.setPlanSectionHidden({ sectionId: week2, hidden: true })).toEqual({
      ok: false,
      error: "This section is already hidden.",
    });
  });

  it("a published sheet keeps one section students can see", async () => {
    await as("admin");
    expect(await m.admin.setPlanSectionHidden({ sectionId: week1, hidden: true })).toEqual({
      ok: false,
      error: "Students would have no problems left on this published sheet. Show another section first, or unpublish the sheet.",
    });
    expect((await m.db.studyPlanSection.findUniqueOrThrow({ where: { id: week1 } })).hidden).toBe(false);
    expect((await plan()).itemsTotal).toBe(1);

    // Unpublished, every section may be hidden -- but it cannot be published like that.
    expect((await m.admin.setStudyPlanPublished({ planId, published: false })).ok).toBe(true);
    expect((await m.admin.setPlanSectionHidden({ sectionId: week1, hidden: true })).ok).toBe(true);
    expect(await m.admin.setStudyPlanPublished({ planId, published: true })).toEqual({
      ok: false,
      error: "Every section with problems is hidden. Show one before publishing.",
    });
    expect((await m.admin.setPlanSectionHidden({ sectionId: week1, hidden: false })).ok).toBe(true);
    expect((await m.admin.setStudyPlanPublished({ planId, published: true })).ok).toBe(true);
  });

  it("a solve made while week 2 is hidden counts once it is shown", async () => {
    const now = new Date();
    await m.db.userProblemStatus.create({
      data: { userId: u.stu.id, problemId: problemIds[1]!, status: "SOLVED", attempts: 1, firstAttemptAt: now, lastAttemptAt: now, firstAcceptedAt: now },
    });
    await as("admin");
    expect(await m.admin.setPlanSectionHidden({ sectionId: week2, hidden: false })).toEqual({
      ok: true,
      data: { hidden: false, itemsTotal: 3 },
    });
    expect(state.audits.at(-1)).toMatchObject({ action: "plan.section.shown" });
    const e = await enrolment();
    expect(e).toMatchObject({ itemsTotal: 3, itemsDone: 2, completedAt: null });
    const detail = await m.data.getPlanDetail(slug(), u.stu.id);
    expect(detail?.sections.map((s) => s.title)).toEqual(["Week 1", "Week 2"]);
  });

  it("a track's sections cannot be hidden", async () => {
    await as("admin");
    await expect(
      m.admin.createStudyPlan({ kind: "TRACK", slug: `${tag}-track`, title: "A track", description: "Tracks show every section.", sortOrder: 2 }),
    ).rejects.toThrow("NEXT_REDIRECT");
    const trackId = state.redirect.split("/").pop()!;
    const section = await m.admin.addPlanSection({ planId: trackId, title: "Only" });
    const sectionId = section.ok ? section.data.id : "";
    expect(await m.admin.setPlanSectionHidden({ sectionId, hidden: true })).toEqual({
      ok: false,
      error: "Only a sheet's sections can be hidden.",
    });
  });
});

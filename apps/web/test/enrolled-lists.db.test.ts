import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { NO_ENROLLED_FILTERS, parseEnrolledFilters } from "@/lib/admin/enrolled-filters";

/**
 * The enrolled-student lists past 1,000 students (December 2026), against
 * recx_test: a course's gradebook and a staff-enrolled sheet both used to stop
 * at the first 1,000, and the course's figures and CSV with them. Every
 * student is reached by paging, search and class filters find any of them,
 * the figures and the CSV are of everybody, and none of it leaves the
 * viewer's scope.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";
/** More than two of the gradebook's own batches, and more than the old limit. */
const MANY = 1_205;

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  return { user: null as unknown, audits: [] as Array<Record<string, unknown>> };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => state.user, destroyAllSessions: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => null }));
vi.mock("@/lib/audit", () => ({
  audit: async (entry: Record<string, unknown>) => {
    state.audits.push(entry);
  },
}));

describe.skipIf(!ENABLED)("enrolled lists of more than 1,000, against recx_test", () => {
  const tag = `el${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const roll = (n: number) => `${tag.toUpperCase()}S${String(n).padStart(5, "0")}`;
  const id = (n: number) => `${tag}s${String(n).padStart(5, "0")}`;
  let db: (typeof import("@/lib/db"))["db"];
  let courses: typeof import("@/server/queries/admin-courses");
  let plans: typeof import("@/server/queries/admin-plans");
  let support: typeof import("./support/admin-db");
  let u: Record<"super" | "admin", import("./support/admin-db").TestUser>;
  let everyone: import("@/lib/auth/scope").StudentScope;
  let scoped: import("@/lib/auth/scope").StudentScope;
  let problemId = "";
  let itemId = "";
  let courseId = "";
  let planId = "";
  /** Every fourth student is ECE, outside the ADMIN's scope; the rest are CSE. */
  const isEce = (n: number) => n % 4 === 0;
  const inScope = Array.from({ length: MANY }, (_, i) => i + 1).filter((n) => !isEce(n));

  beforeAll(async () => {
    db = (await import("@/lib/db")).db;
    courses = await import("@/server/queries/admin-courses");
    plans = await import("@/server/queries/admin-plans");
    support = await import("./support/admin-db");
    const { loadStudentScope } = await import("@/lib/auth/scope");
    u = await support.createUsers(db, tag, { super: { role: "SUPER_ADMIN" }, admin: { role: "ADMIN" } });
    await support.grantScope(db, u.admin.id, u.super.id, { departmentCode: "CSE", batchYear: 2027 });
    everyone = await loadStudentScope({ id: u.super.id, role: "SUPER_ADMIN" });
    scoped = await loadStudentScope({ id: u.admin.id, role: "ADMIN" });

    await db.user.createMany({
      data: Array.from({ length: MANY }, (_, i) => {
        const n = i + 1;
        return {
          id: id(n),
          collegeId: roll(n),
          email: `${id(n)}@example.test`,
          handle: `${tag}-s${n}`,
          firstName: n === 1_203 ? "Zebediah" : "Student",
          lastName: n === 1_203 ? "Quill" : `No${n}`,
          batchYear: 2027,
          departmentCode: isEce(n) ? "ECE" : "CSE",
          section: n === MANY ? null : n % 2 === 0 ? "B" : "A",
        };
      }),
    });

    const { freeDisplayCode } = await import("./support/display-code");
    problemId = (
      await db.problem.create({
        data: { slug: `${tag}-p`, displayCode: await freeDisplayCode(db), title: `${tag} problem`, difficulty: "EASY", status: "PUBLISHED" },
        select: { id: true },
      })
    ).id;
    // Solved by the last student in scope and by the first out of it, so only a full count is right.
    const now = new Date();
    await db.userProblemStatus.createMany({
      data: [id(1_205), id(4)].map((userId) => ({
        userId, problemId, status: "SOLVED" as const, attempts: 1, firstAttemptAt: now, lastAttemptAt: now, firstAcceptedAt: now,
      })),
    });

    courseId = (await db.course.create({ data: { slug: `${tag}-course`, title: "Large course" }, select: { id: true } })).id;
    const topic = await db.courseTopic.create({ data: { courseId, title: "One", position: 0 }, select: { id: true } });
    itemId = (
      await db.courseItem.create({
        data: { courseId, topicId: topic.id, position: 0, kind: "PROBLEM", title: "The problem", problemId },
        select: { id: true },
      })
    ).id;
    planId = (
      await db.studyPlan.create({
        data: { slug: `${tag}-sheet`, kind: "SHEET", title: "Large sheet", description: "A sheet for everybody.", enrollmentMode: "STAFF" },
        select: { id: true },
      })
    ).id;
    const ids = Array.from({ length: MANY }, (_, i) => id(i + 1));
    await db.courseEnrollment.createMany({ data: ids.map((userId) => ({ courseId, userId })) });
    await db.studyPlanEnrollment.createMany({ data: ids.map((userId) => ({ planId, userId })) });
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await db.studyPlan.deleteMany({ where: { id: planId } });
      await db.course.deleteMany({ where: { id: courseId } });
      await db.userProblemStatus.deleteMany({ where: { problemId } });
      await db.problem.deleteMany({ where: { id: problemId } });
      await db.user.deleteMany({ where: { id: { startsWith: `${tag}s` }, role: "STUDENT" } });
      await support.cleanupAdminRows(db, Object.values(u ?? {}).map((x) => x.id));
    } finally {
      await db.$disconnect();
    }
  }, 90_000);

  it("paging a sheet reaches every student once, in roll-number order", async () => {
    const seen: string[] = [];
    for (let page = 1; ; page++) {
      const list = await plans.listPlanEnrollees(everyone, planId, parseEnrolledFilters({ per: "200", page: String(page) }));
      expect(list).toMatchObject({ enrolled: MANY, total: MANY, pageCount: 7 });
      seen.push(...list.rows.map((r) => r.collegeId));
      if (page === list.pageCount) break;
    }
    expect(seen).toEqual(Array.from({ length: MANY }, (_, i) => roll(i + 1)));
  });

  it("paging a course's gradebook does too, and its figures are of the whole class on every page", async () => {
    const seen: string[] = [];
    for (let page = 1; page <= 7; page++) {
      const list = (await courses.courseGradebookPage(everyone, courseId, parseEnrolledFilters({ per: "200", page: String(page) })))!;
      expect(list).toMatchObject({ enrolled: MANY, total: MANY, pageCount: 7 });
      expect(list.figures).toMatchObject({ finished: 2, scored: MANY, averageScore: 0.2 });
      expect(list.figures.itemDone.get(itemId)).toBe(2);
      seen.push(...list.students.map((s) => s.collegeId));
    }
    expect(seen).toEqual(Array.from({ length: MANY }, (_, i) => roll(i + 1)));
  });

  it("the figures are what adding up every student's own row gives, with quizzes, staff marks and hidden work", async () => {
    // A second course, so the counts above stay simple.
    const course = await db.course.create({ data: { slug: `${tag}-mixed`, title: "Mixed", quizWeight: 60 }, select: { id: true } });
    try {
      const topic = async (position: number, extra = {}) =>
        (await db.courseTopic.create({ data: { courseId: course.id, title: `T${position}`, position, ...extra }, select: { id: true } })).id;
      const [open, hidden, later] = [
        await topic(0),
        await topic(1, { hidden: true }),
        await topic(2, { releaseAt: new Date(Date.now() + 86_400_000) }),
      ];
      const add = async (topicId: string, position: number, extra: Record<string, unknown>) =>
        db.courseItem.create({
          data: { courseId: course.id, topicId, position, title: `I${position}`, ...extra } as never,
          select: { id: true, quiz: { select: { id: true } } },
        });
      const quiz = (mode: string) => ({
        kind: "QUIZ",
        quiz: { create: { mode, questions: { create: [{ position: 0, stem: "Q", options: ["a", "b"], correctIndexes: [0], points: 3 }] } } },
      });
      const doc = await add(open, 0, { kind: "MATERIAL" });
      const graded = await add(open, 1, quiz("GRADED"));
      const practice = await add(open, 2, { ...quiz("PRACTICE"), required: false });
      const problem = await add(open, 3, { kind: "PROBLEM", problemId });
      const off = await add(open, 4, { kind: "MATERIAL", hidden: true });
      const unseen = await add(hidden, 0, { kind: "MATERIAL" });
      const future = await add(later, 0, { kind: "MATERIAL" });

      const members = Array.from({ length: 60 }, (_, i) => MANY - i).concat([4]);
      await db.courseEnrollment.createMany({ data: members.map((n) => ({ courseId: course.id, userId: id(n) })) });
      // Not enrolled here, so none of this may count.
      const outsider = 7;
      const now = new Date();
      const attempt = (n: number, quizId: string, score: number | null, maxScore: number | null, submitted = true) => ({
        userId: id(n), quizId, courseId: course.id, layout: [], startedAt: now, submittedAt: submitted ? now : null, score, maxScore,
      });
      await db.courseItemProgress.createMany({
        data: [...members, outsider].flatMap((n) => [
          ...(n % 2 === 0 ? [doc, off, unseen, future].map((i) => ({ userId: id(n), itemId: i.id, courseId: course.id, completedAt: now })) : []),
          // Started, not finished.
          ...(n % 2 === 1 ? [{ userId: id(n), itemId: doc.id, courseId: course.id, lastPingAt: now }] : []),
          // Staff marked the problem done: complete, and no score for it.
          ...(n % 6 === 0 ? [{ userId: id(n), itemId: problem.id, courseId: course.id, completedAt: now, markedById: u.super.id }] : []),
        ]),
      });
      await db.courseQuizAttempt.createMany({
        data: [...members, outsider].flatMap((n) => [
          ...(n % 3 === 0 ? [attempt(n, graded.quiz!.id, 1, 3), attempt(n, graded.quiz!.id, 2, 3)] : []),
          ...(n % 3 === 1 ? [attempt(n, graded.quiz!.id, 3, 3, false)] : []),
          ...(n % 5 === 0 ? [attempt(n, practice.quiz!.id, null, null)] : []),
          ...(n % 7 === 0 ? [attempt(n, graded.quiz!.id, 0, 0)] : []),
        ]),
      });

      for (const scope of [everyone, scoped]) {
        const rows = (await courses.courseGradebook(scope, course.id, now))!.students;
        const { figures } = (await courses.courseGradebookPage(scope, course.id, parseEnrolledFilters({ per: "10" }), now))!;
        const scores = rows.flatMap((s) => (s.score === null ? [] : [s.score]));
        const done = new Map<string, number>();
        for (const s of rows) for (const i of s.done) done.set(i, (done.get(i) ?? 0) + 1);
        expect(figures.finished).toBe(rows.filter((s) => s.requiredTotal > 0 && s.requiredDone === s.requiredTotal).length);
        expect(figures.finished).toBeGreaterThan(0);
        expect(figures.scored).toBe(scores.length);
        expect(figures.averageScore).toBe(Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10);
        expect(new Map([...figures.itemDone].sort())).toEqual(new Map([...done].sort()));
        expect([...figures.itemDone.keys()].sort()).toEqual([doc.id, graded.id, practice.id, problem.id].sort());
      }
    } finally {
      await db.course.delete({ where: { id: course.id } });
    }
  });

  it("a course with nothing in it and nobody on it still has a page", async () => {
    const empty = await db.course.create({ data: { slug: `${tag}-empty`, title: "Empty" }, select: { id: true } });
    try {
      const book = (await courses.courseGradebookPage(everyone, empty.id, parseEnrolledFilters({ page: "5" })))!;
      expect(book).toMatchObject({ enrolled: 0, total: 0, pageCount: 1, students: [], classes: { batches: [], departments: [], sections: [] } });
      expect(book.figures).toMatchObject({ finished: 0, scored: 0, averageScore: null });
      await db.courseEnrollment.create({ data: { courseId: empty.id, userId: id(1) } });
      const one = (await courses.courseGradebookPage(everyone, empty.id, NO_ENROLLED_FILTERS))!;
      expect(one.students).toHaveLength(1);
      expect(one.figures).toMatchObject({ finished: 0, scored: 0 });
      expect(await courses.courseGradebookPage(everyone, `${tag}nope`, NO_ENROLLED_FILTERS)).toBeNull();
    } finally {
      await db.course.delete({ where: { id: empty.id } });
    }
  });

  it("a page past the end is the last page", async () => {
    const wanted = parseEnrolledFilters({ per: "100", page: "99999" });
    const sheet = await plans.listPlanEnrollees(everyone, planId, wanted);
    expect(sheet.filters.page).toBe(13);
    expect(sheet.rows.map((r) => r.collegeId)).toEqual([1_201, 1_202, 1_203, 1_204, 1_205].map(roll));
    const book = (await courses.courseGradebookPage(everyone, courseId, wanted))!;
    expect(book.filters.page).toBe(13);
    expect(book.students.at(-1)).toMatchObject({ collegeId: roll(MANY), requiredDone: 1, score: 100 });
  });

  it("search finds a student past the first thousand, by part of a roll number, name or email", async () => {
    const find = async (q: string) => {
      const f = parseEnrolledFilters({ q });
      const sheet = (await plans.listPlanEnrollees(everyone, planId, f)).rows.map((r) => r.collegeId);
      const book = (await courses.courseGradebookPage(everyone, courseId, f))!;
      expect(book.students.map((s) => s.collegeId)).toEqual(sheet);
      // A filter narrows the rows, never the class figures.
      expect(book.enrolled).toBe(MANY);
      expect(book.figures.finished).toBe(2);
      return sheet;
    };
    expect(await find("s01203")).toEqual([roll(1_203)]);
    expect(await find("zebed")).toEqual([roll(1_203)]);
    expect(await find("QUILL  zeb")).toEqual([roll(1_203)]);
    expect(await find(`${id(1_203)}@exam`)).toEqual([roll(1_203)]);
    expect(await find("zebed nobody")).toEqual([]);
    // Wildcards are looked for as themselves, and part of the email's domain finds nobody.
    expect(await find("%")).toEqual([]);
    expect(await find("Zeb_diah")).toEqual([]);
    expect(await find("example.test")).toEqual([]);
  });

  it("offers and applies the classes the enrolled students have", async () => {
    const all = await plans.listPlanEnrollees(everyone, planId, NO_ENROLLED_FILTERS);
    expect(all.classes).toEqual({ batches: ["2027"], departments: ["CSE", "ECE"], sections: ["A", "B", "-"] });
    const ece = await plans.listPlanEnrollees(everyone, planId, parseEnrolledFilters({ dept: "ECE", section: "B" }));
    expect(ece.total).toBe(MANY - inScope.length);
    const none = await plans.listPlanEnrollees(everyone, planId, parseEnrolledFilters({ section: "-" }));
    expect(none.rows.map((r) => r.collegeId)).toEqual([roll(MANY)]);
  });

  it("stays inside an administrator's scope: rows, counts, classes and figures", async () => {
    const sheet = await plans.listPlanEnrollees(scoped, planId, parseEnrolledFilters({ per: "10" }));
    expect(sheet).toMatchObject({ enrolled: inScope.length, total: inScope.length });
    expect(sheet.classes.departments).toEqual(["CSE"]);
    expect((await plans.listPlanEnrollees(scoped, planId, parseEnrolledFilters({ dept: "ECE" }))).rows).toEqual([]);
    const book = (await courses.courseGradebookPage(scoped, courseId, parseEnrolledFilters({ q: roll(4) })))!;
    expect(book).toMatchObject({ enrolled: inScope.length, total: 0, students: [] });
    expect(book.figures.finished).toBe(1);
  });

  it("the CSV has every student in scope", async () => {
    const { GET } = await import("@/app/api/admin/courses/[courseId]/gradebook/route");
    state.user = await db.user.findUniqueOrThrow({ where: { id: u.super.id } });
    const lines = async () => {
      const response = await GET(new Request("http://localhost/"), { params: Promise.resolve({ courseId }) });
      expect(response.status).toBe(200);
      return (await response.text()).trim().split("\r\n");
    };
    const all = await lines();
    expect(all).toHaveLength(MANY + 2);
    expect(all[0]).toContain(`${MANY} enrolled in your scope`);
    expect(all.at(-1)).toContain(roll(MANY));
    expect(state.audits.at(-1)).toMatchObject({ action: "course.gradebook.exported", metadata: { rows: MANY } });

    state.user = await db.user.findUniqueOrThrow({ where: { id: u.admin.id } });
    expect(await lines()).toHaveLength(inScope.length + 2);
  });
});

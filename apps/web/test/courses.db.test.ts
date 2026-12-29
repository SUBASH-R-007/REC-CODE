import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Problem visibility and courses (December 2026), against recx_test.
 *
 * Visibility: a published problem is public until an admin hides it; hidden,
 * no student may open it or find it listed, staff still may, and a student
 * with a live contest entry keeps it until that contest ends. Showing it
 * again gives it back. Only staff change it, and every change is audited.
 *
 * Courses: staff build one (topics, a graded and a practice quiz, a
 * course-only coding problem, a document); only staff enrol, and only the
 * students in their scope; a student sees nothing of a course until it is
 * published and they are enrolled, nothing of a topic that is hidden or not
 * yet released, and in a sequential course nothing past the first topic with
 * required work left. Quiz attempts are limited, marked against the key and
 * reveal it only when they may; editing a question's options re-lays the
 * open attempts. Document progress is credited by heartbeats bounded by the
 * wall clock. The gradebook is the student's own standing, scoped. A student
 * is given their score and grade only once staff publish the course's grades.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    // Material files go in a directory of this run's own.
    process.env.IP_HASH_PEPPER ??= "test-only-pepper-for-the-course-suite-0000";
    process.env.COURSE_FILES_DIR = `${process.env.TEMP ?? "/tmp"}/recx-course-test-${process.pid}`;
  }
  return { user: null as unknown, audits: [] as Array<Record<string, unknown>> };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => state.user, destroyAllSessions: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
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
  adminCourses: typeof import("@/server/actions/admin-courses");
  tools: typeof import("@/server/actions/admin-course-tools");
  storage: typeof import("@/lib/courses/storage");
  adminProblems: typeof import("@/server/actions/admin-problems");
  courses: typeof import("@/server/actions/courses");
  student: typeof import("@/lib/courses/student");
  quiz: typeof import("@/lib/courses/quiz");
  progress: typeof import("@/lib/courses/progress");
  visibility: typeof import("@/lib/problems/visibility");
  queries: typeof import("@/server/queries/admin-courses");
  scope: typeof import("@/lib/auth/scope");
  support: typeof import("./support/admin-db");
};

type Who = "super" | "admin" | "stuA" | "stuB" | "outsider";
const MINUTE = 60_000;

describe.skipIf(!ENABLED)("problem visibility and courses, against recx_test", () => {
  const tag = `cr${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let m: M;
  let u: Record<Who, import("./support/admin-db").TestUser>;
  const problems = {
    open: { id: "", code: "", frozenVersion: "" },
    course: { id: "", code: "" },
    hidden: { id: "", code: "" },
    later: { id: "", code: "" },
  };
  let contestId = "";
  let courseId = "";
  let courseSlug = "";
  const topic = { one: "", two: "" };
  const item = { graded: "", practice: "", problem: "", document: "" };
  const question = { q1: "", q2: "" };

  const as = async (who: Who) => {
    state.user = await m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  };
  const viewer = (who: Who) => ({ id: u[who].id, role: (who === "super" ? "SUPER_ADMIN" : who === "admin" ? "ADMIN" : "STUDENT") as never });
  const audited = (action: string) => state.audits.filter((a) => a.action === action);
  function ok<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
    if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
    return result.data;
  }

  async function makeProblem(key: string): Promise<{ id: string; code: string; versionId: string }> {
    const { freeDisplayCode } = await import("./support/display-code");
    const problem = await m.db.problem.create({
      data: { slug: `${tag}-${key}`, displayCode: await freeDisplayCode(m.db), title: `${tag} ${key}`, difficulty: "EASY", status: "PUBLISHED" },
      select: { id: true, displayCode: true },
    });
    const version = await m.db.problemVersion.create({
      data: { problemId: problem.id, revision: 1, title: `${tag} ${key}`, difficulty: "EASY", statementMd: "Test.", ioMode: "STDIN", timeLimitMs: 1000 },
      select: { id: true },
    });
    await m.db.problem.update({ where: { id: problem.id }, data: { liveVersionId: version.id } });
    return { id: problem.id, code: problem.displayCode, versionId: version.id };
  }

  beforeAll(async () => {
    m = {
      db: (await import("@/lib/db")).db,
      adminCourses: await import("@/server/actions/admin-courses"),
      tools: await import("@/server/actions/admin-course-tools"),
      storage: await import("@/lib/courses/storage"),
      adminProblems: await import("@/server/actions/admin-problems"),
      courses: await import("@/server/actions/courses"),
      student: await import("@/lib/courses/student"),
      quiz: await import("@/lib/courses/quiz"),
      progress: await import("@/lib/courses/progress"),
      visibility: await import("@/lib/problems/visibility"),
      queries: await import("@/server/queries/admin-courses"),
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
    // The ADMIN reaches CSE 2027 only; the outsider (ECE) is out of their scope.
    await m.support.grantScope(m.db, u.admin.id, u.super.id, { departmentCode: "CSE", batchYear: 2027 });

    const open = await makeProblem("open");
    problems.open = { id: open.id, code: open.code, frozenVersion: open.versionId };
    // A contest pins a frozen version.
    await m.db.$executeRawUnsafe(`UPDATE "ProblemVersion" SET "frozenAt" = now() WHERE id = $1`, open.versionId);
    const course = await makeProblem("course");
    problems.course = { id: course.id, code: course.code };
    await m.db.problem.update({ where: { id: course.id }, data: { visibility: "COURSE" } });
    const hidden = await makeProblem("hidden");
    problems.hidden = { id: hidden.id, code: hidden.code };
    await m.db.problem.update({ where: { id: hidden.id }, data: { visibility: "HIDDEN" } });
    const later = await makeProblem("later");
    problems.later = { id: later.id, code: later.code };
    await m.db.problem.update({ where: { id: later.id }, data: { visibility: "COURSE" } });
  }, 90_000);

  afterAll(async () => {
    if (!m) return;
    try {
      const ids = [problems.open.id, problems.course.id, problems.hidden.id, problems.later.id].filter(Boolean);
      const raw = (sql: string, ...params: unknown[]) => m.db.$executeRawUnsafe(sql, ...params);
      // Every course row cascades from the course; it goes before the users and problems it holds.
      const files = await m.db.courseMaterial.findMany({ where: { item: { course: { slug: { startsWith: tag } } } }, select: { id: true } });
      for (const f of files) await m.storage.removeMaterialFiles(f.id);
      await m.db.course.deleteMany({ where: { slug: { startsWith: tag } } });
      if (contestId) {
        await raw(`DELETE FROM "ContestRegistration" WHERE "contestId" = $1`, contestId);
        await raw(`DELETE FROM "ContestProblem" WHERE "contestId" = $1`, contestId);
        await raw(`DELETE FROM "Contest" WHERE id = $1`, contestId);
      }
      await m.db.userProblemStatus.deleteMany({ where: { problemId: { in: ids } } });
      await m.db.$transaction([
        raw(`ALTER TABLE "public"."ProblemVersion" DISABLE TRIGGER "ProblemVersion_frozen_guard"`),
        raw(`UPDATE "public"."Problem" SET "liveVersionId" = NULL WHERE id = ANY($1::text[])`, ids),
        raw(`DELETE FROM "public"."ProblemVersion" WHERE "problemId" = ANY($1::text[])`, ids),
        raw(`ALTER TABLE "public"."ProblemVersion" ENABLE TRIGGER "ProblemVersion_frozen_guard"`),
        raw(`DELETE FROM "public"."Problem" WHERE id = ANY($1::text[])`, ids),
      ]);
      await m.support.cleanupAdminRows(m.db, Object.values(u ?? {}).map((x) => x.id));
      expect(await m.support.disabledTriggers(m.db)).toEqual([]);
    } finally {
      await m.db.$disconnect();
    }
  }, 90_000);

  // ── Problem visibility ────────────────────────────────────────────────

  describe("problem visibility", () => {
    const listed = (id: string) => m.db.problem.count({ where: { id, ...m.visibility.LISTED_PROBLEM_WHERE } });

    it("a published problem is public: every student may open it and find it listed", async () => {
      expect((await m.db.problem.findUniqueOrThrow({ where: { id: problems.open.id } })).visibility).toBe("PUBLIC");
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.open.id)).toBe(true);
      expect(await listed(problems.open.id)).toBe(1);
    });

    it("a student cannot change it", async () => {
      await as("stuA");
      const result = await m.adminProblems.setProblemVisibility({ problemId: problems.open.id, visibility: "HIDDEN" });
      expect(result.ok).toBe(false);
      expect((await m.db.problem.findUniqueOrThrow({ where: { id: problems.open.id } })).visibility).toBe("PUBLIC");
    });

    it("hiding it takes it from students at once and off every list, but not from staff, and is audited SENSITIVE", async () => {
      await as("admin");
      state.audits.length = 0;
      expect(ok(await m.adminProblems.setProblemVisibility({ problemId: problems.open.id, visibility: "HIDDEN" }))).toEqual({ visibility: "HIDDEN" });
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.open.id)).toBe(false);
      expect(await m.visibility.mayOpenProblemById(u.admin.id, problems.open.id)).toBe(true);
      expect(await m.visibility.mayOpenProblemById(u.super.id, problems.open.id)).toBe(true);
      expect(await listed(problems.open.id)).toBe(0);
      expect(audited("problem.visibility.changed")).toEqual([
        expect.objectContaining({ sensitivity: "SENSITIVE", entityId: problems.open.id, metadata: { from: "PUBLIC", to: "HIDDEN" } }),
      ]);
    });

    it("setting what it already is changes nothing and audits nothing", async () => {
      await as("admin");
      state.audits.length = 0;
      ok(await m.adminProblems.setProblemVisibility({ problemId: problems.open.id, visibility: "HIDDEN" }));
      expect(audited("problem.visibility.changed")).toEqual([]);
    });

    it("a student with a live contest entry keeps a hidden problem until the contest ends", async () => {
      const now = new Date();
      const contest = await m.db.contest.create({
        data: {
          slug: `${tag}-contest`,
          title: "A round",
          kind: "ICPC",
          status: "PUBLISHED",
          rules: "Answer them.",
          freezeMinutes: 0,
          startsAt: new Date(now.getTime() - MINUTE),
          endsAt: new Date(now.getTime() + 60 * MINUTE),
          createdById: u.super.id,
        } as never,
        select: { id: true },
      });
      contestId = contest.id;
      await m.db.contestProblem.create({ data: { contestId, problemVersionId: problems.open.frozenVersion, index: "A", points: 1 } });
      await m.db.contestRegistration.create({ data: { contestId, userId: u.stuB.id, kind: "RATED" } as never });

      expect(await m.visibility.mayOpenProblemById(u.stuB.id, problems.open.id, now)).toBe(true);
      // Not registered: hidden is hidden.
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.open.id, now)).toBe(false);
      // After the contest: hidden for them too.
      expect(await m.visibility.mayOpenProblemById(u.stuB.id, problems.open.id, new Date(now.getTime() + 61 * MINUTE))).toBe(false);
    });

    it("showing it again gives it back to everyone", async () => {
      await as("super");
      ok(await m.adminProblems.setProblemVisibility({ problemId: problems.open.id, visibility: "PUBLIC" }));
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.open.id)).toBe(true);
      expect(await listed(problems.open.id)).toBe(1);
    });

    it("a course-only problem is never listed, and no student opens it outside a course", async () => {
      expect(await listed(problems.course.id)).toBe(0);
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
      expect(await m.visibility.mayOpenProblemById(u.admin.id, problems.course.id)).toBe(true);
    });
  });

  // ── Courses ───────────────────────────────────────────────────────────

  describe("courses", () => {
    it("only staff create a course, and it starts as a draft", async () => {
      await as("stuA");
      expect((await m.adminCourses.createCourse({ title: `${tag} nope` })).ok).toBe(false);

      await as("admin");
      courseId = ok(await m.adminCourses.createCourse({ title: `${tag} Data Structures`, description: "Lists, trees and graphs." })).id;
      const row = await m.db.course.findUniqueOrThrow({ where: { id: courseId } });
      expect(row.status).toBe("DRAFT");
      expect(row.createdById).toBe(u.admin.id);
      courseSlug = row.slug;
    });

    it("cannot be published with nothing in it", async () => {
      await as("admin");
      const result = await m.adminCourses.setCourseStatus({ courseId, status: "PUBLISHED" });
      expect(result).toEqual({ ok: false, error: "Add an item that is shown, in a shown topic, before publishing." });
    });

    it("is built from topics holding quizzes, questions and coding problems", async () => {
      await as("admin");
      topic.one = ok(await m.adminCourses.addCourseTopic({ courseId, title: "Arrays" })).id;
      topic.two = ok(await m.adminCourses.addCourseTopic({ courseId, title: "Trees", summary: "Binary trees." })).id;
      item.graded = ok(
        await m.adminCourses.addCourseQuiz({
          topicId: topic.one,
          title: "Arrays check",
          mode: "GRADED",
          maxAttempts: 2,
          timeLimitMinutes: "",
          passPercent: 50,
          revealAnswers: true,
          shuffle: false,
        }),
      ).id;
      question.q1 = ok(
        await m.adminCourses.addCourseQuizQuestion({
          itemId: item.graded,
          stem: "Index of the first element?",
          options: ["0", "1", ""],
          correct: [0],
          points: 2,
          explanation: "Zero-based.",
        }),
      ).id;
      question.q2 = ok(
        await m.adminCourses.addCourseQuizQuestion({
          itemId: item.graded,
          stem: "Which are O(1)?",
          options: ["Index", "Search", "Append (amortised)"],
          correct: [0, 2],
          points: 3,
          explanation: "",
        }),
      ).id;
      // A blank option drops out, the marks follow the options they were on.
      expect((await m.db.courseQuizQuestion.findUniqueOrThrow({ where: { id: question.q1 } })).options).toEqual(["0", "1"]);

      item.problem = ok(await m.adminCourses.addCourseProblem({ topicId: topic.one, displayCode: problems.course.code })).id;
      item.practice = ok(
        await m.adminCourses.addCourseQuiz({
          topicId: topic.two,
          title: "Trees practice",
          required: false,
          mode: "PRACTICE",
          maxAttempts: "",
          timeLimitMinutes: "",
          passPercent: 50,
          revealAnswers: true,
          shuffle: true,
        }),
      ).id;
      ok(
        await m.adminCourses.addCourseQuizQuestion({
          itemId: item.practice,
          stem: "Leaves of a full binary tree with n internal nodes?",
          options: ["n", "n + 1", "2n"],
          correct: [1],
          points: 1,
          explanation: "",
        }),
      );
    });

    it("refuses a hidden problem, and the same problem twice", async () => {
      await as("admin");
      expect((await m.adminCourses.addCourseProblem({ topicId: topic.two, displayCode: problems.hidden.code })).ok).toBe(false);
      expect((await m.adminCourses.addCourseProblem({ topicId: topic.two, displayCode: problems.course.code })).ok).toBe(false);
    });

    it("refuses a question whose correct mark is on a blank option", async () => {
      await as("admin");
      const result = await m.adminCourses.addCourseQuizQuestion({
        itemId: item.graded,
        stem: "Broken?",
        options: ["yes", "", "no"],
        correct: [1],
        points: 1,
        explanation: "",
      });
      expect(result).toEqual({ ok: false, error: "A correct mark is on an empty option." });
    });

    it("only staff enrol, and only the students in their scope", async () => {
      await as("stuA");
      expect((await m.adminCourses.enrollStudentsInCourse({ courseId, by: { kind: "list", identifiers: u.stuA.collegeId } })).ok).toBe(false);

      await as("admin");
      const byList = ok(
        await m.adminCourses.enrollStudentsInCourse({
          courseId,
          by: { kind: "list", identifiers: `${u.stuA.collegeId}\n${u.outsider.collegeId}\nNOBODY-${tag}` },
        }),
      );
      expect(byList.enrolled).toBe(1);
      // The outsider is a real student, but not one this ADMIN reaches.
      expect(byList.notFound).toEqual([u.outsider.collegeId, `NOBODY-${tag}`]);
      const byClass = ok(
        await m.adminCourses.enrollStudentsInCourse({ courseId, by: { kind: "class", batchYear: 2027, departmentCode: "CSE", section: "A" } }),
      );
      expect(byClass.already).toBeGreaterThanOrEqual(1);
      const enrolled = await m.db.courseEnrollment.findMany({ where: { courseId }, select: { userId: true, enrolledById: true } });
      expect(enrolled.map((e) => e.userId)).toEqual(expect.arrayContaining([u.stuA.id, u.stuB.id]));
      expect(enrolled.map((e) => e.userId)).not.toContain(u.outsider.id);
      expect(enrolled.every((e) => e.enrolledById === u.admin.id)).toBe(true);
    });

    it("a student sees nothing of a draft, even enrolled", async () => {
      expect(await m.student.courseForViewer(viewer("stuA"), { slug: courseSlug })).toBeNull();
      expect(await m.student.enrolledCourses(u.stuA.id)).toEqual([]);
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
    });

    it("once published, an enrolled student sees it and nobody else does", async () => {
      await as("admin");
      state.audits.length = 0;
      ok(await m.adminCourses.setCourseStatus({ courseId, status: "PUBLISHED" }));
      expect(audited("course.published")).toHaveLength(1);

      const mine = await m.student.courseForViewer(viewer("stuA"), { slug: courseSlug });
      expect(mine).not.toBeNull();
      expect(mine!.preview).toBe(false);
      expect((await m.student.enrolledCourses(u.stuA.id)).map((c) => c.slug)).toEqual([courseSlug]);
      expect(await m.student.courseForViewer(viewer("outsider"), { slug: courseSlug })).toBeNull();
      expect(await m.student.itemForViewer(viewer("outsider"), item.graded)).toBeNull();
      // Staff see it as a preview.
      expect((await m.student.courseForViewer(viewer("admin"), { slug: courseSlug }))!.preview).toBe(true);
    });

    it("the course-only problem opens for its enrolled students only, while its topic is open", async () => {
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(true);
      expect(await m.visibility.mayOpenProblemById(u.outsider.id, problems.course.id)).toBe(false);
      await as("admin");
      ok(await m.adminCourses.setCourseTopicHidden({ topicId: topic.one, hidden: true }));
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
      expect(await m.student.itemForViewer(viewer("stuA"), item.graded)).toBeNull();
      ok(await m.adminCourses.setCourseTopicHidden({ topicId: topic.one, hidden: false }));
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(true);
    });

    it("a topic with a release date stays closed until then", async () => {
      await as("admin");
      const later = new Date(Date.now() + 3 * 24 * 60 * MINUTE).toISOString();
      ok(await m.adminCourses.updateCourseTopic({ topicId: topic.two, title: "Trees", summary: "Binary trees.", releaseAt: later }));
      expect(await m.student.itemForViewer(viewer("stuA"), item.practice)).toBeNull();
      expect(await m.student.itemForViewer(viewer("stuA"), item.practice, new Date(Date.parse(later) + 1_000))).not.toBeNull();
      ok(await m.adminCourses.updateCourseTopic({ topicId: topic.two, title: "Trees", summary: "Binary trees.", releaseAt: "" }));
      expect(await m.student.itemForViewer(viewer("stuA"), item.practice)).not.toBeNull();
    });

    describe("a graded quiz", () => {
      let first = "";
      let second = "";

      it("staff preview it but cannot sit it", async () => {
        await expect(m.quiz.startAttempt(viewer("admin"), item.graded)).rejects.toThrow(m.quiz.QUIZ_MESSAGES.preview);
      });

      it("a running attempt never carries the key", async () => {
        await as("stuA");
        first = ok(await m.courses.startCourseQuiz({ itemId: item.graded })).attemptId;
        const quizId = (await m.db.courseQuiz.findUniqueOrThrow({ where: { itemId: item.graded } })).id;
        const st = await m.quiz.quizState(viewer("stuA"), quizId);
        expect(st.running?.id).toBe(first);
        expect(st.running!.questions.every((q) => q.reveal === null)).toBe(true);
        expect(st.running!.questions.find((q) => q.id === question.q2)!.multiple).toBe(true);
      });

      it("another student cannot touch it", async () => {
        await as("stuB");
        expect((await m.courses.submitCourseQuiz({ attemptId: first, choices: {} })).ok).toBe(false);
        expect((await m.courses.saveCourseQuizAnswers({ attemptId: first, choices: {} })).ok).toBe(false);
      });

      it("saves, then marks exactly the key on submit (no partial credit)", async () => {
        await as("stuA");
        // Not shuffled, so display positions are the stored indexes.
        expect(ok(await m.courses.saveCourseQuizAnswers({ attemptId: first, choices: { [question.q1]: [0] } }))).toEqual({ saved: true });
        const marked = ok(await m.courses.submitCourseQuiz({ attemptId: first, choices: { [question.q1]: [0], [question.q2]: [0] } }));
        expect(marked).toEqual({ score: 2, maxScore: 5 });
        expect((await m.courses.submitCourseQuiz({ attemptId: first, choices: {} })).ok).toBe(false);
      });

      it("keeps the key back while attempts are left", async () => {
        const quizId = (await m.db.courseQuiz.findUniqueOrThrow({ where: { itemId: item.graded } })).id;
        const st = await m.quiz.quizState(viewer("stuA"), quizId);
        expect(st.attemptsLeft).toBe(1);
        expect(st.last!.questions.every((q) => q.reveal === null)).toBe(true);
      });

      it("editing how many options a question has re-lays every open attempt and clears only that answer", async () => {
        await as("stuA");
        second = ok(await m.courses.startCourseQuiz({ itemId: item.graded })).attemptId;
        ok(await m.courses.saveCourseQuizAnswers({ attemptId: second, choices: { [question.q1]: [0], [question.q2]: [0, 2] } }));

        await as("admin");
        state.audits.length = 0;
        ok(
          await m.adminCourses.updateCourseQuizQuestion({
            questionId: question.q1,
            stem: "Index of the first element?",
            options: ["0", "1", "-1"],
            correct: [0],
            points: 2,
            explanation: "Zero-based.",
          }),
        );
        const attempt = await m.db.courseQuizAttempt.findUniqueOrThrow({ where: { id: second } });
        const layout = attempt.layout as Array<{ q: string; o: number[] }>;
        expect(layout.find((e) => e.q === question.q1)!.o).toEqual([0, 1, 2]);
        expect(attempt.answers).toEqual({ [question.q2]: [0, 2] });
        // The submitted attempt keeps what it was given.
        expect((await m.db.courseQuizAttempt.findUniqueOrThrow({ where: { id: first } })).score).toBe(2);
        expect(audited("course.quiz.question.updated")[0]?.metadata).toEqual(expect.objectContaining({ openAttemptsRelaid: 1 }));
      });

      it("uses the last attempt, then reveals the key and refuses another", async () => {
        await as("stuA");
        expect(ok(await m.courses.submitCourseQuiz({ attemptId: second, choices: { [question.q1]: [0], [question.q2]: [0, 2] } }))).toEqual({
          score: 5,
          maxScore: 5,
        });
        const again = await m.courses.startCourseQuiz({ itemId: item.graded });
        expect(again).toEqual({ ok: false, error: m.quiz.QUIZ_MESSAGES.noAttemptsLeft });
        const quizId = (await m.db.courseQuiz.findUniqueOrThrow({ where: { itemId: item.graded } })).id;
        const st = await m.quiz.quizState(viewer("stuA"), quizId);
        expect(st.attemptsLeft).toBe(0);
        expect(st.history.map((h) => h.score)).toEqual([5, 2]);
        expect(st.last!.questions.every((q) => q.reveal !== null)).toBe(true);
      });
    });

    it("a sequential course keeps the next topic locked until the required work is done", async () => {
      await as("admin");
      ok(
        await m.adminCourses.updateCourseQuiz({
          itemId: item.practice,
          mode: "PRACTICE",
          maxAttempts: "",
          timeLimitMinutes: "",
          passPercent: 50,
          revealAnswers: true,
          shuffle: true,
        }),
      );
      ok(await m.adminCourses.updateCourse({ courseId, title: `${tag} Data Structures`, description: "Lists, trees and graphs.", sequential: true, quizWeight: 70 }));
      // Topic one still needs the coding problem solved.
      const found = await m.student.itemForViewer(viewer("stuA"), item.practice);
      expect(found?.locked).toBe(true);
      await as("stuA");
      expect(await m.courses.startCourseQuiz({ itemId: item.practice })).toEqual({ ok: false, error: m.quiz.QUIZ_MESSAGES.locked });
      // Staff are never locked out.
      expect((await m.student.itemForViewer(viewer("admin"), item.practice))?.locked).toBe(false);
      // A course-only problem in the locked topic stays closed too, even by its URL.
      await as("admin");
      const laterItem = ok(await m.adminCourses.addCourseProblem({ topicId: topic.two, displayCode: problems.later.code, required: false })).id;
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.later.id)).toBe(false);
      expect(await m.visibility.mayOpenProblemById(u.admin.id, problems.later.id)).toBe(true);

      const now = new Date();
      await m.db.userProblemStatus.create({
        data: { userId: u.stuA.id, problemId: problems.course.id, status: "SOLVED", attempts: 1, firstAttemptAt: now, lastAttemptAt: now, firstAcceptedAt: now },
      });
      expect((await m.student.itemForViewer(viewer("stuA"), item.practice))?.locked).toBe(false);
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.later.id)).toBe(true);
      // stuB has not solved topic one's problem: still closed for them.
      expect(await m.visibility.mayOpenProblemById(u.stuB.id, problems.later.id)).toBe(false);
      await as("admin");
      ok(await m.adminCourses.deleteCourseItem({ itemId: laterItem }));
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.later.id)).toBe(false);
    });

    it("a practice quiz reveals the key after each attempt and never runs out", async () => {
      await as("stuA");
      for (let i = 0; i < 3; i += 1) {
        const attemptId = ok(await m.courses.startCourseQuiz({ itemId: item.practice })).attemptId;
        ok(await m.courses.submitCourseQuiz({ attemptId, choices: {} }));
      }
      const quizId = (await m.db.courseQuiz.findUniqueOrThrow({ where: { itemId: item.practice } })).id;
      const st = await m.quiz.quizState(viewer("stuA"), quizId);
      expect(st.attemptsLeft).toBeNull();
      expect(st.last!.questions.every((q) => q.reveal !== null)).toBe(true);
    });

    describe("a document", () => {
      const t0 = new Date(Date.now() + 5 * MINUTE);
      const at = (s: number) => new Date(t0.getTime() + s * 1000);
      const ping = (who: Who, seconds: number, pages: number[], when: Date) =>
        m.progress.recordMaterialPing(viewer(who), { itemId: item.document, seconds, pages }, when);

      beforeAll(async () => {
        // A converted document, as the converter leaves it.
        const row = await m.db.courseItem.create({
          data: {
            courseId,
            topicId: topic.two,
            position: 5,
            kind: "MATERIAL",
            title: "Tree notes",
            required: false,
            material: {
              create: { kind: "DOCUMENT", fileName: "trees.pdf", mimeType: "application/pdf", bytes: 1234, sha256: "a".repeat(64), state: "READY", pageCount: 2, minSeconds: 20 },
            },
          },
          select: { id: true },
        });
        item.document = row.id;
      });

      it("is done only once every page is seen AND the time is spent, credited no faster than the clock", async () => {
        expect(await ping("stuA", 600, [1], at(0))).toMatchObject({ status: "accepted", credited: 0, done: false });
        expect(await ping("stuA", 600, [2], at(5))).toMatchObject({ status: "rate-limited" });
        expect(await ping("stuA", 600, [2], at(15))).toMatchObject({ status: "accepted", credited: 15, pagesSeen: 2, done: false });
        expect(await ping("stuA", 15, [], at(30))).toMatchObject({ status: "accepted", credited: 15, activeSeconds: 30, done: true });
        const row = await m.db.courseItemProgress.findUniqueOrThrow({ where: { userId_itemId: { userId: u.stuA.id, itemId: item.document } } });
        expect(row.completedAt).not.toBeNull();
        expect(row.pagesSeen).toEqual([1, 2]);
      });

      it("records nothing for staff, and nothing for a student outside the course", async () => {
        expect(await ping("admin", 10, [1], at(60))).toEqual({ status: "preview" });
        expect(await ping("outsider", 10, [1], at(60))).toEqual({ status: "not-found" });
        expect(await m.db.courseItemProgress.count({ where: { itemId: item.document, userId: { in: [u.admin.id, u.outsider.id] } } })).toBe(0);
      });

      it("serves nothing while it is not converted", async () => {
        await m.db.courseMaterial.update({ where: { itemId: item.document }, data: { state: "PENDING", pageCount: null } });
        expect(await ping("stuA", 10, [1], at(90))).toEqual({ status: "not-found" });
        await m.db.courseMaterial.update({ where: { itemId: item.document }, data: { state: "READY", pageCount: 2 } });
      });
    });

    describe("publishing grades", () => {
      const seen = async (who: Who) => (await m.student.courseForViewer(viewer(who), { id: courseId }))!;
      const settings = (extra: { gradesEnabled?: boolean } = {}) => ({
        courseId,
        title: `${tag} Data Structures`,
        description: "Lists, trees and graphs.",
        sequential: true,
        quizWeight: 70,
        ...extra,
      });
      const bookGrade = async () => {
        const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
        return (await m.queries.courseGradebook(scope, courseId, new Date(), u.stuA.id))!.students[0]!;
      };
      const csvHeader = async () => {
        const { GET } = await import("@/app/api/admin/courses/[courseId]/gradebook/route");
        const response = await GET(new Request("http://localhost/x"), { params: Promise.resolve({ courseId }) });
        expect(response.status).toBe(200);
        return (await response.text()).split("\r\n")[1]!.split(",").map((cell) => cell.replaceAll('"', ""));
      };

      it("starts hidden: the student gets neither score nor grade, only progress; staff see both", async () => {
        const mine = await seen("stuA");
        expect(mine.course.grades).toBe("HIDDEN");
        expect(mine.standing).toMatchObject({ score: null, grade: null });
        expect(mine.standing.requiredDone).toBeGreaterThan(0);
        expect((await m.student.enrolledCourses(u.stuA.id))[0]!.standing).toMatchObject({ score: null, grade: null });
        // And through one item, which carries the standing too.
        expect((await m.student.itemForViewer(viewer("stuA"), item.graded))!.standing).toMatchObject({ score: null, grade: null });
        expect(await bookGrade()).toMatchObject({ score: 100, grade: "O" });
      });

      it("only staff publish them", async () => {
        await as("stuA");
        expect((await m.adminCourses.setCourseGradesPublished({ courseId, published: true })).ok).toBe(false);
        expect((await seen("stuA")).course.grades).toBe("HIDDEN");
      });

      it("publishing shows them, hiding takes them back, and each change is audited once", async () => {
        await as("admin");
        state.audits.length = 0;
        ok(await m.adminCourses.setCourseGradesPublished({ courseId, published: true }));
        ok(await m.adminCourses.setCourseGradesPublished({ courseId, published: true }));
        expect(audited("course.grades.published")).toHaveLength(1);
        expect((await seen("stuA")).standing).toMatchObject({ score: 100, grade: "O" });
        expect((await m.student.enrolledCourses(u.stuA.id))[0]!.standing).toMatchObject({ score: 100, grade: "O" });

        ok(await m.adminCourses.setCourseGradesPublished({ courseId, published: false }));
        expect(audited("course.grades.hidden")).toHaveLength(1);
        expect((await seen("stuA")).standing).toMatchObject({ score: null, grade: null });
      });

      it("saving the other settings leaves published grades published", async () => {
        await as("admin");
        ok(await m.adminCourses.setCourseGradesPublished({ courseId, published: true }));
        ok(await m.adminCourses.updateCourse(settings()));
        ok(await m.adminCourses.updateCourse(settings({ gradesEnabled: true })));
        expect((await seen("stuA")).course.grades).toBe("SHOWN");
      });

      it("a course without grades has none anywhere, and shows the score", async () => {
        await as("admin");
        expect(await csvHeader()).toContain("grade");
        ok(await m.adminCourses.updateCourse(settings({ gradesEnabled: false })));
        const mine = await seen("stuA");
        expect(mine.course.grades).toBe("OFF");
        expect(mine.standing).toMatchObject({ score: 100, grade: null });
        expect(await bookGrade()).toMatchObject({ score: 100, grade: null });
        const header = await csvHeader();
        expect(header).toContain("score_percent");
        expect(header).not.toContain("grade");

        const refused = await m.adminCourses.setCourseGradesPublished({ courseId, published: true });
        expect(refused).toEqual({ ok: false, error: expect.stringContaining("gives no grades") });
        await expect(
          m.db.course.update({ where: { id: courseId }, data: { gradesPublishedAt: new Date() } }),
          "the database refuses it too",
        ).rejects.toThrow(/Course_grades_published_check/);
      });

      it("turning grades back on starts hidden, even though they had been published", async () => {
        await as("admin");
        ok(await m.adminCourses.updateCourse(settings({ gradesEnabled: true })));
        expect((await seen("stuA")).course.grades).toBe("HIDDEN");
        expect((await seen("stuA")).standing).toMatchObject({ score: null, grade: null });
        // Published from here on, for what follows.
        ok(await m.adminCourses.setCourseGradesPublished({ courseId, published: true }));
      });
    });

    it("the gradebook is each student's own standing, and only the students in scope", async () => {
      // A super-admin enrols the outsider, whom the ADMIN cannot reach.
      await as("super");
      ok(await m.adminCourses.enrollStudentsInCourse({ courseId, by: { kind: "list", identifiers: u.outsider.collegeId } }));

      const now = new Date();
      const adminScope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
      const book = await m.queries.courseGradebook(adminScope, courseId, now);
      const ids = book!.students.map((s) => s.userId);
      expect(ids).toEqual(expect.arrayContaining([u.stuA.id, u.stuB.id]));
      expect(ids).not.toContain(u.outsider.id);

      const superScope = await m.scope.loadStudentScope({ id: u.super.id, role: "SUPER_ADMIN" });
      expect((await m.queries.courseGradebook(superScope, courseId, now))!.students.map((s) => s.userId)).toContain(u.outsider.id);

      const own = await m.student.courseForViewer(viewer("stuA"), { id: courseId }, now);
      const row = book!.students.find((s) => s.userId === u.stuA.id)!;
      expect(row.score).toBe(own!.standing.score);
      expect(row.grade).toBe(own!.standing.grade);
      expect(row.completion).toBe(own!.standing.completion);
      // Best graded attempt 5/5 at 70%, the one problem solved at 30%.
      expect(row.score).toBe(100);
      expect(row.grade).toBe("O");
      expect(row.quizBest.get(item.graded)).toBe(100);

      // One student's page reaches them even when filtering by id.
      const single = await m.queries.courseGradebook(adminScope, courseId, now, u.stuB.id);
      expect(single!.students.map((s) => s.userId)).toEqual([u.stuB.id]);
      expect((await m.queries.courseGradebook(adminScope, courseId, now, u.outsider.id))!.students).toEqual([]);
    });

    // ── More control over a course (December 2026) ────────────────────────

    describe("an item hidden on its own", () => {
      it("leaves the student's course, its standing, its files and its problem, and comes back whole", async () => {
        const before = (await m.student.courseForViewer(viewer("stuA"), { id: courseId }))!.standing;
        await as("admin");
        state.audits.length = 0;
        ok(await m.tools.setCourseItemHidden({ itemId: item.problem, hidden: true }));
        ok(await m.tools.setCourseItemHidden({ itemId: item.graded, hidden: true }));
        // Setting what it already is audits nothing.
        ok(await m.tools.setCourseItemHidden({ itemId: item.graded, hidden: true }));
        expect(audited("course.item.hidden")).toHaveLength(2);

        const seen = (await m.student.courseForViewer(viewer("stuA"), { id: courseId }))!;
        const ids = seen.course.topics.flatMap((t) => t.items.map((i) => i.id));
        expect(ids).not.toContain(item.problem);
        expect(ids).not.toContain(item.graded);
        expect(await m.student.itemForViewer(viewer("stuA"), item.graded)).toBeNull();
        expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
        await as("stuB");
        expect((await m.courses.startCourseQuiz({ itemId: item.graded })).ok).toBe(false);
        // Nothing graded is left, and nothing required locks topic two for stuB.
        expect(seen.standing.score).toBeNull();
        expect((await m.student.itemForViewer(viewer("stuB"), item.practice))?.locked).toBe(false);
        // Staff still see it, and the gradebook agrees with the student's page.
        expect(await m.student.itemForViewer(viewer("admin"), item.graded)).not.toBeNull();
        const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
        const book = await m.queries.courseGradebook(scope, courseId, new Date(), u.stuA.id);
        expect(book!.students[0]!.score).toBeNull();

        await as("admin");
        ok(await m.tools.setCourseItemHidden({ itemId: item.problem, hidden: false }));
        ok(await m.tools.setCourseItemHidden({ itemId: item.graded, hidden: false }));
        expect((await m.student.courseForViewer(viewer("stuA"), { id: courseId }))!.standing).toEqual(before);
      });

      it("a student can change none of it", async () => {
        await as("stuA");
        for (const result of [
          await m.tools.setCourseItemHidden({ itemId: item.graded, hidden: true }),
          await m.tools.setCourseItemDone({ itemId: item.graded, userId: u.stuA.id, done: true }),
          await m.tools.resetCourseQuizAttempts({ itemId: item.graded, userId: u.stuA.id }),
          await m.tools.duplicateCourse({ courseId, title: `${tag} nope` }),
          await m.tools.bulkChangeCourseItems({ itemIds: [item.graded], change: "delete" }),
          await m.tools.bulkSetCourseStatus({ courseIds: [courseId], status: "DRAFT" }),
        ]) {
          expect(result.ok).toBe(false);
        }
        expect(await m.db.courseItem.count({ where: { id: item.graded, hidden: false } })).toBe(1);
      });
    });

    describe("a staff mark", () => {
      const own = async (who: Who) => (await m.student.courseForViewer(viewer(who), { id: courseId }))!.standing;

      it("counts toward completion and opens the next topic, never the score, and is audited", async () => {
        const before = await own("stuB");
        expect((await m.student.itemForViewer(viewer("stuB"), item.practice))?.locked).toBe(true);
        await as("admin");
        state.audits.length = 0;
        ok(await m.tools.setCourseItemDone({ itemId: item.graded, userId: u.stuB.id, done: true }));
        ok(await m.tools.setCourseItemDone({ itemId: item.problem, userId: u.stuB.id, done: true }));
        expect(audited("course.item.marked_done")).toEqual([
          expect.objectContaining({ sensitivity: "SENSITIVE", targetUserId: u.stuB.id }),
          expect.objectContaining({ sensitivity: "SENSITIVE", targetUserId: u.stuB.id }),
        ]);
        const after = await own("stuB");
        expect(after.completion).toBeGreaterThan(before.completion ?? 0);
        expect(after.score).toBe(before.score);
        expect((await m.student.itemForViewer(viewer("stuB"), item.practice))?.locked).toBe(false);

        const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
        const row = (await m.queries.courseGradebook(scope, courseId, new Date(), u.stuB.id))!.students[0]!;
        expect(row.done.has(item.problem)).toBe(true);
        expect(row.solved.has(problems.course.id)).toBe(false);
        // Marking is staff's doing, not the student being active.
        expect(row.lastActive).toBeNull();
      });

      it("can be taken back; what the student finished themselves cannot", async () => {
        await as("admin");
        ok(await m.tools.setCourseItemDone({ itemId: item.graded, userId: u.stuB.id, done: false }));
        const bulk = ok(await m.tools.bulkMarkCourseItemDone({ itemId: item.problem, userIds: [u.stuB.id, u.outsider.id], done: false }));
        expect(bulk.done).toBe(1);
        expect(bulk.failed.map((f) => f.id)).toEqual([u.outsider.id]);
        expect((await m.student.itemForViewer(viewer("stuB"), item.practice))?.locked).toBe(true);
        // stuA read the document themselves.
        const refused = await m.tools.setCourseItemDone({ itemId: item.document, userId: u.stuA.id, done: false });
        expect(refused).toEqual({ ok: false, error: "The student finished this themselves, so there is no staff mark to take back." });
      });
    });

    it("resetting a quiz deletes one student's attempts at it alone, and records the marks", async () => {
      await as("admin");
      state.audits.length = 0;
      expect((await m.tools.resetCourseQuizAttempts({ itemId: item.graded, userId: u.outsider.id })).ok).toBe(false);
      expect(ok(await m.tools.resetCourseQuizAttempts({ itemId: item.practice, userId: u.stuA.id }))).toEqual({ removed: 3 });
      expect(audited("course.quiz.attempts_reset")[0]).toMatchObject({ sensitivity: "SENSITIVE", targetUserId: u.stuA.id, metadata: { removed: 3 } });
      expect((await m.tools.resetCourseQuizAttempts({ itemId: item.practice, userId: u.stuA.id })).ok).toBe(false);
      // The graded quiz's attempts are untouched.
      expect(await m.db.courseQuizAttempt.count({ where: { userId: u.stuA.id, courseId } })).toBe(2);
    });

    describe("copies", () => {
      it("a missing file stops the copy, and nothing is left behind", async () => {
        await as("admin");
        const before = await m.db.course.count();
        const result = await m.tools.duplicateCourse({ courseId, title: `${tag} Broken copy` });
        expect(result).toEqual({ ok: false, error: expect.stringMatching(/Tree notes.*could not be copied/) });
        expect(await m.db.course.count()).toBe(before);
      });

      it("a duplicate is a draft with everything in it and nobody enrolled; the original is unchanged", async () => {
        const { mkdir, readFile, writeFile } = await import("node:fs/promises");
        const { dirname } = await import("node:path");
        const material = await m.db.courseMaterial.findUniqueOrThrow({ where: { itemId: item.document }, select: { id: true } });
        const source = m.storage.materialSourcePath(material.id);
        await mkdir(dirname(source), { recursive: true });
        await writeFile(source, "notes");

        await as("admin");
        const copyId = ok(await m.tools.duplicateCourse({ courseId, title: `${tag} Next batch` })).id;
        const shape = async (id: string) =>
          (
            await m.db.courseTopic.findMany({
              where: { courseId: id },
              orderBy: { position: "asc" },
              select: {
                title: true,
                hidden: true,
                items: {
                  orderBy: { position: "asc" },
                  select: { kind: true, title: true, required: true, hidden: true, problemId: true, quiz: { select: { mode: true, _count: { select: { questions: true } } } } },
                },
              },
            })
          );
        expect(await shape(copyId)).toEqual(await shape(courseId));
        const copy = await m.db.course.findUniqueOrThrow({ where: { id: copyId }, include: { _count: { select: { enrollments: true } } } });
        expect(copy.status).toBe("DRAFT");
        // The original's grades are published; its copy's are not.
        expect(copy).toMatchObject({ gradesEnabled: true, gradesPublishedAt: null });
        expect(copy._count.enrollments).toBe(0);
        expect(await m.db.courseQuizAttempt.count({ where: { courseId: copyId } })).toBe(0);
        const copied = await m.db.courseMaterial.findFirstOrThrow({ where: { item: { courseId: copyId } }, select: { id: true } });
        expect(copied.id).not.toBe(material.id);
        expect(await readFile(m.storage.materialSourcePath(copied.id), "utf8")).toBe("notes");

        // A course without grades is copied without them.
        await m.db.course.update({ where: { id: copyId }, data: { gradesEnabled: false } });
        const again = ok(await m.tools.duplicateCourse({ courseId: copyId, title: `${tag} No grades` })).id;
        expect((await m.student.readCourseView(again))!.grades).toBe("OFF");
      });

      it("a topic copied into its own course starts hidden and leaves out a problem the course has", async () => {
        await as("admin");
        const out = ok(await m.tools.copyCourseTopic({ topicId: topic.one, courseId }));
        expect(out.skippedProblems).toBe(1);
        const copy = await m.db.courseTopic.findUniqueOrThrow({ where: { id: out.topicId }, include: { items: true } });
        expect(copy.hidden).toBe(true);
        expect(copy.items.map((i) => i.kind)).toEqual(["QUIZ"]);
        ok(await m.adminCourses.deleteCourseTopic({ topicId: out.topicId }));
      });
    });

    it("items change together, move between topics, and a published course never ends up empty", async () => {
      await as("admin");
      const id = ok(await m.adminCourses.createCourse({ title: `${tag} Bulk` })).id;
      const one = ok(await m.adminCourses.addCourseTopic({ courseId: id, title: "One" })).id;
      const two = ok(await m.adminCourses.addCourseTopic({ courseId: id, title: "Two" })).id;
      const added = ok(await m.tools.addCourseProblems({ topicId: one, codes: `${problems.open.code}, ${problems.later.code.toLowerCase()}\nNOPE-1`, required: true }));
      expect(added.added).toBe(2);
      expect(added.failed.map((f) => f.code)).toEqual(["NOPE-1"]);
      const items = await m.db.courseItem.findMany({ where: { courseId: id }, orderBy: { position: "asc" }, select: { id: true } });
      const itemIds = items.map((i) => i.id);

      expect(ok(await m.tools.bulkSetCourseStatus({ courseIds: [id, "missing"], status: "PUBLISHED" }))).toMatchObject({ done: 1, failed: [{ id: "missing" }] });
      expect(ok(await m.tools.bulkChangeCourseItems({ itemIds, change: "optional" }))).toEqual({ done: 2, failed: [] });
      expect(await m.db.courseItem.count({ where: { courseId: id, required: true } })).toBe(0);

      expect(ok(await m.tools.bulkChangeCourseItems({ itemIds, change: "move", topicId: two }))).toEqual({ done: 2, failed: [] });
      expect(await m.db.courseItem.findMany({ where: { topicId: two }, orderBy: { position: "asc" }, select: { id: true, position: true } })).toEqual(
        itemIds.map((itemId, position) => ({ id: itemId, position })),
      );
      // Another course's topic is refused.
      expect(ok(await m.tools.bulkChangeCourseItems({ itemIds, change: "move", topicId: topic.one })).done).toBe(0);

      // The last shown item of a published course stays.
      const hidden = ok(await m.tools.bulkChangeCourseItems({ itemIds, change: "hide" }));
      expect(hidden.done).toBe(1);
      expect(hidden.failed.map((f) => f.id)).toEqual([itemIds[1]]);
      const removed = ok(await m.tools.bulkChangeCourseItems({ itemIds, change: "delete" }));
      expect(removed.done).toBe(1);
      expect(await m.db.courseItem.count({ where: { courseId: id } })).toBe(1);
    });

    it("students are taken out together, only the ones in scope", async () => {
      await as("admin");
      const out = ok(await m.tools.bulkUnenrollFromCourse({ courseId, userIds: [u.stuB.id, u.outsider.id] }));
      expect(out.done).toBe(1);
      expect(out.failed.map((f) => f.id)).toEqual([u.outsider.id]);
      ok(await m.adminCourses.enrollStudentsInCourse({ courseId, by: { kind: "list", identifiers: u.stuB.collegeId } }));
    });

    it("taking a student out keeps their progress, and enrolling them again gives it back", async () => {
      await as("admin");
      expect(ok(await m.adminCourses.unenrollStudentFromCourse({ courseId, userId: u.stuA.id }))).toEqual({ removed: true });
      expect(await m.student.courseForViewer(viewer("stuA"), { id: courseId })).toBeNull();
      expect(await m.db.courseQuizAttempt.count({ where: { userId: u.stuA.id, courseId } })).toBeGreaterThan(0);
      // Out of the course, the course-only problem is closed to them.
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
      // Outside the admin's scope: refused, and the enrolment stays.
      expect((await m.adminCourses.unenrollStudentFromCourse({ courseId, userId: u.outsider.id })).ok).toBe(false);

      ok(await m.adminCourses.enrollStudentsInCourse({ courseId, by: { kind: "list", identifiers: u.stuA.collegeId } }));
      const back = await m.student.courseForViewer(viewer("stuA"), { id: courseId });
      expect(back!.standing.score).toBe(100);
    });

    it("a course with students is archived, never deleted", async () => {
      await as("admin");
      const title = `${tag} Data Structures`;
      expect((await m.adminCourses.deleteCourse({ courseId, confirm: title })).ok).toBe(false);
      ok(await m.adminCourses.setCourseStatus({ courseId, status: "DRAFT" }));
      expect(await m.adminCourses.deleteCourse({ courseId, confirm: title })).toEqual({
        ok: false,
        error: "Students are enrolled in this course. Archive it instead.",
      });
      ok(await m.adminCourses.setCourseStatus({ courseId, status: "ARCHIVED" }));
      expect(await m.student.courseForViewer(viewer("stuA"), { id: courseId })).toBeNull();
      expect(await m.student.enrolledCourses(u.stuA.id)).toEqual([]);
      expect(await m.visibility.mayOpenProblemById(u.stuA.id, problems.course.id)).toBe(false);
    });

    it("an empty draft is deleted once its title is typed", async () => {
      await as("admin");
      const id = ok(await m.adminCourses.createCourse({ title: `${tag} Scratch` })).id;
      expect((await m.adminCourses.deleteCourse({ courseId: id, confirm: "wrong" })).ok).toBe(false);
      ok(await m.adminCourses.deleteCourse({ courseId: id, confirm: `${tag} Scratch` }));
      expect(await m.db.course.count({ where: { id } })).toBe(0);
    });
  });
});

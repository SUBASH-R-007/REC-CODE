import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Aptitude quizzes, restricted mode and practice rules (December 2026),
 * against recx_test.
 *
 * Staff build a quiz from the bank, and only a quiz that can be filled is
 * published. Only its audience sees it. A student starts it with the code,
 * within its times and attempts; answers are marked against the key through
 * that student's own shuffled paper; marks and answers appear when the quiz
 * says. Once somebody has started, its questions and marking are fixed.
 * Leaving a restricted quiz is counted, hands it in only past a limit staff
 * set, and is never counted for a student whose accommodation excuses it.
 * The scheduler's sweep closes what ran out. Results are scoped. Practice
 * never shows a question kept for quizzes, on a quiz being taken, or in a
 * hidden topic.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  return { user: null as unknown, audits: [] as Array<Record<string, unknown>> };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => state.user, destroyAllSessions: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, unstable_noStore: () => undefined }));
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
  admin: typeof import("@/server/actions/admin-aptitude-quizzes");
  actions: typeof import("@/server/actions/aptitude-quiz");
  quiz: typeof import("@/lib/aptitude/quiz");
  review: typeof import("@/lib/aptitude/quiz-review");
  practice: typeof import("@/lib/aptitude/practice");
  queries: typeof import("@/server/queries/aptitude");
  adminQueries: typeof import("@/server/queries/admin-aptitude-quizzes");
  results: typeof import("@/server/queries/admin-aptitude-quiz-results");
  route: typeof import("@/app/api/admin/aptitude/quizzes/[quizId]/results/route");
  sweep: typeof import("@recx/db/aptitude-quiz");
  scope: typeof import("@/lib/auth/scope");
  support: typeof import("./support/admin-db");
};

type Who = "super" | "admin" | "stuA" | "stuB" | "outsider";
type Settings = Parameters<M["admin"]["updateAptitudeQuiz"]>[0]["settings"];
const MINUTE = 60_000;
/** This suite's own topic: nothing else in the tests hides or practises it. */
const TOPIC = "CALENDARS_CLOCKS" as const;

describe.skipIf(!ENABLED)("aptitude quizzes, against recx_test", () => {
  const tag = `aq${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  let m: M;
  let u: Record<Who, import("./support/admin-db").TestUser>;
  const questionIds: string[] = [];
  const quizIds: string[] = [];

  const as = async (who: Who) => {
    state.user = await m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  };
  const student = (who: Who) => m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  const audited = (action: string, entityId: string) => state.audits.filter((a) => a.action === action && a.entityId === entityId);
  function ok<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
    if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
    return result.data;
  }
  function refused(result: { ok: boolean; error?: string }): string {
    if (result.ok) throw new Error("expected a refusal");
    return result.error ?? "";
  }

  /** A published question whose right option is always the text "right". */
  async function question(over: { quizOnly?: boolean; status?: "PUBLISHED" | "DRAFT"; numeric?: number } = {}): Promise<string> {
    const n = questionIds.length;
    const row = await m.db.aptitudeQuestion.create({
      data: {
        displayCode: `APT-${Date.now()}${String(n).padStart(3, "0")}`,
        area: "QUANTITATIVE",
        topic: TOPIC,
        kind: over.numeric === undefined ? "SINGLE_CHOICE" : "NUMERIC_ENTRY",
        difficulty: "MEDIUM",
        status: over.status ?? "PUBLISHED",
        ...(over.status === "DRAFT" ? {} : { publishedAt: new Date() }),
        stem: `${tag} question ${n}`,
        options: over.numeric === undefined ? ["wrong a", "right", "wrong b", "wrong c"] : [],
        correctOptionIndexes: over.numeric === undefined ? [1] : [],
        ...(over.numeric === undefined ? {} : { numericAnswer: over.numeric, numericTolerance: 0 }),
        explanation: `${tag} working ${n}: the second one is right.`,
        expectedSeconds: 45,
        origin: "FACULTY",
        quizOnly: over.quizOnly ?? false,
        contentHash: createHash("sha256").update(`${tag}-${n}`).digest("hex"),
      },
      select: { id: true },
    });
    questionIds.push(row.id);
    return row.id;
  }

  const settings = (over: Partial<Settings> = {}): Settings => ({
    title: `${tag} quiz`,
    instructions: "",
    opensAt: null,
    closesAt: null,
    timeLimitMinutes: null,
    maxAttempts: 1,
    passPercent: 50,
    marksPerCorrect: 2,
    negativePercent: 50,
    shuffleQuestions: true,
    shuffleOptions: true,
    showMarks: "AFTER_SUBMIT",
    showAnswers: "AFTER_SUBMIT",
    restricted: false,
    maxLeaves: null,
    accessCode: null,
    ...over,
  });

  /** A quiz for CSE 2027, published unless told otherwise. */
  async function makeQuiz(questions: readonly string[], over: Partial<Settings> = {}, publish = true): Promise<string> {
    await as("admin");
    const { id } = ok(await m.admin.createAptitudeQuiz({ title: `${tag} quiz` }));
    quizIds.push(id);
    ok(await m.admin.updateAptitudeQuiz({ quizId: id, settings: settings(over) }));
    if (questions.length > 0) expect(ok(await m.admin.addQuestionsToAptitudeQuiz({ quizId: id, questionIds: [...questions] })).done).toBe(questions.length);
    ok(await m.admin.setAptitudeQuizAudience({ quizId: id, everyone: false, cohortIds: [], classes: [{ batchYear: "2027", departmentCode: "CSE", section: null }] as never }));
    if (publish) ok(await m.admin.setAptitudeQuizStatus({ quizId: id, status: "PUBLISHED" }));
    return id;
  }

  /** Answer by option text, as the student sees their own shuffled paper. */
  async function answers(who: Who, quizId: string, pick: (i: number) => "right" | "wrong a" | null) {
    const page = await m.quiz.quizPageFor(await student(who), quizId, new Date());
    if (!page?.running) throw new Error("no running attempt");
    return Object.fromEntries(
      page.running.questions.map((q, i) => {
        const want = pick(i);
        return [q.id, { picks: want === null ? [] : [q.options.indexOf(want)], number: null, marked: false }] as const;
      }),
    );
  }

  beforeAll(async () => {
    m = {
      db: (await import("@/lib/db")).db,
      admin: await import("@/server/actions/admin-aptitude-quizzes"),
      actions: await import("@/server/actions/aptitude-quiz"),
      quiz: await import("@/lib/aptitude/quiz"),
      review: await import("@/lib/aptitude/quiz-review"),
      practice: await import("@/lib/aptitude/practice"),
      queries: await import("@/server/queries/aptitude"),
      adminQueries: await import("@/server/queries/admin-aptitude-quizzes"),
      results: await import("@/server/queries/admin-aptitude-quiz-results"),
      route: await import("@/app/api/admin/aptitude/quizzes/[quizId]/results/route"),
      sweep: await import("@recx/db/aptitude-quiz"),
      scope: await import("@/lib/auth/scope"),
      support: await import("./support/admin-db"),
    };
    u = await m.support.createUsers(m.db, tag, {
      super: { role: "SUPER_ADMIN" },
      admin: { role: "ADMIN" },
      stuA: { batchYear: 2027, departmentCode: "CSE", section: "A" },
      stuB: { batchYear: 2027, departmentCode: "CSE", section: "B" },
      outsider: { batchYear: 2027, departmentCode: "ECE", section: "A" },
    });
    await m.support.grantScope(m.db, u.admin.id, u.super.id, { departmentCode: "CSE", batchYear: 2027 });
  }, 60_000);

  afterAll(async () => {
    if (!m) return;
    try {
      const raw = (sql: string, ...p: unknown[]) => m.db.$executeRawUnsafe(sql, ...p);
      const users = Object.values(u ?? {}).map((x) => x.id);
      await m.db.aptitudeQuizAttempt.deleteMany({ where: { quizId: { in: quizIds } } });
      await m.db.aptitudeQuiz.deleteMany({ where: { createdById: { in: users } } });
      await m.db.aptitudeTopicSetting.deleteMany({ where: { topic: TOPIC } });
      await m.db.aptitudePracticeRecord.deleteMany({ where: { userId: { in: users } } });
      await m.db.aptitudeUserTopicStat.deleteMany({ where: { userId: { in: users } } });
      await m.db.$transaction([
        raw(`ALTER TABLE "public"."XpEvent" DISABLE TRIGGER "XpEvent_append_only"`),
        raw(`DELETE FROM "public"."XpEvent" WHERE "userId" = ANY($1::text[])`, users),
        raw(`ALTER TABLE "public"."XpEvent" ENABLE TRIGGER "XpEvent_append_only"`),
      ]);
      await m.db.$transaction([
        raw(`DELETE FROM "public"."AptitudeQuestionStat" WHERE "questionId" = ANY($1::text[])`, questionIds),
        raw(`ALTER TABLE "public"."AptitudeQuestion" DISABLE TRIGGER "AptitudeQuestion_published_immutable"`),
        raw(`DELETE FROM "public"."AptitudeQuestion" WHERE "id" = ANY($1::text[])`, questionIds),
        raw(`ALTER TABLE "public"."AptitudeQuestion" ENABLE TRIGGER "AptitudeQuestion_published_immutable"`),
      ]);
      await m.support.cleanupAdminRows(m.db, users);
      expect(await m.support.disabledTriggers(m.db)).toEqual([]);
    } finally {
      await m.db.$disconnect();
    }
  }, 90_000);

  it("a student can run none of the staff actions", async () => {
    const q = await question();
    const quizId = await makeQuiz([q]);
    await as("stuA");
    for (const result of [
      await m.admin.createAptitudeQuiz({ title: "mine now" }),
      await m.admin.updateAptitudeQuiz({ quizId, settings: settings() }),
      await m.admin.setAptitudeQuizStatus({ quizId, status: "CLOSED" }),
      await m.admin.deleteAptitudeQuiz({ quizId }),
      await m.admin.duplicateAptitudeQuiz({ quizId }),
      await m.admin.addQuestionsToAptitudeQuiz({ quizId, questionIds: [q] }),
      await m.admin.removeQuestionFromAptitudeQuiz({ quizId, questionId: q }),
      await m.admin.moveAptitudeQuizQuestion({ quizId, questionId: q, by: 1 }),
      await m.admin.resetAptitudeQuizAttempts({ quizId, userId: u.stuA.id, reason: "please and thanks" }),
      await m.admin.setAptitudeQuestionsQuizOnly({ questionIds: [q], quizOnly: true }),
      await m.admin.setAptitudeTopicRules({ topics: [TOPIC], hidden: true }),
    ]) {
      expect(result.ok).toBe(false);
    }
    expect((await m.route.GET(new Request("http://x/"), { params: Promise.resolve({ quizId }) })).status).toBe(403);
  });

  it("only a quiz that can be filled is published, and it must stay fillable", async () => {
    const [live, draft] = [await question(), await question({ status: "DRAFT" })];
    const quizId = await makeQuiz([], {}, false);
    expect(refused(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }))).toMatch(/no questions/);

    expect(ok(await m.admin.addQuestionsToAptitudeQuiz({ quizId, questionIds: [live, draft, live] })).done).toBe(2);
    expect(refused(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }))).toMatch(/not published/);
    ok(await m.admin.removeQuestionFromAptitudeQuiz({ quizId, questionId: draft }));

    // More than the bank can be sure of.
    const { id: drawId } = ok(await m.admin.addAptitudeQuizDraw({ quizId, draw: { area: null, topic: TOPIC, difficulty: "HARD", quizOnlyPool: true, count: 50 } }));
    expect(refused(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }))).toMatch(/can only be sure of/);
    ok(await m.admin.removeAptitudeQuizDraw({ quizId, drawId }));

    ok(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }));
    expect(refused(await m.admin.removeQuestionFromAptitudeQuiz({ quizId, questionId: live }))).toMatch(/has to stay ready/);
    expect(await m.db.aptitudeQuizQuestion.count({ where: { quizId } })).toBe(1);
    expect(audited("aptitude.quiz.published", quizId)).toHaveLength(1);

    ok(await m.admin.updateAptitudeQuiz({ quizId, settings: settings({ closesAt: new Date(Date.now() - MINUTE) }) }));
    ok(await m.admin.setAptitudeQuizStatus({ quizId, status: "CLOSED" }));
    expect(refused(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }))).toMatch(/closing time has passed/);
  });

  it("codes are matched whatever their case, and one that is not there is named", async () => {
    const id = await question();
    const { displayCode } = await m.db.aptitudeQuestion.findUniqueOrThrow({ where: { id }, select: { displayCode: true } });
    const quizId = await makeQuiz([], {}, false);
    const out = ok(await m.admin.addQuestionCodesToAptitudeQuiz({ quizId, codes: `${displayCode.toLowerCase()}, APT-NOPE` }));
    expect(out).toEqual({ done: 1, failed: [{ id: "APT-NOPE", message: "No question has that code." }] });
    expect((await m.adminQueries.getAptitudeQuiz(quizId))?.questions.map((q) => q.id)).toEqual([id]);
  });

  it("only its audience sees it, and only when published", async () => {
    const quizId = await makeQuiz([await question()], {}, false);
    expect(await m.quiz.quizPageFor(await student("stuA"), quizId, new Date())).toBeNull();
    await as("stuA");
    expect((await m.actions.startAptitudeQuiz({ quizId, code: null })).ok).toBe(false);
    await as("admin");
    ok(await m.admin.setAptitudeQuizStatus({ quizId, status: "PUBLISHED" }));

    const cards = async (who: Who) => (await m.quiz.quizCardsFor(await student(who), new Date())).map((c) => c.id);
    expect(await cards("stuA")).toContain(quizId);
    expect(await cards("outsider")).not.toContain(quizId);
    expect(await m.quiz.quizPageFor(await student("outsider"), quizId, new Date())).toBeNull();
    await as("outsider");
    expect((await m.actions.startAptitudeQuiz({ quizId, code: null })).ok).toBe(false);
    await as("admin");
    expect((await m.actions.startAptitudeQuiz({ quizId, code: null })).ok).toBe(false);
  });

  it("takes a quiz: code, marks through the shuffled paper, one attempt, and the answers afterwards", async () => {
    const ids = [await question(), await question(), await question(), await question()];
    const quizId = await makeQuiz(ids, { accessCode: "room42" });
    await as("stuA");
    expect((await m.actions.startAptitudeQuiz({ quizId, code: null })).ok).toBe(false);
    expect((await m.actions.startAptitudeQuiz({ quizId, code: "WRONG1" })).ok).toBe(false);
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: " ROOM42 " }));
    // A second start is the same attempt.
    expect(ok(await m.actions.startAptitudeQuiz({ quizId, code: "ROOM42" })).attemptId).toBe(attemptId);

    // The page a student is given holds neither the key nor the working.
    const page = JSON.stringify(await m.quiz.quizPageFor(await student("stuA"), quizId, new Date()));
    expect(page).not.toContain(`${tag} working`);
    expect(page).not.toMatch(/correctOption|numericAnswer|ROOM42/);
    expect((await m.review.quizReviewFor(u.stuA.id, attemptId, new Date())) ?? null).toBeNull();

    // Two right, one wrong, one blank: 2 + 2 - 1 of 8.
    const responses = await answers("stuA", quizId, (i) => (i < 2 ? "right" : i === 2 ? "wrong a" : null));
    expect(ok(await m.actions.saveAptitudeQuizAnswers({ attemptId, responses })).state).toBe("saved");
    await as("stuB");
    expect((await m.actions.submitAptitudeQuiz({ attemptId, responses })).ok).toBe(false);
    await as("stuA");
    ok(await m.actions.submitAptitudeQuiz({ attemptId, responses }));
    expect((await m.actions.submitAptitudeQuiz({ attemptId, responses })).ok).toBe(false);
    expect(ok(await m.actions.saveAptitudeQuizAnswers({ attemptId, responses })).state).toBe("finished");

    const row = await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(row).toMatchObject({ score: 3, maxScore: 8, percent: 37.5, correctCount: 2, wrongCount: 1, unansweredCount: 1, ending: "STUDENT" });
    expect((await m.actions.startAptitudeQuiz({ quizId, code: "ROOM42" })).ok).toBe(false);

    const review = await m.review.quizReviewFor(u.stuA.id, attemptId, new Date());
    if (!review?.shown) throw new Error("expected the answers");
    expect(review.questions).toHaveLength(4);
    expect(review.questions.every((q) => q.options.find((o) => o.correct)?.text === "right")).toBe(true);
    expect(await m.review.quizReviewFor(u.stuB.id, attemptId, new Date())).toBeNull();
  });

  it("marks and answers wait until the quiz says", async () => {
    const quizId = await makeQuiz([await question()], { showMarks: "AFTER_CLOSE", showAnswers: "AFTER_CLOSE" });
    await as("stuA");
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    ok(await m.actions.submitAptitudeQuiz({ attemptId, responses: await answers("stuA", quizId, () => "right") }));
    const before = await m.quiz.quizPageFor(await student("stuA"), quizId, new Date());
    expect(before?.finished[0]?.marks).toBeNull();
    expect(before?.answersWait).toMatch(/once the quiz has closed/);
    expect(await m.review.quizReviewFor(u.stuA.id, attemptId, new Date())).toMatchObject({ shown: false });
    await as("admin");
    ok(await m.admin.setAptitudeQuizStatus({ quizId, status: "CLOSED" }));
    const later = new Date(Date.now() + MINUTE);
    expect((await m.quiz.quizPageFor(await student("stuA"), quizId, later))?.finished[0]?.marks?.percent).toBe(100);
    expect(await m.review.quizReviewFor(u.stuA.id, attemptId, later)).toMatchObject({ shown: true });
  });

  it("once somebody has started, questions and marks are fixed; the rest is not", async () => {
    const [a, b] = [await question(), await question()];
    const quizId = await makeQuiz([a]);
    await as("stuA");
    ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    await as("admin");
    for (const result of [
      await m.admin.addQuestionsToAptitudeQuiz({ quizId, questionIds: [b] }),
      await m.admin.removeQuestionFromAptitudeQuiz({ quizId, questionId: a }),
      await m.admin.moveAptitudeQuizQuestion({ quizId, questionId: a, by: 1 }),
      await m.admin.addAptitudeQuizDraw({ quizId, draw: { area: null, topic: TOPIC, difficulty: null, quizOnlyPool: false, count: 1 } }),
      await m.admin.updateAptitudeQuiz({ quizId, settings: settings({ marksPerCorrect: 5 }) }),
      await m.admin.setAptitudeQuizStatus({ quizId, status: "DRAFT" }),
      await m.admin.deleteAptitudeQuiz({ quizId }),
    ]) {
      expect(refused(result)).toMatch(/already started|have attempts/);
    }
    ok(await m.admin.updateAptitudeQuiz({ quizId, settings: settings({ title: `${tag} renamed`, maxAttempts: 2, restricted: true }) }));

    const { id: copy } = ok(await m.admin.duplicateAptitudeQuiz({ quizId }));
    quizIds.push(copy);
    expect(await m.adminQueries.getAptitudeQuiz(copy)).toMatchObject({
      title: `${tag} renamed (copy)`,
      status: "DRAFT",
      restricted: true,
      attempts: 0,
      size: 1,
      audience: { everyone: false },
    });
    ok(await m.admin.addQuestionsToAptitudeQuiz({ quizId: copy, questionIds: [b] }));
    ok(await m.admin.moveAptitudeQuizQuestion({ quizId: copy, questionId: b, by: -1 }));
    expect((await m.adminQueries.getAptitudeQuiz(copy))?.questions.map((q) => q.id)).toEqual([b, a]);
    ok(await m.admin.deleteAptitudeQuiz({ quizId: copy }));
  });

  it("counts leaving a restricted quiz, and hands it in only past the limit", async () => {
    const q = await question();
    const quizId = await makeQuiz([q], { restricted: true, maxLeaves: 1 });
    await as("stuA");
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    ok(await m.actions.saveAptitudeQuizAnswers({ attemptId, responses: await answers("stuA", quizId, () => "right") }));
    expect(ok(await m.actions.reportAptitudeQuizLeave({ attemptId }))).toEqual({ leaves: 1, finished: false });
    expect(ok(await m.actions.reportAptitudeQuizLeave({ attemptId }))).toEqual({ leaves: 2, finished: true });
    // What was answered is marked in full, and nothing else is written about it.
    expect(await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } })).toMatchObject({ ending: "LEFT_WINDOW", percent: 100, leaves: 2 });

    // Not restricted: never counted.
    const open = await makeQuiz([q]);
    await as("stuA");
    const plain = ok(await m.actions.startAptitudeQuiz({ quizId: open, code: null })).attemptId;
    expect(ok(await m.actions.reportAptitudeQuizLeave({ attemptId: plain }))).toEqual({ leaves: 0, finished: false });
  });

  it("never counts a student whose approved accommodation excuses leaving", async () => {
    const now = new Date();
    const asked = await m.db.accommodation.create({
      data: {
        userId: u.stuB.id,
        kinds: ["SCREEN_READER"],
        exemptSignals: ["FOCUS_LOSS"],
        reason: "Screen reader moves focus.",
        validUntil: new Date(now.getTime() + 60 * MINUTE),
        requestedById: u.admin.id,
      },
      select: { id: true },
    });
    // Dated a little ahead: the request is dated by the database, whose clock may be.
    const decidedAt = new Date(Date.now() + 1_000);
    await m.db.accommodation.update({
      where: { id: asked.id },
      data: { status: "APPROVED", approvedBySuperAdminId: u.super.id, grantedAt: decidedAt, decidedById: u.super.id, decidedAt },
    });
    const quizId = await makeQuiz([await question()], { restricted: true, maxLeaves: 1 });
    await as("stuB");
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    for (let i = 0; i < 3; i += 1) {
      expect(ok(await m.actions.reportAptitudeQuizLeave({ attemptId }))).toEqual({ leaves: 0, finished: false });
    }
    expect((await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } })).submittedAt).toBeNull();
  });

  it("the sweep hands in what ran out with the answers saved, and leaves the rest alone", async () => {
    const quizId = await makeQuiz([await question()], { timeLimitMinutes: 10 });
    await as("stuA");
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    ok(await m.actions.saveAptitudeQuizAnswers({ attemptId, responses: await answers("stuA", quizId, () => "right") }));
    const start = (await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } })).startedAt.getTime();
    await m.sweep.closeDueAptitudeQuizAttempts(m.db, { now: new Date(start + 9 * MINUTE), limit: 200 });
    expect((await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } })).submittedAt).toBeNull();
    expect(await m.sweep.closeDueAptitudeQuizAttempts(m.db, { now: new Date(start + 15 * MINUTE), limit: 200 })).toBeGreaterThanOrEqual(1);
    const row = await m.db.aptitudeQuizAttempt.findUniqueOrThrow({ where: { id: attemptId } });
    expect(row).toMatchObject({ ending: "TIME", percent: 100 });
    // It ended at its own deadline, not when the sweep noticed.
    expect(row.submittedAt?.getTime()).toBe(row.deadlineAt?.getTime());
  });

  it("results are scoped, count who has not started, and can be reset with a reason", async () => {
    const [q1, q2] = [await question(), await question()];
    const quizId = await makeQuiz([q1, q2]);
    ok(await m.admin.setAptitudeQuizAudience({ quizId, everyone: true, cohortIds: [], classes: [] }));
    for (const who of ["stuA", "outsider"] as const) {
      await as(who);
      const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
      ok(await m.actions.submitAptitudeQuiz({ attemptId, responses: await answers(who, quizId, () => "right") }));
    }
    await as("admin");
    const { scope } = await m.scope.requireAdminScopeAction();
    const mine = await m.results.aptitudeQuizResults(scope, quizId, new Date());
    expect(mine?.students.map((s) => s.userId)).toEqual([u.stuA.id]);
    expect(mine?.summary).toMatchObject({ finished: 1, average: 100, passed: 1, running: 0 });
    expect(mine?.notStarted.shown.map((s) => s.userId)).toContain(u.stuB.id);
    expect(mine?.questions.every((q) => q.shown === 1 && q.correct === 1)).toBe(true);
    const theirs = await m.db.aptitudeQuizAttempt.findFirstOrThrow({ where: { quizId, userId: u.outsider.id } });
    expect(await m.results.aptitudeQuizAttemptForStaff(scope, quizId, theirs.id)).toBeNull();
    const own = await m.results.aptitudeQuizAttemptForStaff(scope, quizId, mine!.students[0]!.best!.attemptId);
    expect(own?.questions).toHaveLength(2);

    const csv = await (await m.route.GET(new Request("http://x/"), { params: Promise.resolve({ quizId }) })).text();
    expect(csv).toContain(u.stuA.collegeId);
    // Times are the college's, like every page.
    expect(csv).toMatch(/ [ap]m IST"/);
    expect(csv).not.toContain(u.outsider.collegeId);
    expect(audited("aptitude.quiz.results_exported", quizId)).toHaveLength(1);

    expect((await m.admin.resetAptitudeQuizAttempts({ quizId, userId: u.outsider.id, reason: "Their laptop died." })).ok).toBe(false);
    expect(ok(await m.admin.resetAptitudeQuizAttempts({ quizId, userId: u.stuA.id, reason: "Their laptop died." })).removed).toBe(1);
    expect(audited("aptitude.quiz.attempts_reset", quizId)[0]).toMatchObject({ targetUserId: u.stuA.id, sensitivity: "SENSITIVE" });
    await as("stuA");
    ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
  });

  it("practice offers new questions first, then wrong ones, and never one it must not show", async () => {
    const [a, b, kept] = [await question(), await question(), await question({ quizOnly: true })];
    // Only this test's questions are practisable for this student: everything else has been answered.
    const others = await m.db.aptitudeQuestion.findMany({ where: { topic: TOPIC, status: "PUBLISHED", id: { notIn: [a, b, kept] } }, select: { id: true } });
    await m.db.aptitudePracticeRecord.createMany({
      data: others.map((o) => ({ userId: u.stuB.id, questionId: o.id, timesAnswered: 1, lastCorrect: true, lastAnsweredAt: new Date() })),
      skipDuplicates: true,
    });
    const next = (over: object = {}) => m.queries.nextPracticeQuestion({ userId: u.stuB.id, topic: TOPIC, ...over });
    const answer = (questionId: string, pick: number) =>
      m.practice.answerPracticeQuestion({ userId: u.stuB.id, questionId, selectedIndexes: [pick], numericValue: null, seenAtMs: Date.now() - 5_000, answeredAtMs: Date.now(), at: new Date() });

    const first = (await next())!.id;
    expect([a, b]).toContain(first);
    const second = first === a ? b : a;
    await answer(first, 0);
    expect((await next())!.id).toBe(second);
    await answer(second, 1);
    // Nothing new is left, so the one they got wrong comes back.
    expect(await next()).toMatchObject({ id: first, metBefore: true });
    expect((await next({ set: "wrong" }))!.id).toBe(first);
    await m.practice.setPracticeSaved(u.stuB.id, second, true);
    expect(await next({ set: "saved" })).toMatchObject({ id: second, saved: true });

    await expect(answer(kept, 1)).rejects.toThrow(/not available/);
    await as("admin");
    ok(await m.admin.setAptitudeQuestionsQuizOnly({ questionIds: [kept], quizOnly: false }));
    expect((await next())!.id).toBe(kept);
    ok(await m.admin.setAptitudeQuestionsQuizOnly({ questionIds: [kept], quizOnly: true }));

    // On a quiz they are taking: practice would hand over its answer.
    const quizId = await makeQuiz([first]);
    await as("stuB");
    const { attemptId } = ok(await m.actions.startAptitudeQuiz({ quizId, code: null }));
    await expect(answer(first, 1)).rejects.toThrow(/not available/);
    ok(await m.actions.submitAptitudeQuiz({ attemptId, responses: null }));
    expect((await answer(first, 1)).correct).toBe(true);

    await as("admin");
    ok(await m.admin.setAptitudeTopicRules({ topics: [TOPIC], restricted: true }));
    expect(await next()).toMatchObject({ restricted: true });
    ok(await m.admin.setAptitudeTopicRules({ topics: [TOPIC], hidden: true }));
    expect(await next()).toBeNull();
    await expect(answer(second, 1)).rejects.toThrow(/not available/);
    expect((await m.queries.topicProgressFor(u.stuB.id)).map((t) => t.topic)).not.toContain(TOPIC);
  });
});

import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Bulk operations on the admin lists, students' submitted code, and the new
 * sheet and contest tools (December 2026), against recx_test.
 *
 * What a bulk action must keep: the single-row rule and audit row for every
 * row, a refused row reported with its reason while the others go through,
 * nothing at all for a student, and AdminScope for anything about students.
 */

const ENABLED = process.env.RECX_DB_TESTS === "1";

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  const objects = new Map<string, Buffer>();
  return {
    user: null as unknown,
    audits: [] as Array<Record<string, unknown>>,
    auditFails: false,
    store: {
      driver: "local" as const,
      put: async (key: string, bytes: Buffer) => void objects.set(key, bytes),
      get: async (key: string) => {
        const bytes = objects.get(key);
        if (!bytes) throw new Error(`missing ${key}`);
        return bytes;
      },
      exists: async (key: string) => objects.has(key),
      stream: async (key: string) => new Blob([new Uint8Array(objects.get(key) ?? Buffer.alloc(0))]).stream(),
    },
  };
});

vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => state.user, destroyAllSessions: async () => undefined }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined, unstable_noStore: () => undefined }));
vi.mock("@/lib/testdata/store", () => ({ getTestDataStore: () => state.store }));
vi.mock("@/lib/judge/queue", () => ({ enqueueJudge: async () => true }));
vi.mock("@/lib/redis", () => ({
  redis: () => ({ publish: async () => 1 }),
  newSubscriber: () => {
    throw new Error("no subscribers in this test");
  },
}));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => null }));
vi.mock("@/lib/audit", () => ({
  audit: async (entry: Record<string, unknown>) => {
    if (state.auditFails) throw new Error("audit is down");
    state.audits.push(entry);
  },
}));

type Who = "super" | "admin" | "stuA" | "stuB" | "outsider";

describe.skipIf(!ENABLED)("bulk admin operations and submitted code (recx_test)", () => {
  const tag = `bk${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const load = async () => ({
    db: (await import("@/lib/db")).db,
    problems: await import("@/server/actions/admin-problems-bulk"),
    retire: await import("@/server/actions/super-problems"),
    bulk: await import("@/server/actions/admin-bulk"),
    contests: await import("@/server/actions/admin-contests"),
    adminContests: await import("@/server/queries/admin-contests"),
    studentContests: await import("@/server/queries/contests"),
    plans: await import("@/server/actions/admin-plans"),
    submissions: await import("@/server/queries/admin-submissions"),
    scope: await import("@/lib/auth/scope"),
    support: await import("./support/admin-db"),
    fixtures: await import("./support/authoring-fixtures"),
  });
  let m: Awaited<ReturnType<typeof load>>;
  let u: Record<Who, import("./support/admin-db").TestUser>;
  const problemIds: string[] = [];
  let live = { id: "", code: "", slug: "", versionId: "" };
  let draftA = "";
  let draftB = "";
  let empty = "";
  const questionIds: string[] = [];

  const as = async (who: Who) => {
    state.user = await m.db.user.findUniqueOrThrow({ where: { id: u[who].id } });
  };
  const audited = (action: string) => state.audits.filter((a) => a.action === action);
  function ok<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
    if (!result.ok) throw new Error(`expected ok, got: ${result.error}`);
    return result.data;
  }

  async function makeProblem(key: string, withDraft: boolean): Promise<string> {
    const { freeDisplayCode } = await import("./support/display-code");
    const problem = await m.db.problem.create({
      data: { slug: `${tag}-${key}`, displayCode: await freeDisplayCode(m.db), title: `${tag} ${key}`, difficulty: "EASY" },
      select: { id: true },
    });
    problemIds.push(problem.id);
    if (withDraft) {
      const v = await m.db.problemVersion.create({
        data: {
          problemId: problem.id,
          revision: 1,
          status: "DRAFT",
          title: `${tag} ${key}`,
          difficulty: "EASY",
          statementMd: "Print the input in upper case.",
          ioMode: "STDIN",
          compareMode: "TOKEN",
          timeLimitMs: 1500,
          memoryLimitKb: 131_072,
          createdById: u.admin.id,
          lastEditedById: u.admin.id,
        },
        select: { id: true },
      });
      await m.db.testCase.createMany({
        data: [0, 1].map((index) => ({ problemVersionId: v.id, index, isSample: index === 0, inputSha256: blobs[index]!, outputSha256: blobs[index]! })),
      });
      await m.db.referenceSolution.create({
        data: { problemVersionId: v.id, language: "cpp20", label: "Model", source: "int main(){}\n", expectedVerdict: "AC" },
      });
    }
    return problem.id;
  }
  const blobs: string[] = [];

  async function submit(userId: string, source: string | null) {
    const config = await m.db.languageConfig.findFirstOrThrow({ where: { key: "cpp20", isCurrent: true }, select: { id: true } });
    const row = await m.db.submission.create({
      data: {
        userId,
        problemId: live.id,
        problemVersionId: live.versionId,
        languageConfigId: config.id,
        language: "cpp20",
        status: "DONE",
        judgeState: "DONE",
        verdict: "WA",
        passedCases: 1,
        totalCases: 2,
        sourceSha256: "0".repeat(64),
        sourceBytes: 20,
        ...(source === null ? {} : { source: { create: { source } } }),
      },
      select: { id: true },
    });
    return row.id;
  }

  beforeAll(async () => {
    m = await load();
    await m.fixtures.enableLanguages(m.db);
    u = await m.support.createUsers(m.db, tag, {
      super: { role: "SUPER_ADMIN" },
      admin: { role: "ADMIN" },
      stuA: { batchYear: 2027, departmentCode: "CSE", section: "A" },
      stuB: { batchYear: 2027, departmentCode: "CSE", section: "A" },
      outsider: { batchYear: 2027, departmentCode: "ECE", section: "A" },
    });
    await m.support.grantScope(m.db, u.admin.id, u.super.id, { departmentCode: "CSE", batchYear: 2027 });
    const { ensureTestBlob } = await import("@/lib/testdata/blobs");
    for (const text of ["a", "b"]) blobs.push((await ensureTestBlob(m.db, state.store, Buffer.from(`${tag} ${text}\n`))).sha256);
    draftA = await makeProblem("one", true);
    draftB = await makeProblem("two", true);
    empty = await makeProblem("empty", false);
  }, 90_000);

  beforeEach(() => {
    state.audits.length = 0;
    state.auditFails = false;
  });

  afterAll(async () => {
    if (!m) return;
    try {
      await m.db.contestRegistration.deleteMany({ where: { contest: { slug: { startsWith: tag } } } });
      await m.db.contest.deleteMany({ where: { slug: { startsWith: tag } } });
      await m.db.studyPlan.deleteMany({ where: { slug: { startsWith: tag } } });
      await m.db.course.deleteMany({ where: { slug: { startsWith: tag } } });
      await m.db.namedCohort.deleteMany({ where: { nameKey: { startsWith: tag } } });
      // A retired question refuses DELETE by trigger: lifted for this suite's own rows, inside one transaction.
      await m.db.$transaction([
        m.db.$executeRawUnsafe(`ALTER TABLE "public"."AptitudeQuestion" DISABLE TRIGGER "AptitudeQuestion_published_immutable"`),
        m.db.$executeRawUnsafe(`DELETE FROM "public"."AptitudeQuestion" WHERE "id" = ANY($1::text[])`, questionIds),
        m.db.$executeRawUnsafe(`ALTER TABLE "public"."AptitudeQuestion" ENABLE TRIGGER "AptitudeQuestion_published_immutable"`),
      ]);
      await m.fixtures.cleanup(m.db, { problemIds, userIds: [], blobShas: blobs });
      await m.support.cleanupAdminRows(m.db, Object.values(u ?? {}).map((x) => x.id));
      expect(await m.support.disabledTriggers(m.db)).toEqual([]);
    } finally {
      await m.db.$disconnect();
    }
  }, 90_000);

  describe("problems", () => {
    it("a student can run none of the bulk actions", async () => {
      await as("stuA");
      const ids = [draftA];
      for (const result of [
        await m.problems.bulkPublishProblems({ problemIds: ids, withoutReview: true, withoutValidation: true, confirm: true }),
        await m.problems.bulkSetProblemLockdown({ problemIds: ids, lockdown: "SEB" }),
        await m.problems.bulkSetProblemVisibility({ problemIds: ids, visibility: "HIDDEN" }),
        await m.problems.bulkChangeProblemTopic({ problemIds: ids, topic: "ARRAYS_HASHING", change: "add" }),
        await m.retire.bulkRetireProblems({ problemIds: ids, reason: "a long enough reason" }),
      ]) {
        expect(result.ok).toBe(false);
      }
      expect((await m.db.problem.findUniqueOrThrow({ where: { id: draftA } })).status).toBe("DRAFT");
    });

    it("publishes every ticked draft without review, and reports the one that cannot be", async () => {
      await as("admin");
      // The confirmation is required.
      expect((await m.problems.bulkPublishProblems({ problemIds: [draftA], withoutReview: true, withoutValidation: true, confirm: false as never })).ok).toBe(false);
      const out = ok(
        await m.problems.bulkPublishProblems({ problemIds: [draftA, empty, draftB, draftA], withoutReview: true, withoutValidation: true, confirm: true }),
      );
      expect(out.done).toBe(2);
      expect(out.failed.map((f) => f.id)).toEqual([empty]);
      const rows = await m.db.problem.findMany({ where: { id: { in: [draftA, draftB] } }, select: { status: true, liveVersionId: true } });
      expect(rows.every((r) => r.status === "PUBLISHED" && r.liveVersionId)).toBe(true);
      const row = await m.db.problem.findUniqueOrThrow({ where: { id: draftA } });
      live = { id: row.id, code: row.displayCode, slug: row.slug, versionId: row.liveVersionId! };
    });

    it("sets how they open, who sees them and their topics, one audited change each", async () => {
      await as("admin");
      const ids = [draftA, draftB];
      for (const lockdown of ["RESTRICTED", "SEB", "RECX", "NONE"] as const) {
        expect(ok(await m.problems.bulkSetProblemLockdown({ problemIds: ids, lockdown }))).toEqual({ done: 2, failed: [] });
        expect(await m.db.problem.count({ where: { id: { in: ids }, lockdown } })).toBe(2);
      }
      state.audits.length = 0;
      expect(ok(await m.problems.bulkSetProblemVisibility({ problemIds: ids, visibility: "HIDDEN" }))).toEqual({ done: 2, failed: [] });
      expect(audited("problem.visibility.changed").map((a) => a.entityId)).toEqual(ids);
      ok(await m.problems.bulkSetProblemVisibility({ problemIds: ids, visibility: "PUBLIC" }));

      expect(ok(await m.problems.bulkChangeProblemTopic({ problemIds: ids, topic: "ARRAYS_HASHING", change: "add" }))).toEqual({ done: 2, failed: [] });
      expect(await m.db.problemTag.count({ where: { problemId: { in: ids }, topic: "ARRAYS_HASHING" } })).toBe(2);
      const last = ok(await m.problems.bulkChangeProblemTopic({ problemIds: ids, topic: "ARRAYS_HASHING", change: "remove" }));
      expect(last.failed.map((f) => f.message)).toEqual(Array(2).fill("It is the problem's only topic. Add another first."));
    });

    it("goes onto a sheet once, and says so the second time", async () => {
      await as("admin");
      const plan = await m.db.studyPlan.create({ data: { slug: `${tag}-sheet`, kind: "SHEET", title: `${tag} sheet`, description: "For the test." }, select: { id: true } });
      const section = await m.db.studyPlanSection.create({ data: { planId: plan.id, title: "One", sortOrder: 0 }, select: { id: true } });
      const target = { problemIds: [draftA, draftB, empty], planId: plan.id, sectionId: section.id };
      const first = ok(await m.problems.bulkAddProblemsToPlan(target));
      expect(first.done).toBe(2);
      expect(first.failed.map((f) => f.id)).toEqual([empty]);
      expect(ok(await m.problems.bulkAddProblemsToPlan(target)).done).toBe(0);
    });
  });

  describe("sheets", () => {
    it("a duplicate has the sections and problems, unpublished and with nobody on it; both publish together", async () => {
      await as("admin");
      const source = await m.db.studyPlan.findUniqueOrThrow({ where: { slug: `${tag}-sheet` } });
      const copy = ok(await m.plans.duplicateStudyPlan({ planId: source.id, title: `${tag} copy` }));
      const row = await m.db.studyPlan.findUniqueOrThrow({
        where: { id: copy.id },
        include: { sections: true, items: true, _count: { select: { enrollments: true } } },
      });
      expect(row).toMatchObject({ published: false, seedManaged: false, itemsTotal: 2, _count: { enrollments: 0 } });
      expect(row.sections.map((s) => s.title)).toEqual(["One"]);
      expect(row.items.map((i) => i.problemId).sort()).toEqual([draftA, draftB].sort());

      expect(ok(await m.bulk.bulkSetPlansPublished({ planIds: [source.id, copy.id, "missing"], published: true }))).toMatchObject({
        done: 2,
        failed: [{ id: "missing" }],
      });
      await as("stuA");
      expect((await m.bulk.bulkSetPlansPublished({ planIds: [copy.id], published: false })).ok).toBe(false);
      expect((await m.plans.duplicateStudyPlan({ planId: source.id, title: `${tag} no` })).ok).toBe(false);
    });
  });

  describe("students", () => {
    it("are enrolled and grouped together, only the ones in scope", async () => {
      const all = [u.stuA.id, u.outsider.id, u.stuB.id];
      await as("admin");
      const course = await m.db.course.create({ data: { slug: `${tag}-course`, title: `${tag} course`, createdById: u.admin.id }, select: { id: true } });
      const enrolled = ok(await m.bulk.bulkEnrollInCourse({ userIds: all, courseId: course.id }));
      expect(enrolled).toMatchObject({ done: 2, failed: [{ id: u.outsider.id }] });
      const on = await m.db.courseEnrollment.findMany({ where: { courseId: course.id }, select: { userId: true } });
      expect(on.map((e) => e.userId).sort()).toEqual([u.stuA.id, u.stuB.id].sort());

      const plan = await m.db.studyPlan.findUniqueOrThrow({ where: { slug: `${tag}-sheet` } });
      // Students enrol themselves on this one, so staff cannot.
      expect(ok(await m.bulk.bulkEnrollInPlan({ userIds: all, planId: plan.id })).done).toBe(0);
      await m.db.studyPlan.update({ where: { id: plan.id }, data: { enrollmentMode: "STAFF" } });
      expect(ok(await m.bulk.bulkEnrollInPlan({ userIds: all, planId: plan.id }))).toMatchObject({ done: 2, failed: [{ id: u.outsider.id }] });

      const cohort = await m.db.namedCohort.create({ data: { name: `${tag} cohort`, nameKey: `${tag} cohort`, createdById: u.admin.id }, select: { id: true } });
      expect(ok(await m.bulk.bulkAddToCohort({ userIds: all, cohortId: cohort.id }))).toMatchObject({ done: 2, failed: [{ id: u.outsider.id }] });
      expect(ok(await m.bulk.bulkRemoveFromCohort({ userIds: all, cohortId: cohort.id }))).toMatchObject({ done: 2, failed: [{ id: u.outsider.id }] });
      expect(await m.db.namedCohortMember.count({ where: { cohortId: cohort.id } })).toBe(0);

      expect(ok(await m.bulk.bulkSignOutStudents({ userIds: all, reason: "end of the lab" }))).toMatchObject({ done: 2, failed: [{ id: u.outsider.id }] });

      await as("stuA");
      expect((await m.bulk.bulkEnrollInCourse({ userIds: [u.stuA.id], courseId: course.id })).ok).toBe(false);
      expect((await m.bulk.bulkSignOutStudents({ userIds: [u.stuB.id], reason: "not allowed" })).ok).toBe(false);
    });
  });

  describe("submitted code", () => {
    it("lists and opens only submissions of students in scope, and the list never carries code", async () => {
      const mine = await submit(u.stuA.id, "int main() { return 1; }\n");
      const theirs = await submit(u.outsider.id, "int main() { return 2; }\n");
      const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
      const filters = m.submissions.parseSubmissionFilters({ problem: live.code, verdict: "WA", language: "nonsense", page: "x" });
      expect(filters.language).toBeUndefined();
      const list = await m.submissions.listStudentSubmissions(scope, filters);
      expect(list.rows.map((r) => r.id)).toEqual([mine]);
      expect(JSON.stringify(list)).not.toContain("int main");
      expect(state.audits).toEqual([]);

      expect(await m.submissions.getStudentSubmission(u.admin.id, scope, theirs)).toBeNull();
      expect(state.audits).toEqual([]);

      const opened = await m.submissions.getStudentSubmission(u.admin.id, scope, mine);
      expect(opened!.source).toBe("int main() { return 1; }\n");
      expect(opened!.attempts.map((a) => a.id)).toEqual([mine]);
      expect(audited("submission.source.read")).toEqual([
        expect.objectContaining({ actorId: u.admin.id, targetUserId: u.stuA.id, entityId: mine, sensitivity: "SENSITIVE" }),
      ]);

      const all = await m.scope.loadStudentScope({ id: u.super.id, role: "SUPER_ADMIN" });
      expect((await m.submissions.getStudentSubmission(u.super.id, all, theirs))!.source).toBe("int main() { return 2; }\n");
    });

    it("no audit row, no code", async () => {
      const id = await submit(u.stuA.id, "secret\n");
      const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
      state.auditFails = true;
      await expect(m.submissions.getStudentSubmission(u.admin.id, scope, id)).rejects.toThrow("audit is down");
    });

    it("says when the code is no longer kept", async () => {
      const id = await submit(u.stuB.id, null);
      const scope = await m.scope.loadStudentScope({ id: u.admin.id, role: "ADMIN" });
      expect((await m.submissions.getStudentSubmission(u.admin.id, scope, id))!.source).toBeNull();
    });
  });

  describe("contests", () => {
    const HOUR = 60 * 60 * 1000;
    const values = (over: Record<string, unknown> = {}) => ({
      slug: `${tag}-round`,
      title: "Round one",
      rules: "Answer them.",
      kind: "ICPC" as const,
      startsAt: new Date(Date.now() + 2 * HOUR).toISOString(),
      endsAt: new Date(Date.now() + 4 * HOUR).toISOString(),
      freezeMinutes: "30",
      isRated: false,
      visibility: "COHORT" as const,
      audienceBatchYear: "2027",
      audienceDepartmentCode: "CSE",
      ...over,
    });

    it("a draft can be edited, copied with its problems, and deleted; a published one only copied", async () => {
      await as("admin");
      const id = ok(await m.contests.createContest(values())).id;
      ok(await m.contests.addContestProblem({ contestId: id, problemSlug: live.slug, index: "A", points: "1" }));
      ok(await m.contests.updateContest({ contestId: id, contest: values({ title: "Round 1", freezeMinutes: "0" }) }));
      expect(await m.db.contest.findUniqueOrThrow({ where: { id } })).toMatchObject({ title: "Round 1", freezeMinutes: 0, status: "DRAFT" });
      // An ADMIN cannot turn it into a college-wide one.
      expect((await m.contests.updateContest({ contestId: id, contest: values({ visibility: "PUBLIC" }) })).ok).toBe(false);

      const copy = ok(await m.contests.duplicateContest({ contestId: id })).id;
      const row = await m.db.contest.findUniqueOrThrow({ where: { id: copy }, include: { problems: true } });
      expect(row).toMatchObject({ status: "DRAFT", title: "Copy of Round 1", createdById: u.admin.id });
      expect(row.problems.map((p) => [p.index, p.problemVersionId])).toEqual([["A", live.versionId]]);

      const out = ok(await m.bulk.bulkPublishContests({ contestIds: [id, "missing"] }));
      expect(out).toMatchObject({ done: 1, failed: [{ id: "missing" }] });
      expect((await m.contests.updateContest({ contestId: id, contest: values() })).ok).toBe(false);
      expect((await m.contests.deleteDraftContest({ contestId: id })).ok).toBe(false);

      await as("stuA");
      expect((await m.contests.deleteDraftContest({ contestId: copy })).ok).toBe(false);
      expect((await m.contests.duplicateContest({ contestId: copy })).ok).toBe(false);
      await as("admin");
      ok(await m.contests.deleteDraftContest({ contestId: copy }));
      expect(await m.db.contest.count({ where: { id: copy } })).toBe(0);
    });

    describe("closing and archiving", () => {
      let n = 0;
      const contest = (from: number, to: number, over: Record<string, unknown> = {}) =>
        m.db.contest.create({
          data: {
            slug: `${tag}-close-${++n}`,
            title: `Closing ${n}`,
            rules: "x",
            kind: "ICPC",
            status: "PUBLISHED",
            visibility: "COHORT",
            audienceBatchYear: 2027,
            startsAt: new Date(Date.now() + from * HOUR),
            endsAt: new Date(Date.now() + to * HOUR),
            freezeMinutes: 0,
            createdById: u.admin.id,
            ...over,
          },
        });
      const row = (id: string) => m.db.contest.findUniqueOrThrow({ where: { id } });
      const student = (who: "stuA" | "stuB") => ({ id: u[who].id, role: "STUDENT", batchYear: 2027, departmentCode: "CSE" });

      it("ends a running contest now, once, and says what was announced", async () => {
        await as("admin");
        // Three hours with a 90-minute freeze: one hour in, the freeze no longer fits.
        const c = await contest(-1, 2, { freezeMinutes: 90 });
        const before = Date.now();
        expect(ok(await m.contests.closeContest({ contestId: c.id }))).toEqual({ slug: c.slug, cancelled: false });
        const after = await row(c.id);
        expect(after.status).toBe("PUBLISHED");
        expect(after.endsAt).toEqual(after.closedAt);
        expect(after.endsAt.getTime()).toBeGreaterThanOrEqual(before);
        expect(after.freezeMinutes).toBe(0);
        expect(state.audits.at(-1)).toMatchObject({
          action: "contest.closed",
          entityId: c.id,
          metadata: { cancelled: "false", announcedEnd: c.endsAt.toISOString() },
        });
        expect((await m.contests.closeContest({ contestId: c.id })).ok).toBe(false);
      });

      it("calls off one that has not started, which students then never see", async () => {
        const c = await contest(1, 3);
        expect((await m.studentContests.listContests(student("stuA"))).map((r) => r.id)).toContain(c.id);
        await as("admin");
        expect(ok(await m.contests.closeContest({ contestId: c.id })).cancelled).toBe(true);
        expect(await row(c.id)).toMatchObject({ status: "CANCELLED", endsAt: c.endsAt });
        expect((await m.studentContests.listContests(student("stuA"))).map((r) => r.id)).not.toContain(c.id);
        expect(await m.studentContests.getContest(c.slug, student("stuA"))).toBeNull();
      });

      it("refuses a draft, a finished one, a student, and an admin on a college-wide one", async () => {
        await as("admin");
        const draft = await contest(-1, 1, { status: "DRAFT" });
        const over = await contest(-3, -1);
        const wide = await contest(-1, 1, { visibility: "PUBLIC", audienceBatchYear: null });
        for (const c of [draft, over, wide]) expect((await m.contests.closeContest({ contestId: c.id })).ok).toBe(false);
        expect((await m.contests.setContestArchived({ contestId: draft.id, archived: true })).ok).toBe(false);
        expect((await m.contests.setContestArchived({ contestId: wide.id, archived: true })).ok).toBe(false);
        await as("super");
        ok(await m.contests.closeContest({ contestId: wide.id }));
        await as("stuA");
        const running = await contest(-1, 1);
        expect((await m.contests.closeContest({ contestId: running.id })).ok).toBe(false);
        expect((await m.contests.setContestArchived({ contestId: over.id, archived: true })).ok).toBe(false);
        expect(await row(running.id)).toMatchObject({ closedAt: null, endsAt: running.endsAt });
      });

      it("archives what is over: off both lists, still open to whoever entered it", async () => {
        const c = await contest(-3, -1);
        await m.db.contestRegistration.create({ data: { contestId: c.id, userId: u.stuA.id, kind: "UNRATED" } });
        await as("admin");
        ok(await m.contests.setContestArchived({ contestId: c.id, archived: true }));
        expect((await m.contests.setContestArchived({ contestId: c.id, archived: true })).ok).toBe(false);

        const adminIds = async (archived: boolean) => (await m.adminContests.listAdminContests(archived)).map((r) => r.id);
        expect(await adminIds(false)).not.toContain(c.id);
        expect(await adminIds(true)).toContain(c.id);
        for (const who of ["stuA", "stuB"] as const) {
          expect((await m.studentContests.listContests(student(who))).map((r) => r.id)).not.toContain(c.id);
        }
        expect((await m.studentContests.getContest(c.slug, student("stuA")))?.id).toBe(c.id);
        expect((await m.studentContests.getStandings(c.slug, student("stuA")))?.contestId).toBe(c.id);
        expect(await m.studentContests.getContest(c.slug, student("stuB"))).toBeNull();
        expect(await m.studentContests.getStandings(c.slug, student("stuB"))).toBeNull();

        ok(await m.contests.setContestArchived({ contestId: c.id, archived: false }));
        expect(await adminIds(false)).toContain(c.id);
        expect((await m.studentContests.listContests(student("stuB"))).map((r) => r.id)).toContain(c.id);
      });

      it("does several at once and reports the ones it could not", async () => {
        const running = await contest(-1, 1);
        const over = await contest(-3, -1);
        await as("admin");
        expect(ok(await m.bulk.bulkSetContestsArchived({ contestIds: [running.id, over.id], archived: true }))).toMatchObject({
          done: 1,
          failed: [{ id: running.id }],
        });
        expect(ok(await m.bulk.bulkCloseContests({ contestIds: [running.id, over.id] }))).toMatchObject({
          done: 1,
          failed: [{ id: over.id }],
        });
      });
    });

    it("a copy of a past contest starts tomorrow, as long as the original", async () => {
      await as("admin");
      const now = Date.now();
      const past = await m.db.contest.create({
        data: {
          slug: `${tag}-past`,
          title: "Past",
          rules: "x",
          kind: "ICPC",
          status: "DRAFT",
          visibility: "COHORT",
          audienceBatchYear: 2027,
          startsAt: new Date(now - 48 * HOUR),
          endsAt: new Date(now - 45 * HOUR),
          freezeMinutes: 0,
          createdById: u.admin.id,
        },
        select: { id: true },
      });
      const copy = await m.db.contest.findUniqueOrThrow({ where: { id: ok(await m.contests.duplicateContest({ contestId: past.id })).id } });
      expect(copy.startsAt.getTime()).toBeGreaterThan(now + 23 * HOUR);
      expect(copy.endsAt.getTime() - copy.startsAt.getTime()).toBe(3 * HOUR);
    });
  });

  describe("aptitude drafts", () => {
    it("go for review and are retired together, with a reason", async () => {
      for (const n of [1, 2]) {
        const q = await m.db.aptitudeQuestion.create({
          data: {
            displayCode: `APT-${Math.floor(Math.random() * 9_000_000) + 1_000_000}${n}`,
            area: "QUANTITATIVE",
            topic: "PERCENTAGES",
            kind: "SINGLE_CHOICE",
            difficulty: "EASY",
            stem: "What is 10% of 250?",
            options: ["25", "20"],
            correctOptionIndexes: [0],
            explanation: "Ten percent is one tenth.",
            expectedSeconds: 45,
            origin: "FACULTY",
            contentHash: createHash("sha256").update(`${tag}-${n}`).digest("hex"),
          },
          select: { id: true },
        });
        questionIds.push(q.id);
      }
      await as("admin");
      expect(ok(await m.bulk.bulkSubmitAptitudeQuestions({ questionIds }))).toEqual({ done: 2, failed: [] });
      expect(ok(await m.bulk.bulkSubmitAptitudeQuestions({ questionIds })).done).toBe(0);
      expect((await m.bulk.bulkRetireAptitudeQuestions({ questionIds, reason: "short" })).ok).toBe(false);
      expect(ok(await m.bulk.bulkRetireAptitudeQuestions({ questionIds, reason: "Written only for this test." }))).toEqual({ done: 2, failed: [] });
    });
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Hiding a reported question against recx_test (December 2026).
 *
 * A report about a question could be upheld and the question stayed exactly
 * where it was. What matters here is what leaves the server afterwards: the
 * notice and nothing the asker or a replier wrote, for every reader.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";

vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
});

const run = Date.now().toString(36);
const SECRET = `zebra-${run}`;
const REASON = "Names another student in the question.";

describe.skipIf(!ENABLED)("hiding a question", () => {
  let db: (typeof import("@/lib/db"))["db"];
  let moderation: typeof import("@/lib/discussion/moderation");
  let posts: typeof import("@/lib/discussion/posts");
  let queries: typeof import("@/server/queries/discussion");
  const ids = { asker: "", reader: "", mentor: "", problem: "", doubt: "", reply: "", report: "" };

  const panelFor = async (userId: string, role: "STUDENT" | "TA_MENTOR") => {
    const panel = await queries.loadDiscussionPanel({ id: userId, role }, ids.problem, "PRACTICE");
    if (!panel) throw new Error("no panel");
    return panel;
  };

  beforeAll(async () => {
    ({ db } = await import("@/lib/db"));
    moderation = await import("@/lib/discussion/moderation");
    posts = await import("@/lib/discussion/posts");
    queries = await import("@/server/queries/discussion");
    for (const key of ["asker", "reader", "mentor"] as const) {
      const user = await db.user.create({
        data: {
          collegeId: `HIDE${run}${key}`.toUpperCase(),
          email: `hide-${run}-${key}@example.test`,
          firstName: "Hide",
          lastName: key,
          handle: `hide-${run}-${key}`,
          role: key === "mentor" ? "TA_MENTOR" : "STUDENT",
        },
        select: { id: true },
      });
      ids[key] = user.id;
    }
    const problem = await db.problem.create({
      data: { slug: `hide-${run}`, displayCode: `HIDE-${run}`, title: "A problem", difficulty: "EASY" },
      select: { id: true },
    });
    ids.problem = problem.id;
    const version = await db.problemVersion.create({
      data: { problemId: problem.id, revision: 1, title: "A problem", statementMd: "x", difficulty: "EASY", ioMode: "STDIN", compareMode: "TOKEN", scoringMode: "ICPC", stopOnFirstFailure: true, timeLimitMs: 2000 } as never,
      select: { id: true },
    });
    await db.problem.update({ where: { id: problem.id }, data: { status: "PUBLISHED", liveVersionId: version.id } });
    const doubt = await db.doubtThread.create({
      data: { problemId: problem.id, authorId: ids.asker, title: `Why ${SECRET} title?`, bodyMd: `I tried ${SECRET} body and it fails.` },
      select: { id: true },
    });
    ids.doubt = doubt.id;
    const reply = await db.doubtReply.create({
      data: { threadId: doubt.id, authorId: ids.mentor, bodyMd: `Because ${SECRET} reply.`, byMentor: true },
      select: { id: true },
    });
    ids.reply = reply.id;
    const report = await posts.reportContentFor({ id: ids.reader }, { doubtId: doubt.id, reason: "ABUSE", detail: "It names a classmate." });
    ids.report = report.id;
  }, 60_000);

  afterAll(async () => {
    if (!db) return;
    const users = [ids.asker, ids.reader, ids.mentor];
    await db.contentReport.deleteMany({ where: { reporterId: { in: users } } });
    await db.doubtThread.deleteMany({ where: { problemId: ids.problem } });
    await db.problem.update({ where: { id: ids.problem }, data: { status: "DRAFT", liveVersionId: null } });
    await db.problemVersion.deleteMany({ where: { problemId: ids.problem } });
    await db.problem.deleteMany({ where: { id: ids.problem } });
    await db.user.deleteMany({ where: { id: { in: users } } });
  }, 60_000);

  it("still offers it after the report is closed, which hides nothing by itself", async () => {
    const before = await moderationRow();
    expect(before.open?.target).toMatchObject({ kind: "doubt", id: ids.doubt, hidden: false });
    expect(before.still).toBeUndefined();

    await moderation.resolveReportAs(ids.mentor, { reportId: ids.report, upheld: true, resolution: "It does name somebody." });
    const after = await moderationRow();
    expect(after.open).toBeUndefined();
    expect(after.still?.target).toMatchObject({ kind: "doubt", id: ids.doubt, hidden: false });
    expect(JSON.stringify(await panelFor(ids.reader, "STUDENT"))).toContain(SECRET);
  });

  it("needs a reason, then sends every reader the notice and none of the words", async () => {
    await expect(moderation.hideDoubtAs(ids.mentor, { doubtId: ids.doubt, reason: "no" })).rejects.toThrow();
    await moderation.hideDoubtAs(ids.mentor, { doubtId: ids.doubt, reason: REASON });
    await expect(moderation.hideDoubtAs(ids.mentor, { doubtId: ids.doubt, reason: REASON })).rejects.toThrow(/already hidden/);

    for (const [id, role] of [[ids.asker, "STUDENT"], [ids.reader, "STUDENT"], [ids.mentor, "TA_MENTOR"]] as const) {
      const panel = await panelFor(id, role);
      expect(JSON.stringify(panel)).not.toContain(SECRET);
      expect(panel.doubts[0]).toMatchObject({ title: null, html: null, replies: [], mayReply: false, mine: id === ids.asker });
      expect(panel.doubts[0]!.hidden).toContain(REASON);
    }
    const row = await moderationRow();
    expect(row.still).toBeUndefined();
    expect(row.hidden).toMatchObject({ kind: "doubt", reason: REASON, hiddenBy: "Hide mentor" });
    expect((await queries.loadOpenDoubts(500)).some((d) => d.id === ids.doubt)).toBe(false);
  });

  it("takes no replies and no accepted answer while hidden", async () => {
    for (const user of [{ id: ids.asker, role: "STUDENT" as const }, { id: ids.mentor, role: "TA_MENTOR" as const }]) {
      await expect(posts.replyToDoubtFor(user, { threadId: ids.doubt, bodyMd: "One more thing." }, "PRACTICE")).rejects.toThrow(/hidden this question/);
    }
    await expect(posts.acceptAnswerFor({ id: ids.asker }, { replyId: ids.reply })).rejects.toThrow(/hidden this question/);
  });

  it("comes back whole when shown again", async () => {
    await moderation.unhideDoubtAs(ids.mentor, { doubtId: ids.doubt });
    await expect(moderation.unhideDoubtAs(ids.mentor, { doubtId: ids.doubt })).rejects.toThrow(/not hidden/);
    const [thread] = (await panelFor(ids.asker, "STUDENT")).doubts;
    expect(thread).toMatchObject({ title: `Why ${SECRET} title?`, hidden: null, status: "OPEN", mayReply: true });
    expect(thread!.replies).toHaveLength(1);
    expect((await moderationRow()).hidden).toBeUndefined();
  });

  async function moderationRow() {
    const queue = await queries.loadModerationQueue();
    return {
      open: queue.open.find((r) => r.id === ids.report),
      still: queue.stillShowing.find((r) => r.reportId === ids.report),
      hidden: queue.recentlyHidden.find((r) => r.id === ids.doubt),
    };
  }
});

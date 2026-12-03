import { beforeEach, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@recx/shared";

/**
 * POST /api/exam/[attemptId]/check — "Submit code" inside a sitting.
 *
 * The candidate's request: a button beside Run samples that says whether
 * the answer passes the HIDDEN tests too. The rules that make it safe to
 * offer are the ones asserted here:
 *
 *   - it is a CHECK: the submission names no attempt, so no mark, result
 *     or rejudge (all of which select by `assessmentAttemptId`) can count it;
 *   - it is judged exactly as the hand-in will be: the version the layout
 *     pins, the ASSESSMENT lane, every test;
 *   - it is budgeted, and refused on an output-only question, where a check
 *     would be the mark itself.
 */

const ATTEMPT = "att_1";
const QUESTION = "q_1";
const VERSION = "ver_pinned";
const STARTED = new Date("2026-10-31T10:00:00.000Z");

const h = vi.hoisted(() => ({
  requireActionUser: vi.fn(),
  guard: vi.fn(),
  endAttemptSession: vi.fn(),
  layoutOf: vi.fn(),
  paperLanguages: vi.fn(),
  writeSnapshot: vi.fn(),
  enqueue: vi.fn(),
  version: vi.fn(),
  config: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "session-token" }) }) }));
vi.mock("@/lib/auth/guards", () => ({ requireActionUser: h.requireActionUser }));
vi.mock("@/lib/db", () => ({
  db: {
    session: { findUnique: async () => ({ id: "sess_1" }) },
    problemVersion: { findUnique: h.version },
    languageConfig: { findFirst: h.config },
    submission: { count: h.count, create: h.create, updateMany: h.updateMany },
  },
}));
vi.mock("@/lib/exam/attempt", () => ({ guardAttempt: h.guard, endAttemptSession: h.endAttemptSession }));
vi.mock("@/lib/exam/layout", () => ({ attemptLayoutOf: h.layoutOf }));
vi.mock("@/lib/exam/language", () => ({ languagesOfQuestion: h.paperLanguages }));
vi.mock("@/lib/exam/snapshots", () => ({ writeSnapshot: h.writeSnapshot }));
vi.mock("@/lib/judge/queue", () => ({ enqueueJudge: h.enqueue }));

const { POST } = await import("@/app/api/exam/[attemptId]/check/route");

const call = (body: unknown) =>
  POST(
    new Request(`http://localhost:3100/api/exam/${ATTEMPT}/check`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ attemptId: ATTEMPT }) },
  );

const GOOD = { questionId: QUESTION, language: "cpp20", source: "int main(){}\n", atMs: 1_000 };
const question = (over: Record<string, unknown> = {}) => ({
  questionId: QUESTION,
  problemVersionId: VERSION,
  sourcePosition: 1,
  points: 10,
  seed: 1,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  h.requireActionUser.mockResolvedValue({ id: "user_1" });
  h.guard.mockResolvedValue({
    ok: true,
    attempt: { id: ATTEMPT, assessmentId: "asm_1", startedAt: STARTED, layout: {} },
    status: "IN_PROGRESS",
    msRemaining: 600_000,
    now: new Date(),
    sessionNotice: null,
    sessionId: "sess_1",
  });
  h.layoutOf.mockReturnValue({ questions: [question()] });
  h.paperLanguages.mockResolvedValue(["cpp20"]);
  h.version.mockResolvedValue({ id: VERSION, problemId: "prob_1", _count: { testCases: 12 } });
  h.config.mockResolvedValue({ id: "cfg_1" });
  h.count.mockResolvedValue(0);
  h.create.mockResolvedValue({ id: "sub_1" });
  h.enqueue.mockResolvedValue(true);
  h.writeSnapshot.mockResolvedValue({ stored: true, whole: true, contentHash: "abc", count: 1 });
});

describe("Submit code during a sitting", () => {
  it("queues a judged submission against every test and gives the console its id", async () => {
    const res = await call(GOOD);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ submissionId: "sub_1" });
    expect(h.enqueue).toHaveBeenCalledWith("submission", "sub_1", "ASSESSMENT");
    expect(h.create.mock.calls[0]?.[0]?.data).toMatchObject({
      origin: "ASSESSMENT",
      lane: "ASSESSMENT",
      totalCases: 12,
      problemVersionId: VERSION,
      problemId: "prob_1",
    });
  });

  it("is a check, not an answer: the submission names no attempt, so no mark counts it", async () => {
    await call(GOOD);
    expect(h.create.mock.calls[0]?.[0]?.data?.assessmentAttemptId).toBeNull();
  });

  it("judges the version the LAYOUT pins, not one the request names", async () => {
    await call({ ...GOOD, problemVersionId: "ver_somebody_elses" });
    expect(h.create).not.toHaveBeenCalled();
    await call(GOOD);
    expect(h.create.mock.calls[0]?.[0]?.data?.problemVersionId).toBe(VERSION);
  });

  it("snapshots before anything is queued, as RUN rather than SUBMIT", async () => {
    const order: string[] = [];
    h.writeSnapshot.mockImplementation(async () => {
      order.push("snapshot");
      return { stored: true, whole: true, contentHash: "abc", count: 1 };
    });
    h.create.mockImplementation(async () => {
      order.push("submission");
      return { id: "sub_1" };
    });
    await call(GOOD);
    expect(order).toEqual(["snapshot", "submission"]);
    expect(h.writeSnapshot.mock.calls[0]?.[1]).toMatchObject({ trigger: "RUN", questionId: QUESTION });
  });

  it("refuses an output-only question, where a check would be the mark itself", async () => {
    h.layoutOf.mockReturnValue({ questions: [question({ kind: "ANSWER" })] });
    const res = await call(GOOD);
    expect(res.status).toBe(409);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("refuses a language the question does not accept", async () => {
    h.paperLanguages.mockResolvedValue(["py312"]);
    const res = await call(GOOD);
    expect(res.status).toBe(400);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("refuses an empty editor", async () => {
    const res = await call({ ...GOOD, source: "   \n" });
    expect(res.status).toBe(400);
  });

  it("allows one in flight at a time", async () => {
    h.count.mockImplementation(async (args: { where: { status?: unknown } }) => (args.where.status ? 1 : 0));
    const res = await call(GOOD);
    expect(res.status).toBe(429);
    expect(h.create).not.toHaveBeenCalled();
  });

  it("is budgeted per question, counting only checks made in this sitting", async () => {
    h.count.mockImplementation(async (args: { where: { status?: unknown } }) =>
      args.where.status ? 0 : LIMITS.examCheck.perQuestion,
    );
    const res = await call(GOOD);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toContain("will be marked when you hand in");
    const where = h.count.mock.calls[0]?.[0]?.where;
    expect(where).toMatchObject({ userId: "user_1", origin: "ASSESSMENT", assessmentAttemptId: null });
    expect(where.createdAt).toEqual({ gte: STARTED });
  });

  it("ends nothing and queues nothing for a sitting the guard refuses", async () => {
    h.guard.mockResolvedValue({ ok: false, reason: "recx_browser_required", message: "nope" });
    const res = await call(GOOD);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ revokeReason: "recx_browser_required" });
    expect(h.create).not.toHaveBeenCalled();
  });
});

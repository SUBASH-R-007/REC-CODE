import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Practice Submit and Run on a problem from a paper the student is sitting.
 *
 * A paper's problems (and every pool alternative) are pinned from published
 * problems, which stay in the practice catalogue. Without this refusal a
 * candidate in an ordinary-browser sitting could open /problems/<slug> in a
 * second tab and have their exam answer judged against the same hidden
 * tests, per test, outside the exam's own check budget. The live attempt is
 * read from the rows (lib/exam/live-sitting.ts); nothing is written or
 * queued when it refuses.
 */

const h = vi.hoisted(() => ({
  problem: vi.fn(),
  config: vi.fn(),
  count: vi.fn(),
  starter: vi.fn(),
  transaction: vi.fn(),
  user: vi.fn(),
  enqueue: vi.fn(),
  entry: vi.fn(),
  sitting: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    assessmentAttempt: { findFirst: h.sitting },
    problem: { findUnique: h.problem },
    problemVersion: { findFirst: vi.fn() },
    languageConfig: { findFirst: h.config },
    testCase: { count: h.count },
    starterCode: { findUnique: h.starter },
    $transaction: h.transaction,
    submission: { updateMany: vi.fn(async () => ({ count: 1 })) },
    runRequest: { updateMany: vi.fn(async () => ({ count: 1 })) },
    user: { update: vi.fn(async () => ({})) },
  },
}));
vi.mock("@/lib/auth/guards", () => ({ requireActionUser: h.user }));
vi.mock("@/lib/judge/queue", () => ({ enqueueJudge: h.enqueue }));
vi.mock("@/lib/contests/entry", () => ({ findLiveContestEntry: h.entry }));

const { submitSolution, runCode } = await import("@/server/actions/judge");
const { IN_SITTING_MESSAGE } = await import("@/lib/exam/live-sitting");

beforeEach(() => {
  vi.clearAllMocks();
  h.user.mockResolvedValue({ id: "user_1" });
  h.problem.mockResolvedValue({
    visibility: "PUBLIC",
    id: "prob_1",
    status: "PUBLISHED",
    liveVersion: { id: "ver_live", ioMode: "STDIN", compareMode: "TOKEN", functionSignature: null, maxEditedLines: null },
  });
  h.config.mockResolvedValue({ id: "cfg_1" });
  h.count.mockResolvedValue(8);
  h.entry.mockResolvedValue(null);
  h.sitting.mockResolvedValue({ id: "att_1" });
});

describe("a problem on a paper being sat", () => {
  it("refuses a practice submission before anything is written or queued", async () => {
    const result = await submitSolution({ slug: "two-sum", language: "cpp20", source: "int main(){}\n" });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain(IN_SITTING_MESSAGE);
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
    expect(h.sitting).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ userId: "user_1", status: { in: ["IN_PROGRESS", "DISCONNECTED"] } }) }),
    );
  });

  it("refuses a practice run the same way", async () => {
    const result = await runCode({ slug: "two-sum", language: "cpp20", source: "int main(){}\n", customInput: null });
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain(IN_SITTING_MESSAGE);
    expect(h.transaction).not.toHaveBeenCalled();
    expect(h.enqueue).not.toHaveBeenCalled();
  });

  it("goes on to judge once no live attempt holds the problem", async () => {
    h.sitting.mockResolvedValue(null);
    h.transaction.mockImplementation(async () => "sub_1");
    h.enqueue.mockResolvedValue(true);
    const result = await submitSolution({ slug: "two-sum", language: "cpp20", source: "int main(){}\n" });
    expect(result).toMatchObject({ ok: true });
    expect(h.transaction).toHaveBeenCalledOnce();
  });
});

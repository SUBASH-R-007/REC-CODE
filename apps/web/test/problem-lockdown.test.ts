import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Per-problem lockdown (December 2026) -- `src/lib/problems/lockdown.ts`.
 *
 * An admin can set one practice problem to restricted mode, Safe Exam
 * Browser or REC Exam Browser. The two browsers are the server's to check,
 * on the page and on every Run and Submit; restricted mode is the page's.
 * These pin the decisions: what passes, what is refused, and the one
 * allowance a page render gets that Run and Submit never do.
 */

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

const h = vi.hoisted(() => ({
  settings: [] as Array<{ key: string; value: unknown }>,
  sitting: null as { id: string; sessionId: string | null } | null,
  findSitting: vi.fn(),
  verify: vi.fn(),
  seen: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    platformSetting: { findMany: async () => h.settings, findUnique: async () => null },
    examBrowserSitting: { findFirst: h.findSitting },
    examSession: { findUnique: async () => null },
    assessment: { findUnique: async () => null },
  },
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn() }));
vi.mock("@/lib/ip", () => ({ requestIp: async () => null, requestIpHash: async () => null }));
vi.mock("@/lib/exam/exam-browser", () => ({
  problemSittingClaimedBy: h.findSitting,
  verifyExamBrowserRequest: h.verify,
  noteExamBrowserSeen: h.seen,
}));

const { checkProblemLockdown } = await import("@/lib/problems/lockdown");
const { sebConfigKey, sebProblemConfigOptions, sebConfigOptionsFor } = await import("@recx/shared");

const ORIGIN = "https://code.rec.edu.in";
const PAGE = `${ORIGIN}/problems/two-sum`;
const problem = (lockdown: "NONE" | "RESTRICTED" | "SEB" | "RECX") => ({ id: "prb_1", slug: "two-sum", lockdown });
const problemKey = sebConfigKey(sebProblemConfigOptions(ORIGIN, "two-sum"), sha256);

beforeEach(() => {
  vi.clearAllMocks();
  h.settings = [];
  h.findSitting.mockImplementation(async () => h.sitting);
  h.sitting = null;
});

describe("problems nobody locked", () => {
  it.each(["NONE", "RESTRICTED"] as const)("lets %s through without asking anything", async (lockdown) => {
    const verdict = await checkProblemLockdown({ request: new Request(PAGE), userId: "u1", problem: problem(lockdown) });
    expect(verdict.ok).toBe(true);
    expect(h.findSitting).not.toHaveBeenCalled();
  });

  it("treats a value it does not know as not locked, rather than as a browser", async () => {
    const verdict = await checkProblemLockdown({
      request: new Request(PAGE),
      userId: "u1",
      problem: { ...problem("NONE"), lockdown: undefined as never },
    });
    expect(verdict.ok).toBe(true);
  });
});

describe("a problem set to Safe Exam Browser", () => {
  it("refuses an ordinary browser", async () => {
    const verdict = await checkProblemLockdown({ request: new Request(PAGE), userId: "u1", problem: problem("SEB") });
    expect(verdict).toMatchObject({ ok: false, refusal: "seb_required", detail: "absent" });
  });

  it("admits SEB holding the file this deployment serves for the problem", async () => {
    const request = new Request(PAGE, { headers: { "x-safeexambrowser-configkeyhash": sha256(PAGE + problemKey) } });
    const verdict = await checkProblemLockdown({ request, userId: "u1", problem: problem("SEB") });
    expect(verdict.ok).toBe(true);
  });

  it("refuses SEB holding a paper's file instead", async () => {
    const paperKey = sebConfigKey(sebConfigOptionsFor(ORIGIN, "two-sum"), sha256);
    const request = new Request(PAGE, { headers: { "x-safeexambrowser-configkeyhash": sha256(PAGE + paperKey) } });
    const verdict = await checkProblemLockdown({ request, userId: "u1", problem: problem("SEB") });
    expect(verdict).toMatchObject({ ok: false, refusal: "seb_required", detail: "mismatch" });
  });

  it("also admits the college-wide key a super-admin saved", async () => {
    h.settings = [{ key: "seb", value: { configKey: "c".repeat(64) } }];
    const request = new Request(PAGE, { headers: { "x-safeexambrowser-configkeyhash": sha256(PAGE + "c".repeat(64)) } });
    const verdict = await checkProblemLockdown({ request, userId: "u1", problem: problem("SEB") });
    expect(verdict.ok).toBe(true);
  });

  it("lets a page render through on headers that were sent but cannot be rebuilt, and never Run or Submit", async () => {
    const request = new Request(PAGE, { headers: { "x-safeexambrowser-configkeyhash": "f".repeat(64) } });
    const page = await checkProblemLockdown({ request, userId: "u1", problem: problem("SEB"), pageRender: { sessionId: "s1" } });
    expect(page.ok).toBe(true);
    const action = await checkProblemLockdown({ request, userId: "u1", problem: problem("SEB") });
    expect(action).toMatchObject({ ok: false, detail: "mismatch" });
  });
});

describe("a problem set to REC Exam Browser", () => {
  it("refuses a request that claims no sitting for this problem", async () => {
    const verdict = await checkProblemLockdown({ request: new Request(PAGE), userId: "u1", problem: problem("RECX") });
    expect(verdict).toMatchObject({ ok: false, refusal: "recx_required", detail: "absent" });
    expect(h.findSitting).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", problemId: "prb_1" }));
    expect(h.verify).not.toHaveBeenCalled();
  });

  it("admits a request the sitting's key signed, and notes the version on Run and Submit", async () => {
    h.sitting = { id: "sit_1", sessionId: "s1" };
    h.verify.mockResolvedValue({ ok: true, sittingId: "sit_1", version: "1.1.0" });
    const verdict = await checkProblemLockdown({ request: new Request(PAGE), userId: "u1", problem: problem("RECX") });
    expect(verdict.ok).toBe(true);
    expect(h.verify).toHaveBeenCalledWith(expect.objectContaining({ expectedSittingId: "sit_1" }));
    expect(h.seen).toHaveBeenCalledWith("sit_1", "1.1.0");
  });

  it("refuses a signature that does not verify", async () => {
    h.sitting = { id: "sit_1", sessionId: "s1" };
    h.verify.mockResolvedValue({ ok: false, refusal: "mismatch", message: "no" });
    const verdict = await checkProblemLockdown({ request: new Request(PAGE), userId: "u1", problem: problem("RECX") });
    expect(verdict).toMatchObject({ ok: false, refusal: "recx_required" });
  });

  it("vouches for a page render only from the session issued to the sitting's window", async () => {
    h.sitting = { id: "sit_1", sessionId: "s1" };
    h.verify.mockResolvedValue({ ok: false, refusal: "mismatch", message: "no" });
    const own = await checkProblemLockdown({
      request: new Request(PAGE),
      userId: "u1",
      problem: problem("RECX"),
      pageRender: { sessionId: "s1" },
    });
    expect(own.ok).toBe(true);
    const other = await checkProblemLockdown({
      request: new Request(PAGE),
      userId: "u1",
      problem: problem("RECX"),
      pageRender: { sessionId: "s2" },
    });
    expect(other.ok).toBe(false);
  });
});

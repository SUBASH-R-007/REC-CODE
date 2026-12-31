import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHANGE_PASSWORD_MESSAGES, changePasswordErrorMessage } from "@/lib/auth/change-password-errors";

/**
 * `/change-password` (2026-12-01): change a password from the sign-in page
 * with the CURRENT one. It replaced the emailed reset link, because this
 * deployment sends no mail.
 *
 * The real route and the real `changePasswordWithCurrent`. Faked: the
 * account lookup, the database, Argon2id (a password "hashes" to
 * `hash:<password>`), the rate limiter, sessions, the second-factor check,
 * the audit log and the client address.
 *
 * What it must hold to, because it is a sign-in in all but its result:
 * the same rate-limit buckets as sign-in, one failure for every way the
 * credentials can be wrong, no change by the password alone for an account
 * that owes a sign-in code, and every session ended on success.
 */

interface FakeAccount {
  id: string;
  status: "ACTIVE" | "SOFT_RESTRICTED" | "SUSPENDED";
  passwordHash: string | null;
  mustChangePassword: boolean;
  role?: string;
}

const h = vi.hoisted(() => ({
  accounts: new Map<string, FakeAccount>(),
  enrolled: new Set<string>(),
  limited: false,
  method: "PASSWORD",
  buckets: [] as string[],
  updates: [] as { where: { id: string }; data: Record<string, unknown> }[],
  audits: [] as Record<string, unknown>[],
  destroyed: [] as string[],
  verified: [] as string[],
}));

vi.mock("@/lib/auth/sign-in", () => ({
  findAccount: async (identifier: string) => h.accounts.get(identifier.toLowerCase()) ?? null,
  SIGN_IN_STATUSES: new Set(["ACTIVE", "SOFT_RESTRICTED"]),
}));
vi.mock("@/lib/auth/sign-in-method", () => ({
  signInMethod: async () => h.method,
  passwordLoginPath: async () => (h.method === "GOOGLE" ? "/login/super" : "/login"),
}));
vi.mock("@/lib/db", () => ({
  db: {
    user: {
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
        h.updates.push(args);
        return {};
      },
    },
  },
}));
vi.mock("@/lib/auth/password", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/auth/password")>();
  return {
    passwordIssues: real.passwordIssues,
    hashPassword: async (password: string) => `hash:${password}`,
    verifyPassword: async (password: string, hash: string) => {
      h.verified.push(hash);
      return hash === `hash:${password}`;
    },
    dummyPasswordHash: async () => "hash:decoy-never-matches",
  };
});
vi.mock("@/lib/rate-limit", () => ({
  LOGIN_RATE_LIMITS: { source: { limit: 5, windowMs: 1 }, account: { limit: 10, windowMs: 1 }, ip: { limit: 100, windowMs: 1 } },
  hitRateLimit: async (name: string) => {
    h.buckets.push(name);
    return { allowed: !h.limited, name, remaining: 1, retryAfterMs: 60_000 };
  },
  releaseRateLimit: async () => undefined,
  resetRateLimit: async () => undefined,
}));
vi.mock("@/lib/auth/session", () => ({ destroyAllSessions: async (id: string) => void h.destroyed.push(id) }));
vi.mock("@/lib/auth/second-factor", () => ({ secondFactorDemanded: async (id: string) => h.enrolled.has(id) }));
vi.mock("@/lib/audit", () => ({ audit: async (entry: Record<string, unknown>) => void h.audits.push(entry) }));
vi.mock("@/lib/ip", () => ({ requestIpHash: async () => "iphash" }));

const { POST } = await import("@/app/api/auth/change-password/route");

const CURRENT = "current-pass-1";
const NEXT = "brand-new-pass-2";

function post(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return POST(
    new Request("http://localhost:3000/api/auth/change-password", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-origin", ...headers },
      body: new URLSearchParams(fields).toString(),
    }),
  );
}

const good = { identifier: "2116231001001", current: CURRENT, next: NEXT, confirm: NEXT };
const location = (res: Response) => res.headers.get("location");

beforeEach(() => {
  h.accounts.clear();
  h.enrolled.clear();
  h.limited = false;
  h.method = "PASSWORD";
  h.buckets.length = 0;
  h.updates.length = 0;
  h.audits.length = 0;
  h.destroyed.length = 0;
  h.verified.length = 0;
  h.accounts.set("2116231001001", {
    id: "stu_1",
    status: "ACTIVE",
    passwordHash: `hash:${CURRENT}`,
    mustChangePassword: false,
  });
});

describe("changing a password from the sign-in page", () => {
  it("sets the new password, ends every session and lands on sign-in", async () => {
    const res = await post(good);
    expect(res.status).toBe(303);
    expect(location(res)).toBe("/login?reset=1");
    expect(h.updates).toEqual([
      { where: { id: "stu_1" }, data: { passwordHash: `hash:${NEXT}`, mustChangePassword: false } },
    ]);
    expect(h.destroyed).toEqual(["stu_1"]);
    expect(h.audits).toEqual([expect.objectContaining({ action: "auth.password_changed", actorId: "stu_1" })]);
    expect(JSON.stringify(h.audits)).not.toContain(NEXT);
  });

  it("replaces a temporary password a department set, and clears the flag", async () => {
    h.accounts.get("2116231001001")!.mustChangePassword = true;
    expect(location(await post(good))).toBe("/login?reset=1");
    expect(h.updates[0]?.data.mustChangePassword).toBe(false);
    expect(h.audits[0]?.metadata).toMatchObject({ replacedTemporary: true });
  });

  it("spends the SAME rate-limit buckets as sign-in", async () => {
    await post(good);
    expect(h.buckets).toEqual(["login:src:stu_1:iphash", "login:acct:stu_1", "login:ip:iphash"]);
  });

  it("refuses once the sign-in budget is spent, changing nothing", async () => {
    h.limited = true;
    expect(location(await post(good))).toBe("/change-password?error=rate-limited");
    expect(h.updates).toEqual([]);
    expect(h.verified).toEqual([]);
  });
});

describe("it does not say which accounts exist", () => {
  it("a wrong current password, an unknown account and a password-less account fail alike", async () => {
    const wrong = await post({ ...good, current: "not-the-password-1" });
    const unknown = await post({ ...good, identifier: "nobody@rajalakshmi.edu.in" });
    h.accounts.set("lms-only", { id: "stu_2", status: "ACTIVE", passwordHash: null, mustChangePassword: false });
    const noPassword = await post({ ...good, identifier: "lms-only" });
    for (const res of [wrong, unknown, noPassword]) {
      expect(location(res)).toBe("/change-password?error=credentials");
    }
    // Every one of them paid for a real verification, so timing says nothing.
    expect(h.verified).toHaveLength(3);
    expect(h.updates).toEqual([]);
    expect(h.destroyed).toEqual([]);
  });

  it("audits a wrong current password against the account, as a failed sign-in is", async () => {
    await post({ ...good, current: "not-the-password-1" });
    expect(h.audits).toEqual([
      expect.objectContaining({ action: "auth.password_change_failed", actorId: null, targetUserId: "stu_1" }),
    ]);
  });

  it("names an inactive account only to somebody holding its password", async () => {
    h.accounts.get("2116231001001")!.status = "SUSPENDED";
    expect(location(await post({ ...good, current: "not-the-password-1" }))).toBe("/change-password?error=credentials");
    expect(location(await post(good))).toBe("/change-password?error=inactive");
    expect(h.updates).toEqual([]);
  });

  it("echoes nothing from the request back", async () => {
    const res = await post({ ...good, identifier: "<script>alert(1)</script>" });
    expect(location(res)).toBe("/change-password?error=credentials");
  });
});

describe("a second factor is not bypassed", () => {
  it("an account that owes a sign-in code cannot change its password with the password alone", async () => {
    h.enrolled.add("stu_1");
    expect(location(await post(good))).toBe("/change-password?error=second-factor");
    expect(h.updates).toEqual([]);
    expect(h.destroyed).toEqual([]);
  });
});

describe("the new password is checked first, at no cost", () => {
  it.each([
    ["mismatch", { confirm: "brand-new-pass-3" }],
    ["weak", { next: "short", confirm: "short" }],
    ["same", { next: CURRENT, confirm: CURRENT }],
    ["identifier-missing", { identifier: "   " }],
    ["current-missing", { current: "" }],
  ] as const)("%s", async (code, change) => {
    expect(location(await post({ ...good, ...change }))).toBe(`/change-password?error=${code}`);
    expect(h.buckets).toEqual([]);
    expect(h.verified).toEqual([]);
    expect(h.updates).toEqual([]);
  });
});

describe("the request itself", () => {
  it("refuses a cross-site post before reading anything", async () => {
    expect(location(await post(good, { "sec-fetch-site": "cross-site" }))).toBe("/change-password?error=cross-site");
    expect(h.buckets).toEqual([]);
  });

  it("every code the route can return has words on the page, and nothing else does", () => {
    for (const code of Object.keys(CHANGE_PASSWORD_MESSAGES)) {
      expect(changePasswordErrorMessage(code)).toBe(CHANGE_PASSWORD_MESSAGES[code as keyof typeof CHANGE_PASSWORD_MESSAGES]);
    }
    expect(changePasswordErrorMessage("<script>")).toBeNull();
    expect(changePasswordErrorMessage("__proto__")).toBeNull();
    expect(changePasswordErrorMessage(undefined)).toBeNull();
  });
});

/** December 2026: "Google only" closes this door as it closes sign-in. */
describe("with Google only", () => {
  it("a right password, a wrong one and an unknown account answer alike, and nothing changes", async () => {
    h.method = "GOOGLE";
    const answers = [
      await post(good),
      await post({ ...good, current: "not-the-password-1" }),
      await post({ ...good, identifier: "nobody" }),
    ].map(location);
    expect(new Set(answers)).toEqual(new Set(["/change-password?error=password-off"]));
    expect(h.verified).toHaveLength(3); // the same work each time, so timing says nothing
    expect(h.updates).toEqual([]);
    expect(h.destroyed).toEqual([]);
  });

  it("a super-admin still can", async () => {
    h.method = "GOOGLE";
    h.accounts.get("2116231001001")!.role = "SUPER_ADMIN";
    await post(good);
    expect(h.updates).toHaveLength(1);
  });
});

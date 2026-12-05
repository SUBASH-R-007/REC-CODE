import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The super-admin's wrong-password lock switch (trial-run request).
 *
 * The real `chargeSignInBudget` and the real `loginLockoutEnabled`; faked:
 * the PlatformSetting read and the rate limiter, which records each bucket
 * charged and refuses the ones a test names.
 */

const h = vi.hoisted(() => ({
  setting: null as string | null,
  readFails: false,
  reads: 0,
  charged: [] as string[],
  refuse: new Set<string>(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    platformSetting: {
      findUnique: vi.fn(async () => {
        h.reads += 1;
        if (h.readFails) throw new Error("database unavailable");
        return h.setting === null ? null : { value: h.setting };
      }),
    },
  },
}));

vi.mock("@/lib/rate-limit", () => ({
  LOGIN_RATE_LIMITS: {
    source: { limit: 5, windowMs: 300_000 },
    account: { limit: 30, windowMs: 300_000 },
    ip: { limit: 100, windowMs: 300_000 },
  },
  hitRateLimit: vi.fn(async (key: string) => {
    const bucket = key.split(":").slice(0, 2).join(":");
    h.charged.push(bucket);
    return h.refuse.has(bucket) ? { allowed: false, retryAfterMs: 240_000, key } : { allowed: true, retryAfterMs: 0, key };
  }),
  releaseRateLimit: vi.fn(async () => undefined),
  resetRateLimit: vi.fn(async () => undefined),
}));

const { chargeSignInBudget } = await import("@/lib/auth/sign-in-budget");
const { forgetLoginLockoutSetting, loginLockoutEnabled } = await import("@/lib/auth/login-lockout");

beforeEach(() => {
  h.setting = null;
  h.readFails = false;
  h.reads = 0;
  h.charged = [];
  h.refuse = new Set();
  forgetLoginLockoutSetting();
});

describe("the wrong-password lock switch", () => {
  it("is on when nothing was ever saved: all three buckets are charged", async () => {
    const budget = await chargeSignInBudget("21cs001", "ip-hash");
    expect(budget.refusedForMinutes).toBeNull();
    expect(h.charged).toEqual(["login:src", "login:acct", "login:ip"]);
  });

  it("on: five wrong tries from one device refuse that device for up to five minutes", async () => {
    h.refuse.add("login:src");
    const budget = await chargeSignInBudget("21cs001", "ip-hash");
    expect(budget.refusedForMinutes).toBe(4);
  });

  it("off: no account bucket is charged, so no account can be locked by wrong passwords", async () => {
    h.setting = "false";
    h.refuse.add("login:src");
    h.refuse.add("login:acct");
    const budget = await chargeSignInBudget("21cs001", "ip-hash");
    expect(budget.refusedForMinutes).toBeNull();
    expect(h.charged).toEqual(["login:ip"]);
  });

  it("off still keeps the per-address flood guard", async () => {
    h.setting = "false";
    h.refuse.add("login:ip");
    const budget = await chargeSignInBudget("21cs001", "ip-hash");
    expect(budget.refusedForMinutes).toBe(4);
  });

  it("off with no client address known: the per-account bucket stands in as the flood guard", async () => {
    h.setting = "false";
    await chargeSignInBudget("21cs001", null);
    expect(h.charged).toEqual(["login:acct"]);
  });

  it("a setting that cannot be read leaves the lock on", async () => {
    h.readFails = true;
    expect(await loginLockoutEnabled()).toBe(true);
  });

  it("only the exact string false turns it off", async () => {
    for (const value of ["true", "FALSE", "0", "off", ""]) {
      forgetLoginLockoutSetting();
      h.setting = value;
      expect(await loginLockoutEnabled(), value).toBe(true);
    }
    forgetLoginLockoutSetting();
    h.setting = "false";
    expect(await loginLockoutEnabled()).toBe(false);
  });

  it("is read at most once per ten seconds per process, so a flood of sign-ins is not a flood of reads", async () => {
    const t = 1_000_000;
    await loginLockoutEnabled(t);
    await loginLockoutEnabled(t + 5_000);
    await loginLockoutEnabled(t + 9_999);
    expect(h.reads).toBe(1);
    await loginLockoutEnabled(t + 10_000);
    expect(h.reads).toBe(2);
  });
});

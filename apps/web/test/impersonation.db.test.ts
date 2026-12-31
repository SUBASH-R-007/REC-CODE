import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Impersonation rows against a real Postgres (recx_test): the session
 * pointer, one live impersonation per session, the database's 15-minute box
 * and not-self CHECKs, no DELETE, and two concurrent closes writing exactly
 * one end audit (the conditional UPDATE on endedAt IS NULL). The scheduler
 * side of the race is apps/scheduler/test/governance.db.test.ts.
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";

const state = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "impersonation-test-pepper";
    process.env.TOTP_ENCRYPTION_KEY ??= Buffer.alloc(32, 17).toString("base64");
  }
  return { audits: [] as Array<Record<string, unknown>>, token: "" };
});

vi.mock("@/lib/audit", () => ({
  audit: async (entry: Record<string, unknown>) => {
    state.audits.push(entry);
  },
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (name === "recx_session" && state.token ? { name, value: state.token } : undefined),
    set: () => undefined,
  }),
}));
vi.mock("@/lib/flags", () => ({ isFeatureEnabled: async () => true }));
/** Outside a request there is nothing to share, so each call reads afresh. */
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), cache: (fn: unknown) => fn }));

describe.skipIf(!ENABLED)("impersonation against recx_test", () => {
  const tag = `imp-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  let db: (typeof import("@/lib/db"))["db"];
  let support: typeof import("./support/governance-db");
  let lib: typeof import("@/lib/auth/impersonation");
  let users: Awaited<ReturnType<typeof support.createUsers>>;
  let sessionId = "";

  beforeAll(async () => {
    support = await import("./support/governance-db");
    support.assertTestDatabase();
    db = (await import("@/lib/db")).db;
    lib = await import("@/lib/auth/impersonation");
    users = await support.createUsers(db, tag, { admin: { role: "SUPER_ADMIN" }, student: { role: "STUDENT" } });
    const session = await db.session.create({
      data: { tokenHash: `${tag}-${randomBytes(16).toString("hex")}`, userId: users.admin!.id, expiresAt: new Date(Date.now() + 86_400_000) },
    });
    sessionId = session.id;
  });

  beforeEach(() => {
    state.audits.length = 0;
  });

  afterAll(async () => {
    if (!db) return;
    try {
      await support.cleanupGovernance(db, Object.values(users ?? {}).map((u) => u.id), tag);
      expect(await support.disabledTriggers(db)).toEqual([]);
    } finally {
      await db.$disconnect();
    }
  });

  it("points the session at a 15-minute impersonation, one at a time", async () => {
    const now = new Date();
    const started = await lib.beginImpersonation({
      sessionId,
      impersonatorId: users.admin!.id,
      targetUserId: users.student!.id,
      reason: `Checking the dashboard ${tag}`,
      now,
    });
    expect(started.expiresAt.getTime() - now.getTime()).toBe(15 * 60_000);
    const session = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.impersonationId).toBe(started.id);
    await expect(
      lib.beginImpersonation({ sessionId, impersonatorId: users.admin!.id, targetUserId: users.student!.id, reason: `Again ${tag}`, now: new Date() }),
    ).rejects.toThrow(/already viewing/);
  });

  it("the database refuses a longer box, self-impersonation and a delete", async () => {
    const now = new Date();
    await expect(
      db.impersonationSession.create({
        data: {
          impersonatorId: users.admin!.id,
          targetUserId: users.student!.id,
          reason: `too long ${tag}`,
          startedAt: now,
          expiresAt: new Date(now.getTime() + 16 * 60_000),
        },
      }),
    ).rejects.toThrow();
    await expect(
      db.impersonationSession.create({
        data: {
          impersonatorId: users.admin!.id,
          targetUserId: users.admin!.id,
          reason: `self ${tag}`,
          startedAt: now,
          expiresAt: new Date(now.getTime() + 60_000),
        },
      }),
    ).rejects.toThrow();
    const live = await db.impersonationSession.findFirstOrThrow({ where: { impersonatorId: users.admin!.id, endedAt: null } });
    await expect(db.$executeRaw`DELETE FROM "ImpersonationSession" WHERE id = ${live.id}`).rejects.toThrow();
  });

  it("two concurrent closes: exactly one wins and audits; the pointer is cleared", async () => {
    const live = await db.impersonationSession.findFirstOrThrow({ where: { impersonatorId: users.admin!.id, endedAt: null } });
    const results = await Promise.all([
      lib.closeImpersonation({ impersonationId: live.id, reason: "ENDED", actorId: users.admin!.id }),
      lib.closeImpersonation({ impersonationId: live.id, reason: "EXPIRED", actorId: null }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(state.audits.filter((a) => a.action === "impersonation.ended")).toHaveLength(1);
    const row = await db.impersonationSession.findUniqueOrThrow({ where: { id: live.id } });
    expect(row.endedAt).not.toBeNull();
    expect(row.endedAt!.getTime()).toBeGreaterThanOrEqual(row.startedAt.getTime());
    expect((await db.session.findUniqueOrThrow({ where: { id: sessionId } })).impersonationId).toBeNull();
    // An ended impersonation is never reopened.
    await expect(db.$executeRaw`UPDATE "ImpersonationSession" SET "endedAt" = NULL, "endReason" = NULL WHERE id = ${live.id}`).rejects.toThrow();
  });

  it("closeImpersonationsOf revokes by impersonator or target", async () => {
    const started = await lib.beginImpersonation({
      sessionId,
      impersonatorId: users.admin!.id,
      targetUserId: users.student!.id,
      reason: `Second look ${tag}`,
      now: new Date(),
    });
    expect(await lib.closeImpersonationsOf(users.student!.id, "REVOKED", users.admin!.id)).toBe(1);
    expect((await db.impersonationSession.findUniqueOrThrow({ where: { id: started.id } })).endReason).toBe("REVOKED");
  });

  it("a target who still owes a first password opens, read-only, and still owes it", async () => {
    const guards = await import("@/lib/auth/guards");
    const student = users.student!.id;
    await db.user.update({ where: { id: student }, data: { passwordHash: "not-a-real-hash", mustChangePassword: true } });
    state.token = randomBytes(32).toString("base64url");
    const viewing = await db.session.create({
      data: {
        tokenHash: createHash("sha256").update(state.token).digest("hex"),
        userId: users.admin!.id,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const started = await lib.beginImpersonation({
      sessionId: viewing.id,
      impersonatorId: users.admin!.id,
      targetUserId: student,
      reason: `First password ${tag}`,
      now: new Date(),
    });

    expect(await guards.requireUser()).toMatchObject({ id: student, impersonation: { id: started.id } });
    // The password form is not theirs to fill in: home, not an error page.
    await expect(guards.requireUserSettingInitialPassword()).rejects.toMatchObject({
      digest: expect.stringContaining(guards.homeForRole("STUDENT")),
    });
    await expect(guards.requireActionUser()).rejects.toThrow(/read-only/);
    await expect(guards.requireActionUserSettingInitialPassword()).rejects.toThrow(/read-only/);
    expect((await db.user.findUniqueOrThrow({ where: { id: student } })).mustChangePassword).toBe(true);
    await lib.closeImpersonation({ impersonationId: started.id, reason: "ENDED", actorId: users.admin!.id });

    // Their own session is still sent to choose one.
    await db.session.update({ where: { id: viewing.id }, data: { userId: student } });
    await expect(guards.requireUser()).rejects.toMatchObject({
      digest: expect.stringContaining(guards.INITIAL_PASSWORD_PATH),
    });
    state.token = "";
  });
});

import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Google sign-in from end to end (December 2026): the real routes, the real
 * signature check over a socket, the real database, and a provider on
 * loopback standing in for Google. Only the cookie jar and the request
 * headers are fakes. Every token below is one an attacker or a
 * misconfiguration could produce, and is really signed.
 *
 * The whole feature is in one file because the switch is one row that every
 * case moves. No other test file sets GOOGLE_OIDC_*, and without them
 * nothing reads that row, so this file cannot disturb the rest.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";

const h = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "google-sign-in-test-pepper";
    process.env.TOTP_ENCRYPTION_KEY ??= Buffer.alloc(32, 17).toString("base64");
    process.env.APP_URL = "http://localhost:3000";
  }
  return { jar: new Map<string, string>(), seb: { papers: 0, problems: 0 } as { papers: number; problems: number } | null };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "a test" }),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (options?.maxAge === 0) h.jar.delete(name);
      else h.jar.set(name, value);
    },
    delete: (name: string) => void h.jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
}));
// Other files leave Safe Exam Browser papers behind; what the switch does
// about them is tested with the count set here, and the count on its own.
vi.mock("@/lib/auth/sign-in-method", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/sign-in-method")>();
  return { ...actual, safeExamBrowserInUse: async (now?: Date) => h.seb ?? actual.safeExamBrowserInUse(now) };
});

const DOMAIN = "rajalakshmi.edu.in";
const CLIENT_ID = "recx-under-test.apps.example";
const PASSWORD = "a-shared-first-pass-1";

describe.skipIf(!ENABLED)("Google sign-in, against recx_test", () => {
  const tag = `ggl-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const userIds: string[] = [];

  let server: Server;
  let issuer: string;
  let nextToken: string | null = null;
  let exchanges: Record<string, string>[] = [];
  let passwordHash: string;

  let db: (typeof import("@/lib/db"))["db"];
  let start: typeof import("@/app/api/auth/google/start/route");
  let callback: typeof import("@/app/api/auth/google/callback/route");
  let lmsCallback: typeof import("@/app/api/auth/oidc/callback/route");
  let session: typeof import("@/lib/auth/session");
  let signIn: (typeof import("@/lib/auth/sign-in"))["signIn"];
  let setSignInMethod: (typeof import("@/server/actions/super-settings"))["setSignInMethod"];
  const KEY = "security.signIn.method";

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = new URL(request.url ?? "/", "http://x").pathname;
      const answer = (status: number, body: unknown) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (path === "/.well-known/openid-configuration") {
        return answer(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
        });
      }
      if (path === "/jwks") {
        return answer(200, { keys: [{ ...keys.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] });
      }
      if (path === "/token") {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          exchanges.push(Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString("utf8"))));
          if (nextToken === null) answer(400, { error: "invalid_grant" });
          else answer(200, { access_token: "unused", token_type: "Bearer", id_token: nextToken });
        });
        return;
      }
      answer(404, {});
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.GOOGLE_OIDC_CLIENT_ID = CLIENT_ID;
    process.env.GOOGLE_OIDC_CLIENT_SECRET = "a-secret-this-test-invents";
    process.env.GOOGLE_OIDC_DOMAINS = DOMAIN;
    process.env.GOOGLE_OIDC_ISSUER = issuer;

    ({ db } = await import("@/lib/db"));
    start = await import("@/app/api/auth/google/start/route");
    callback = await import("@/app/api/auth/google/callback/route");
    lmsCallback = await import("@/app/api/auth/oidc/callback/route");
    session = await import("@/lib/auth/session");
    ({ signIn } = await import("@/lib/auth/sign-in"));
    ({ setSignInMethod } = await import("@/server/actions/super-settings"));
    passwordHash = await (await import("@/lib/auth/password")).hashPassword(PASSWORD);
  }, 120_000);

  afterAll(async () => {
    await db.platformSetting.deleteMany({ where: { key: KEY } });
    // A published paper is never deleted, so it is archived and its author stays.
    await db.assessment.updateMany({ where: { slug: { startsWith: "ggl-" }, status: "PUBLISHED" }, data: { status: "ARCHIVED" } });
    await db.assessment.deleteMany({ where: { slug: { startsWith: tag }, status: "DRAFT" } });
    await db.auditLog.deleteMany({ where: { OR: [{ targetUserId: { in: userIds } }, { actorId: { in: userIds } }] } });
    await db.session.deleteMany({ where: { userId: { in: userIds } } });
    await db.secondFactorChallenge.deleteMany({ where: { userId: { in: userIds } } });
    await db.totpCredential.deleteMany({ where: { userId: { in: userIds } } });
    await db.user.deleteMany({ where: { id: { in: userIds }, email: { not: `${tag}-papers@${DOMAIN}` } } });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }, 60_000);

  beforeEach(async () => {
    h.jar.clear();
    h.seb = { papers: 0, problems: 0 };
    nextToken = null;
    exchanges = [];
    await choose("BOTH");
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  /** Set the switch directly; `setSignInMethod` has cases of its own. */
  const choose = (value: string) =>
    db.platformSetting.upsert({ where: { key: KEY }, create: { key: KEY, value }, update: { value } });

  async function account(
    suffix: string,
    over: { email?: string; status?: "ACTIVE" | "DISABLED"; role?: "STUDENT" | "ADMIN" | "SUPER_ADMIN"; mustChange?: boolean } = {},
  ) {
    const row = await db.user.create({
      data: {
        collegeId: `${tag}-${suffix}`.toUpperCase().slice(0, 32),
        email: over.email ?? `${tag}-${suffix}@${DOMAIN}`,
        firstName: "Google",
        lastName: suffix,
        handle: `${tag}-${suffix}`.slice(0, 30),
        role: over.role ?? "STUDENT",
        status: over.status ?? "ACTIVE",
        passwordHash,
        mustChangePassword: over.mustChange ?? false,
      },
      select: { id: true, email: true, collegeId: true },
    });
    userIds.push(row.id);
    return row;
  }

  const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  function mint(claims: Record<string, unknown>, options: { key?: KeyObject | null; alg?: string } = {}): string {
    const now = Math.floor(Date.now() / 1000);
    const body = {
      iss: issuer,
      aud: CLIENT_ID,
      sub: "108",
      iat: now,
      exp: now + 300,
      email_verified: true,
      hd: DOMAIN,
      ...claims,
    };
    const input = `${b64({ alg: options.alg ?? "RS256", kid: "k1", typ: "JWT" })}.${b64(body)}`;
    if (options.key === null) return `${input}.`;
    return `${input}.${createSign("RSA-SHA256").update(input).sign(options.key ?? keys.privateKey, "base64url")}`;
  }

  const begin = (query = "", host = "localhost:3000") =>
    start.GET(new Request(`http://localhost:3000/api/auth/google/start${query}`, { headers: { host } }));
  const land = async (query: string) =>
    (await callback.GET(new Request(`http://localhost:3000/api/auth/google/callback${query}`))).headers.get("location");

  /** Start, let "Google" answer with a token made from these claims, and come back. */
  async function flow(claims: Record<string, unknown>, options: Parameters<typeof mint>[1] = {}, next = "") {
    const authorize = new URL((await begin(next)).headers.get("location")!);
    nextToken = mint({ nonce: authorize.searchParams.get("nonce"), ...claims }, options);
    return land(`?code=the-code&state=${authorize.searchParams.get("state")}`);
  }
  const sessionsOf = (id: string) => db.session.findMany({ where: { userId: id }, select: { signedInBy: true } });

  // ── The flow ─────────────────────────────────────────────────────────────

  it("signs in the student whose email it is, whatever its capitals, and audits it", async () => {
    const student = await account("Mixed", { email: `${tag}-MiXed@Rajalakshmi.edu.in` });
    expect(await flow({ email: `${tag}-mixed@${DOMAIN}` })).toBe("/dashboard");
    expect(await sessionsOf(student.id)).toEqual([{ signedInBy: "GOOGLE" }]);
    // The code went over the back channel with the PKCE verifier and secret.
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0]).toMatchObject({
      grant_type: "authorization_code",
      code: "the-code",
      redirect_uri: "http://localhost:3000/api/auth/google/callback",
    });
    expect(exchanges[0]!.code_verifier!.length).toBeGreaterThanOrEqual(43);
    const audits = await db.auditLog.findMany({ where: { actorId: student.id }, select: { action: true, metadata: true } });
    expect(audits).toEqual([{ action: "auth.login", metadata: { via: "google" } }]);
    // The three one-use cookies are gone; only the session is left.
    expect([...h.jar.keys()]).toEqual([session.SESSION_COOKIE]);
  });

  it("asks Google for a code with PKCE, the college's domain, and no secret in the address", async () => {
    const response = await begin();
    const url = new URL(response.headers.get("location")!);
    expect(response.status).toBe(303);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(url.origin).toBe(issuer);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      response_type: "code",
      client_id: CLIENT_ID,
      code_challenge_method: "S256",
      hd: DOMAIN,
      prompt: "select_account",
    });
    expect(url.href).not.toContain("a-secret-this-test-invents");
  });

  it("starts again on the registered address, once, when the visitor came in on another", async () => {
    const hop = await begin("?next=%2Fassessments%2Fmid%2Freadiness", "182.95.237.231");
    expect(hop.headers.get("location")).toBe(
      "http://localhost:3000/api/auth/google/start?hop=1&next=%2Fassessments%2Fmid%2Freadiness",
    );
    expect(h.jar.size).toBe(0);
    const second = await begin("?hop=1", "182.95.237.231");
    expect(new URL(second.headers.get("location")!).origin).toBe(issuer);
  });

  it("goes back to an exam page, and to nothing else", async () => {
    const student = await account("ret");
    const claims = { email: student.email };
    expect(await flow(claims, {}, "?next=%2Fassessments%2Fmid%2Freadiness")).toBe("/assessments/mid/readiness");
    for (const next of ["https://evil.example", "//evil.example", "/super", "/\\evil.example"]) {
      expect(await flow(claims, {}, `?next=${encodeURIComponent(next)}`), next).toBe("/dashboard");
    }
    // A value put straight into the cookie is judged again on the way back.
    const authorize = new URL((await begin()).headers.get("location")!);
    h.jar.set("recx_google_return", "https://evil.example");
    nextToken = mint({ ...claims, nonce: authorize.searchParams.get("nonce") });
    expect(await land(`?code=c&state=${authorize.searchParams.get("state")}`)).toBe("/dashboard");
  });

  // ── Tokens that must not sign anybody in ─────────────────────────────────

  it.each([
    ["a personal account made from the college address (no hd)", { hd: undefined }, "google-wrong-account"],
    ["another organisation's account", { hd: "evil.example" }, "google-wrong-account"],
    ["an unverified email", { email_verified: false }, "google-wrong-account"],
    ["a token for another app", { aud: "somebody-elses-client" }, "google-failed"],
    ["another issuer", { iss: "https://accounts.google.com.evil.example" }, "google-failed"],
    ["a replayed token (another sign-in's nonce)", { nonce: "an-older-nonce" }, "google-failed"],
    ["an expired token", { iat: 1_700_000_000, exp: 1_700_000_300 }, "google-failed"],
  ])("refuses %s", async (_name, over, code) => {
    const student = await account(`bad${userIds.length}`);
    expect(await flow({ email: student.email, ...over })).toBe(`/login?error=${code}`);
    expect(await sessionsOf(student.id)).toEqual([]);
  });

  it("refuses a token signed by another key, and one with no signature", async () => {
    const student = await account("forged");
    expect(await flow({ email: student.email }, { key: stranger.privateKey })).toBe("/login?error=google-failed");
    expect(await flow({ email: student.email }, { key: null, alg: "none" })).toBe("/login?error=google-failed");
    expect(await sessionsOf(student.id)).toEqual([]);
  });

  it("refuses a state that is not this browser's before spending the code, and each attempt only once", async () => {
    const student = await account("state");
    const authorize = new URL((await begin()).headers.get("location")!);
    const state = authorize.searchParams.get("state");
    nextToken = mint({ email: student.email, nonce: authorize.searchParams.get("nonce") });
    expect(await land("?code=c&state=wrong")).toBe("/login?error=google-failed");
    expect(exchanges).toHaveLength(0);
    // The cookies went with the first try, so the right state is too late.
    expect(await land(`?code=c&state=${state}`)).toBe("/login?error=google-expired");
    expect(exchanges).toHaveLength(0);
  });

  it("says so when the person backs out, and repeats nothing else Google sends", async () => {
    const state = new URL((await begin()).headers.get("location")!).searchParams.get("state");
    expect(await land(`?error=access_denied&state=${state}`)).toBe("/login?error=google-cancelled");
    const again = new URL((await begin()).headers.get("location")!).searchParams.get("state");
    expect(await land(`?error=%3Cscript%3E&state=${again}`)).toBe("/login?error=google-failed");
  });

  // ── Whose account ────────────────────────────────────────────────────────

  it("creates no account for an address nobody has, and matches no near miss", async () => {
    await account("a_b");
    const before = await db.user.count({ where: { email: { contains: tag } } });
    // `_` is a wildcard to LIKE; the match must not be one.
    for (const near of [`${tag}-axb`, `${tag}-a_b.`, `${tag}-a%`, `${tag}-nobody`]) {
      expect(await flow({ email: `${near}@${DOMAIN}` }), near).toBe("/login?error=google-not-enrolled");
    }
    expect(await db.user.count({ where: { email: { contains: tag } } })).toBe(before);
  });

  it("the database refuses two accounts that differ only in capitals", async () => {
    await account("twin");
    await expect(account("twin2", { email: `${tag}-TWIN@${DOMAIN}` })).rejects.toThrow();
  });

  it("refuses an account that may not sign in, and audits the attempt", async () => {
    const student = await account("off", { status: "DISABLED" });
    expect(await flow({ email: student.email })).toBe("/login?error=google-inactive");
    const audits = await db.auditLog.findMany({ where: { targetUserId: student.id }, select: { action: true, metadata: true } });
    expect(audits).toEqual([{ action: "auth.login_failed", metadata: { via: "google" } }]);
  });

  it("asks a super-admin with an authenticator for its code: Google is one factor", async () => {
    const admin = await account("totp", { role: "SUPER_ADMIN" });
    await db.totpCredential.create({ data: { userId: admin.id, secretCipher: "x".repeat(64), confirmedAt: new Date() } });
    expect(await flow({ email: admin.email }, {}, "?next=%2Fassessments%2Fmid%2Freadiness")).toBe("/second-factor");
    expect(await sessionsOf(admin.id)).toEqual([]);
  });

  // ── The switch ───────────────────────────────────────────────────────────

  it("PASSWORD closes Google at both ends, even for a sign-in already begun", async () => {
    const student = await account("late");
    const authorize = new URL((await begin()).headers.get("location")!);
    nextToken = mint({ email: student.email, nonce: authorize.searchParams.get("nonce") });
    await choose("PASSWORD");
    expect(await land(`?code=c&state=${authorize.searchParams.get("state")}`)).toBe("/login?error=google-off");
    expect((await begin()).headers.get("location")).toBe("/login?error=google-off");
    expect(exchanges).toHaveLength(0);
    // No row, or one nobody can read, is PASSWORD too.
    await choose("nonsense");
    expect((await begin()).headers.get("location")).toBe("/login?error=google-off");
  });

  it("GOOGLE: a right password, a wrong one and an unknown account all get one answer", async () => {
    const student = await account("pw");
    await choose("GOOGLE");
    for (const [identifier, password] of [
      [student.email, PASSWORD],
      [student.collegeId, PASSWORD],
      [student.email, "wrong-password-9"],
      [`${tag}-nobody@${DOMAIN}`, PASSWORD],
    ] as const) {
      expect(await signIn({ identifier, password }), identifier).toEqual({ ok: false, failure: "password-off" });
    }
    expect(await sessionsOf(student.id)).toEqual([]);
    await choose("BOTH");
    expect(await signIn({ identifier: student.email, password: PASSWORD })).toMatchObject({ ok: true });
    expect(await sessionsOf(student.id)).toEqual([{ signedInBy: "PASSWORD" }]);
  });

  it("GOOGLE: an admin's password is closed too, a super-admin's is not, and REC Learning is", async () => {
    const admin = await account("adm", { role: "ADMIN" });
    const superAdmin = await account("sup", { role: "SUPER_ADMIN" });
    await choose("GOOGLE");
    expect(await signIn({ identifier: admin.email, password: PASSWORD })).toEqual({ ok: false, failure: "password-off" });
    expect(await signIn({ identifier: superAdmin.email, password: PASSWORD })).toMatchObject({ ok: true });
    const lms = await lmsCallback.GET(new Request("http://localhost:3000/api/auth/oidc/callback?code=c&state=s"));
    expect(lms.headers.get("location")).toBe("/login?error=lms-off");
  });

  it("a department's first password must still be replaced, except with GOOGLE and a Google session", async () => {
    const student = await account("first", { mustChange: true });
    const owes = async () => (await session.getCurrentUser())?.mustChangePassword;

    await flow({ email: student.email });
    expect(await owes(), "BOTH: the shared password still opens this account").toBe(true);
    await choose("GOOGLE");
    expect(await owes(), "GOOGLE: it opens nothing").toBe(false);
    await choose("PASSWORD");
    expect(await owes(), "back to PASSWORD: it counts again").toBe(true);

    // Somebody else, who only knew the shared password, before the switch.
    h.jar.clear();
    await signIn({ identifier: student.email, password: PASSWORD });
    await choose("GOOGLE");
    expect(await session.getCurrentUser(), "a session from the password is over").toBeNull();
    expect((await db.user.findUniqueOrThrow({ where: { id: student.id } })).mustChangePassword).toBe(true);
    await choose("BOTH");
    expect(await session.getCurrentUser(), "and stays over").toBeNull();
  });

  it("GOOGLE: somebody holding a shared password cannot use an open session to take the account", async () => {
    const student = await account("takeover", { mustChange: true });
    await signIn({ identifier: student.email, password: PASSWORD });
    await choose("GOOGLE");
    const { setMyFirstPassword } = await import("@/server/actions/profile");
    const form = new FormData();
    form.set("next", "the-intruders-own-1");
    form.set("confirm", "the-intruders-own-1");
    expect((await setMyFirstPassword(null, form)).ok).toBe(false);
    expect((await db.user.findUniqueOrThrow({ where: { id: student.id } })).passwordHash).toBe(passwordHash);
    expect(await sessionsOf(student.id)).toEqual([]);
  });

  it("GOOGLE: the signed-in password change does not say whether a password is right", async () => {
    const student = await account("oracle");
    await flow({ email: student.email });
    await choose("GOOGLE");
    const { changeMyPassword } = await import("@/server/actions/profile");
    const answers = [];
    for (const current of [PASSWORD, "wrong-password-9"]) {
      const form = new FormData();
      form.set("current", current);
      form.set("next", "another-pass-22");
      form.set("confirm", "another-pass-22");
      answers.push(await changeMyPassword(null, form));
    }
    expect(answers[0]).toMatchObject({ ok: false, error: expect.stringContaining("no password to change") });
    expect(answers[1]).toEqual(answers[0]);
    expect((await db.user.findUniqueOrThrow({ where: { id: student.id } })).passwordHash).toBe(passwordHash);
  });

  it("moving the switch back never stops a paper: that student is asked afterwards", async () => {
    const student = await account("sitting", { mustChange: true });
    await choose("GOOGLE");
    await flow({ email: student.email });
    const paper = await db.assessment.create({
      data: {
        slug: `${tag}-sitting`,
        title: "A paper",
        instructions: "x",
        proctorMode: "ADVISORY",
        opensAt: new Date(Date.now() - 60_000),
        closesAt: new Date(Date.now() + 3_600_000),
        durationSec: 3600,
        createdById: student.id,
      },
    });
    const attempt = await db.assessmentAttempt.create({
      data: {
        assessmentId: paper.id,
        userId: student.id,
        attemptNumber: 1,
        status: "IN_PROGRESS",
        seed: 1,
        expiresAt: new Date(Date.now() + 3_600_000),
        proctorMode: "ADVISORY",
        tokenHash: randomBytes(16).toString("hex"),
        layout: { v: 1, questions: [] },
      },
    });
    const owes = async () => (await session.getCurrentUser())?.mustChangePassword;
    try {
      await choose("PASSWORD");
      expect(await owes(), "mid-paper").toBe(false);
      await db.assessmentAttempt.update({
        where: { id: attempt.id },
        data: { status: "SUBMITTED", submittedAt: new Date() },
      });
      expect(await owes(), "handed in").toBe(true);
      // A REC Exam Browser window is never asked, whatever the switch says.
      await db.session.updateMany({ where: { userId: student.id }, data: { signedInBy: "EXAM_BROWSER" } });
      expect(await owes(), "exam browser").toBe(false);
    } finally {
      await db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" DISABLE TRIGGER "AssessmentAttempt_machine"`);
      try {
        await db.assessmentAttempt.deleteMany({ where: { id: attempt.id } });
      } finally {
        await db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" ENABLE TRIGGER "AssessmentAttempt_machine"`);
      }
      await db.assessment.delete({ where: { id: paper.id } });
    }
  });

  // ── Who may move the switch ──────────────────────────────────────────────

  it("only a super-admin can change it, and only to one of the three", async () => {
    for (const role of ["STUDENT", "ADMIN"] as const) {
      h.jar.clear();
      const user = await account(`sw-${role.toLowerCase()}`, { role });
      await flow({ email: user.email });
      expect((await setSignInMethod({ method: "PASSWORD" })).ok, role).toBe(false);
    }
    h.jar.clear();
    expect((await setSignInMethod({ method: "PASSWORD" })).ok, "signed out").toBe(false);
    expect((await db.platformSetting.findUniqueOrThrow({ where: { key: KEY } })).value).toBe("BOTH");

    const superAdmin = await account("sw-super", { role: "SUPER_ADMIN" });
    await signIn({ identifier: superAdmin.email, password: PASSWORD });
    for (const bad of [{ method: "NONE" }, {}, null, { method: "GOOGLE", extra: 1 }]) {
      expect((await setSignInMethod(bad)).ok).toBe(false);
    }
    expect(await setSignInMethod({ method: "PASSWORD" })).toEqual({ ok: true, data: { method: "PASSWORD" } });
    const row = await db.auditLog.findFirstOrThrow({
      where: { actorId: superAdmin.id, action: "settings.sign_in_method_changed" },
    });
    expect(row).toMatchObject({ sensitivity: "SECURITY", metadata: { from: "BOTH", to: "PASSWORD" } });
  });

  it("“Google only” waits for a real Google sign-in, and for Safe Exam Browser to be out of use", async () => {
    // Only this file writes these rows, so clearing them is clearing its own.
    await db.auditLog.deleteMany({ where: { metadata: { path: ["via"], equals: "google" } } });
    const superAdmin = await account("proof", { role: "SUPER_ADMIN" });
    await signIn({ identifier: superAdmin.email, password: PASSWORD });
    const unproven = await setSignInMethod({ method: "GOOGLE" });
    expect(unproven).toMatchObject({ ok: false, error: expect.stringContaining("Nobody has signed in with Google") });

    expect(await flow({ email: superAdmin.email })).toBe("/admin");
    h.seb = { papers: 1, problems: 0 };
    expect(await setSignInMethod({ method: "GOOGLE" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("Safe Exam Browser"),
    });
    h.seb = { papers: 0, problems: 0 };
    expect(await setSignInMethod({ method: "GOOGLE" })).toEqual({ ok: true, data: { method: "GOOGLE" } });

    // And from the other side: nothing can be put into it now.
    const { assertSafeExamBrowserCanSignIn } = await import("@/lib/auth/sign-in-method");
    await expect(assertSafeExamBrowserCanSignIn()).rejects.toThrow(/Google does not open in Safe Exam Browser/);
    await choose("BOTH");
    await expect(assertSafeExamBrowserCanSignIn()).resolves.toBeUndefined();
  });

  it("“Google only” is refused to a super-admin with no password, and cancels waiting codes", async () => {
    const bare = await account("bare", { role: "SUPER_ADMIN" });
    await db.user.update({ where: { id: bare.id }, data: { passwordHash: null } });
    await flow({ email: bare.email });
    expect(await setSignInMethod({ method: "GOOGLE" })).toMatchObject({
      ok: false,
      error: expect.stringContaining("no password"),
    });

    const waiting = async (id: string) => db.secondFactorChallenge.count({ where: { userId: id } });
    const admin = await account("wait-adm", { role: "ADMIN" });
    const superAdmin = await account("wait-sup", { role: "SUPER_ADMIN" });
    for (const { id, email } of [admin, superAdmin]) {
      await db.totpCredential.create({ data: { userId: id, secretCipher: "x".repeat(64), confirmedAt: new Date() } });
      h.jar.clear();
      expect(await signIn({ identifier: email, password: PASSWORD })).toMatchObject({ secondFactor: true });
      expect(await waiting(id)).toBe(1);
    }
    h.jar.clear();
    const mover = await account("mover", { role: "SUPER_ADMIN" });
    await flow({ email: mover.email });
    expect(await setSignInMethod({ method: "GOOGLE" })).toMatchObject({ ok: true });
    expect(await waiting(admin.id)).toBe(0);
    expect(await waiting(superAdmin.id)).toBe(1);
  });

  it("the last super-admin with a password cannot be taken away under “Google only”", async () => {
    const { assertSuperAdminWithPassword } = await import("@/lib/accounts/super-admins");
    const counting = (count: number) =>
      ({ user: { count: async () => count } }) as unknown as Parameters<typeof assertSuperAdminWithPassword>[0];
    await expect(assertSuperAdminWithPassword(counting(0)), "BOTH").resolves.toBeUndefined();
    await choose("GOOGLE");
    await expect(assertSuperAdminWithPassword(counting(0))).rejects.toThrow(/last active super-admin with a password/);
    await expect(assertSuperAdminWithPassword(counting(1))).resolves.toBeUndefined();
  });

  it("counts the Safe Exam Browser papers that are not over", async () => {
    h.seb = null;
    const owner = await account("papers", { role: "ADMIN" });
    const paper = (suffix: string, proctorMode: "KIOSK_SEB" | "KIOSK_RECX", status: "PUBLISHED" | "DRAFT") =>
      db.assessment.create({
        data: {
          slug: `${tag}-${suffix}`,
          title: "A paper",
          instructions: "x",
          status,
          proctorMode,
          opensAt: new Date("2095-01-01T00:00:00Z"),
          closesAt: new Date("2095-01-02T00:00:00Z"),
          durationSec: 3600,
          createdById: owner.id,
        },
      });
    const seb = await paper("seb", "KIOSK_SEB", "PUBLISHED");
    await paper("draft", "KIOSK_SEB", "DRAFT");
    await paper("recx", "KIOSK_RECX", "PUBLISHED");
    const { safeExamBrowserInUse } = await import("@/lib/auth/sign-in-method");
    expect((await safeExamBrowserInUse(new Date("2095-01-01T12:00:00Z"))).papers).toBe(1);
    expect((await safeExamBrowserInUse(new Date("2095-01-03T00:00:00Z"))).papers).toBe(0);

    // Under "Google only" such a paper may be shortened, never kept open longer.
    await flow({ email: owner.email });
    const { updateAssessmentTerms } = await import("@/server/actions/admin-assessments");
    const closing = (closesAt: string) =>
      updateAssessmentTerms({
        assessmentId: seb.id,
        title: seb.title,
        instructions: "Read every question.",
        proctorMode: seb.proctorMode,
        affectsPlacementEligibility: seb.affectsPlacementEligibility,
        opensAt: seb.opensAt.toISOString(),
        closesAt,
        durationMinutes: "60",
        maxAttempts: String(seb.maxAttempts),
        maxFocusWarnings: String(seb.maxFocusWarnings),
        onLimit: seb.onLimit,
        strictMode: seb.strictMode,
        refuseOutsidePaste: seb.refuseOutsidePaste,
        sitInPopup: seb.sitInPopup,
        audienceBatchYear: null,
        audienceDepartmentCode: null,
        audienceSection: null,
      } as never);
    await choose("GOOGLE");
    expect(await closing("2095-01-05T00:00:00.000Z")).toMatchObject({
      ok: false,
      error: expect.stringContaining("Safe Exam Browser"),
    });
    expect(await closing("2095-01-01T20:00:00.000Z")).toMatchObject({ ok: true });
    await choose("BOTH");
    expect(await closing("2095-01-05T00:00:00.000Z")).toMatchObject({ ok: true });
  });

  it("the card's numbers: who Google could not serve", async () => {
    const { signInMethodOverview } = await import("@/server/queries/super-sign-in-method");
    const before = await signInMethodOverview();
    expect(before).toMatchObject({ method: "BOTH", stored: "BOTH", setup: "ready", domains: [DOMAIN] });
    expect(JSON.stringify(before)).not.toContain("a-secret-this-test-invents");
  });
});

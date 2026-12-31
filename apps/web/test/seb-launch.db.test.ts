import { createHash, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { freeDisplayCode } from "./support/display-code";

/**
 * Automatic sign-in for Safe Exam Browser (December 2026), against recx_test:
 * the real routes from the button to the hand-in. `Seb` below does what Safe
 * Exam Browser does with a `sebs://` link: fetch the settings file, add
 * everything from the link's last `?` to the start URL, and send the Config
 * Key's hash with each request. It works from the served file, not from what
 * this test expects to be in it.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";
const ORIGIN = "http://rec.example";

const h = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "seb-launch-test-pepper";
  }
  return { jar: new Map<string, string>(), ip: "10.1.1.1" };
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "user-agent": "a test", host: "rec.example", "x-forwarded-proto": "http" }),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name)! } : undefined),
    set: (name: string, value: string) => void h.jar.set(name, value),
    delete: (name: string) => void h.jar.delete(name),
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
  unstable_cache: (fn: unknown) => fn,
}));
// `cache()` is per request in the app; every call here is another request.
vi.mock("react", async (original) => ({ ...(await original<typeof import("react")>()), cache: (fn: unknown) => fn }));
vi.mock("@/lib/ip", async () => {
  const { createHash: hash } = await import("node:crypto");
  const digest = (value: string) => hash("sha256").update(`${value}:pepper`).digest("hex");
  return { requestIp: async () => h.ip, requestIpHash: async () => digest(h.ip), hashIp: digest, hashUserAgent: digest };
});
vi.mock("@/lib/exam/webauthn", () => ({
  freshAssertionFor: async () => ({ deviceId: null, isLoaner: false }),
  consumeLoaner: async () => undefined,
}));

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

describe.skipIf(!ENABLED)("automatic sign-in for Safe Exam Browser, against recx_test", () => {
  const tag = `sebl-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const problemSlug = `${tag}-problem`;
  let db: import("@recx/db").Db;
  let shared: typeof import("@recx/shared");
  let session: typeof import("@/lib/auth/session");
  let staffId = "";
  let studentId = "";
  let paperId = "";
  let problemId = "";

  type Kind = "exam" | "problems";
  const slugOf = (kind: Kind) => (kind === "exam" ? tag : problemSlug);
  const pageOf = (kind: Kind) => (kind === "exam" ? `/assessments/${tag}/readiness` : `/problems/${problemSlug}`);
  const routes = {
    exam: {
      launch: () => import("@/app/api/exam/seb-launch/[slug]/route"),
      config: () => import("@/app/api/exam/seb-config/[slug]/route"),
      start: () => import("@/app/api/exam/seb-start/[slug]/route"),
    },
    problems: {
      launch: () => import("@/app/api/problems/seb-launch/[slug]/route"),
      config: () => import("@/app/api/problems/seb-config/[slug]/route"),
      start: () => import("@/app/api/problems/seb-start/[slug]/route"),
    },
  };
  const params = (slug: string) => ({ params: Promise.resolve({ slug }) });

  /** The student's usual browser: signs in and presses the button. */
  async function press(kind: Kind, slug = slugOf(kind)): Promise<Response> {
    const route = await routes[kind].launch();
    return route.POST(new Request(`${ORIGIN}/api/${kind}/seb-launch/${slug}`, { method: "POST" }), params(slug));
  }
  async function pressed(kind: Kind): Promise<string> {
    h.jar.clear();
    await session.createSession(studentId, "Chrome", "GOOGLE");
    const response = await press(kind);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return ((await response.json()) as { launchUrl: string }).launchUrl;
  }

  /** What Safe Exam Browser works out from the link: the URL it opens first, and its Config Key. */
  async function seb(kind: Kind, launchUrl: string): Promise<{ startUrl: string; configKey: string }> {
    expect(launchUrl).toMatch(/^seb:\/\//);
    h.jar.clear();
    const url = launchUrl.replace(/^seb:/, "http:");
    const route = await routes[kind].config();
    const file = await route.GET(new Request(url, { headers: { host: "rec.example" } }), params(slugOf(kind)));
    expect(file.status, "the file is served with the code on the link").toBe(200);
    const xml = await file.text();
    const query = new URL(url).search;
    const at = query.lastIndexOf("?");
    expect(at).toBeGreaterThan(0);
    const code = query.slice(at);
    expect(xml, "the code is not a setting").not.toContain(code.slice(8));
    expect(xml).toContain("<key>startURLAppendQueryParameter</key>\n  <true/>");
    const startUrl = /<key>startURL<\/key>\s*<string>([^<]+)<\/string>/.exec(xml)![1]!;
    expect(startUrl).not.toContain("?");
    const options =
      kind === "exam" ? shared.sebConfigOptionsFor(ORIGIN, tag) : shared.sebProblemConfigOptions(ORIGIN, problemSlug);
    expect(xml).toBe(shared.buildSebConfig(options));
    return { startUrl: startUrl + code, configKey: shared.sebConfigKey(options, sha256) };
  }

  async function open(kind: Kind, url: string, configKey: string | null, slug = slugOf(kind)): Promise<string> {
    const route = await routes[kind].start();
    const headers = new Headers({ host: "rec.example" });
    if (configKey) headers.set(shared.SEB_CONFIG_KEY_HEADER, sha256(url + configKey));
    const response = await route.GET(new Request(url, { headers }), params(slug));
    expect(response.status).toBe(303);
    return response.headers.get("location")!;
  }

  const signedInAs = async () => (await session.getCurrentUser())?.id ?? null;
  const actions = async () =>
    (
      await db.auditLog.findMany({
        where: { action: { startsWith: "exam.seb." }, entityId: { in: [paperId, problemId] } },
        orderBy: { createdAt: "asc" },
        select: { action: true },
      })
    ).map((row) => row.action);

  async function clear(): Promise<void> {
    await db.auditLog.deleteMany({ where: { entityId: { in: [paperId, problemId] } } });
    await db.$executeRawUnsafe(
      `DELETE FROM "AuditLog" WHERE "entityType" = 'AssessmentAttempt' AND "entityId" IN (SELECT id FROM "AssessmentAttempt" WHERE "assessmentId" = $1)`,
      paperId,
    );
    await db.$transaction([
      db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" DISABLE TRIGGER "AssessmentAttempt_machine"`),
      db.$executeRawUnsafe(`DELETE FROM "AssessmentAttempt" WHERE "assessmentId" = $1`, paperId),
      db.$executeRawUnsafe(`ALTER TABLE "public"."AssessmentAttempt" ENABLE TRIGGER "AssessmentAttempt_machine"`),
    ]);
    await db.session.deleteMany({ where: { userId: studentId } });
    await db.sebLaunch.deleteMany({ where: { userId: studentId } });
  }

  beforeAll(async () => {
    const { createPrismaClient } = await import("@recx/db");
    db = createPrismaClient({ url: process.env.DATABASE_URL!, log: [] });
    shared = await import("@recx/shared");
    session = await import("@/lib/auth/session");
    const person = (who: string, role: "ADMIN" | "STUDENT") =>
      db.user.create({
        data: { collegeId: `${tag}-${who}`, email: `${tag}-${who}@rec-code.example`, firstName: "Seb", lastName: who, handle: `${tag}-${who}`, role },
        select: { id: true },
      });
    staffId = (await person("staff", "ADMIN")).id;
    studentId = (await person("student", "STUDENT")).id;
    const paper = await db.assessment.create({
      data: {
        slug: tag,
        title: "A paper sat in Safe Exam Browser",
        instructions: "Answer it.",
        status: "OPEN",
        proctorMode: "KIOSK_SEB",
        opensAt: new Date(Date.now() - 3_600_000),
        closesAt: new Date(Date.now() + 3_600_000),
        durationSec: 3_600,
        maxAttempts: 1,
        createdById: staffId,
      } as never,
      select: { id: true },
    });
    paperId = paper.id;
    await db.assessmentMcq.create({
      data: { assessmentId: paperId, position: 1, stem: "Which is a stable sort?", options: ["Quicksort", "Merge sort"], correctIndex: 1, points: 1 } as never,
    });
    problemId = (
      await db.problem.create({
        data: { slug: problemSlug, displayCode: await freeDisplayCode(db), title: "In Safe Exam Browser", difficulty: "EASY", status: "PUBLISHED", lockdown: "SEB" },
        select: { id: true },
      })
    ).id;
    const { recordConsent } = await import("@/lib/exam/consent");
    await recordConsent({ userId: studentId, assessmentId: paperId, ipHash: null });
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    try {
      await clear();
      await db.$transaction([
        db.$executeRawUnsafe(`ALTER TABLE "ConsentRecord" DISABLE TRIGGER "ConsentRecord_append_only"`),
        db.$executeRawUnsafe(`DELETE FROM "ConsentRecord" WHERE "assessmentId" = $1`, paperId),
        db.$executeRawUnsafe(`ALTER TABLE "ConsentRecord" ENABLE TRIGGER "ConsentRecord_append_only"`),
        db.$executeRawUnsafe(`DELETE FROM "AssessmentMcq" WHERE "assessmentId" = $1`, paperId),
        db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" DISABLE TRIGGER "Assessment_published_immutable"`),
        db.$executeRawUnsafe(`DELETE FROM "Assessment" WHERE id = $1`, paperId),
        db.$executeRawUnsafe(`ALTER TABLE "public"."Assessment" ENABLE TRIGGER "Assessment_published_immutable"`),
      ]);
      await db.problem.deleteMany({ where: { id: problemId } });
      await db.user.deleteMany({ where: { id: { in: [staffId, studentId] } } });
    } finally {
      await db.$disconnect();
    }
  }, 90_000);

  beforeEach(async () => {
    h.jar.clear();
    h.ip = "10.1.1.1";
    await clear();
  });

  it.each(["exam", "problems"] as const)("signs the window in and lands on the page (%s)", async (kind) => {
    const { startUrl, configKey } = await seb(kind, await pressed(kind));
    expect(await signedInAs(), "Safe Exam Browser starts with no cookies").toBeNull();
    expect(await open(kind, startUrl, configKey)).toBe(pageOf(kind));
    expect(await signedInAs()).toBe(studentId);

    const window = await db.session.findFirstOrThrow({ where: { userId: studentId, sebLaunch: { isNot: null } } });
    expect(window).toMatchObject({ renewable: false, signedInBy: "EXAM_BROWSER", userAgent: "Safe Exam Browser" });
    const hours = (window.expiresAt.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(kind === "exam" ? 4.9 : 3.9);
    expect(hours).toBeLessThan(kind === "exam" ? 5.1 : 4.1);
    expect(await actions()).toEqual(["exam.seb.launch_minted", "exam.seb.launch_used"]);

    // Stored as a digest, and never written to the audit log.
    const code = new URL(startUrl).searchParams.get("launch")!;
    const row = await db.sebLaunch.findFirstOrThrow({ where: { userId: studentId } });
    expect(row.codeHash).toBe(sha256(code));
    expect(JSON.stringify([row, await db.auditLog.findMany({ where: { entityId: { in: [paperId, problemId] } }, select: { metadata: true } })])).not.toContain(code);
  });

  it("does nothing in an ordinary browser, and the code still works in the right one", async () => {
    const { startUrl, configKey } = await seb("exam", await pressed("exam"));
    const login = `/login?next=${encodeURIComponent(pageOf("exam"))}`;
    expect(await open("exam", startUrl, null)).toBe(`${login}&error=seb-only`);
    // Another settings file: the problem's own key, which is a real one.
    const other = shared.sebConfigKey(shared.sebProblemConfigOptions(ORIGIN, problemSlug), sha256);
    expect(await open("exam", startUrl, other)).toBe(`${login}&error=seb-settings`);
    // The right key over a different URL: a header copied from another request.
    const headers = new Headers({ host: "rec.example", [shared.SEB_CONFIG_KEY_HEADER]: sha256(ORIGIN + pageOf("exam") + configKey) });
    const { GET } = await routes.exam.start();
    expect((await GET(new Request(startUrl, { headers }), params(tag))).headers.get("location")).toContain("seb-settings");

    expect(await signedInAs()).toBeNull();
    expect(await db.session.count({ where: { userId: studentId, sebLaunch: { isNot: null } } })).toBe(0);
    expect(await actions()).toEqual(["exam.seb.launch_minted", ...Array(3).fill("exam.seb.launch_refused")]);
    expect(await open("exam", startUrl, configKey)).toBe(pageOf("exam"));
    expect(await signedInAs()).toBe(studentId);
  });

  it("works once", async () => {
    const { startUrl, configKey } = await seb("exam", await pressed("exam"));
    // At the same moment, too.
    const together = await Promise.all([open("exam", startUrl, configKey), open("exam", startUrl, configKey)]);
    expect(await db.session.count({ where: { userId: studentId, sebLaunch: { isNot: null } } })).toBe(1);
    expect(together).toContain(pageOf("exam"));
    // Reloading the start URL inside the signed-in window just goes back to the page.
    expect(await open("exam", startUrl, configKey)).toBe(pageOf("exam"));
    h.jar.clear();
    expect(await open("exam", startUrl, configKey)).toContain("error=seb-expired");
    expect(await signedInAs()).toBeNull();
    expect(await actions()).toContain("exam.seb.launch_reused");
  });

  it("expires, and is cancelled by signing out", async () => {
    let { startUrl, configKey } = await seb("exam", await pressed("exam"));
    await db.sebLaunch.updateMany({
      where: { userId: studentId },
      data: { createdAt: new Date(Date.now() - 400_000), expiresAt: new Date(Date.now() - 1_000) },
    });
    expect(await open("exam", startUrl, configKey)).toContain("error=seb-expired");

    ({ startUrl, configKey } = await seb("exam", await pressed("exam")));
    expect(await db.sebLaunch.count({ where: { userId: studentId } }), "the expired code is cleared away").toBe(1);
    await session.destroyAllSessions(studentId);
    expect(await open("exam", startUrl, configKey)).toContain("error=seb-expired");
    expect(await signedInAs()).toBeNull();
  });

  it("opens only the paper or problem it was made for", async () => {
    const forPaper = await seb("exam", await pressed("exam"));
    const code = new URL(forPaper.startUrl).search;
    const problemKey = shared.sebConfigKey(shared.sebProblemConfigOptions(ORIGIN, problemSlug), sha256);
    expect(await open("problems", `${ORIGIN}/api/problems/seb-start/${problemSlug}${code}`, problemKey)).toBe("/login?error=seb-expired");
    const elsewhere = `${tag}-other`;
    const elsewhereKey = shared.sebConfigKey(shared.sebConfigOptionsFor(ORIGIN, elsewhere), sha256);
    expect(await open("exam", `${ORIGIN}/api/exam/seb-start/${elsewhere}${code}`, elsewhereKey, elsewhere)).toContain("seb-expired");
    expect(await signedInAs()).toBeNull();
  });

  it("a file opened by hand, and codes nobody made, sign nobody in", async () => {
    const start = `${ORIGIN}/api/exam/seb-start/${tag}`;
    expect(await open("exam", start, null)).toBe(pageOf("exam"));
    for (const code of ["", "x", "a".repeat(43), "a".repeat(5000), "%00"]) {
      expect(await open("exam", `${start}?launch=${code}`, null)).toContain("error=seb-expired");
    }
    const { GET } = await routes.exam.start();
    expect((await GET(new Request(start), params("..%2F..//evil.example"))).status).toBe(404);
    expect(await signedInAs()).toBeNull();
  });

  it("is made only for a signed-in student, and only for what is in Safe Exam Browser", async () => {
    expect((await press("exam")).status).toBe(401);
    expect((await press("problems")).status).toBe(401);
    await session.createSession(studentId, "Chrome", "GOOGLE");
    expect((await press("exam", `${tag}-none`)).status).toBe(404);
    await db.problem.update({ where: { id: problemId }, data: { lockdown: "RECX" } });
    expect((await press("problems")).status).toBe(404);
    await db.problem.update({ where: { id: problemId }, data: { lockdown: "SEB" } });
    expect(await db.sebLaunch.count({ where: { userId: studentId } })).toBe(0);
  });

  it("records a code used from another address", async () => {
    const { startUrl, configKey } = await seb("exam", await pressed("exam"));
    h.ip = "10.9.9.9";
    expect(await open("exam", startUrl, configKey)).toBe(pageOf("exam"));
    const used = await db.auditLog.findFirstOrThrow({ where: { action: "exam.seb.launch_used", entityId: paperId } });
    expect(used).toMatchObject({ targetUserId: studentId, metadata: { sameAddress: false } });
  });

  it("opening it again replaces the window, and handing in signs it out", async () => {
    const first = await seb("exam", await pressed("exam"));
    await open("exam", first.startUrl, first.configKey);
    const firstId = await session.currentSessionId();
    const second = await seb("exam", await pressed("exam"));
    await open("exam", second.startUrl, second.configKey);
    const windowId = (await session.currentSessionId())!;
    expect(await db.session.count({ where: { id: firstId! } })).toBe(0);

    const { startOrResumeAttempt } = await import("@/lib/exam/start");
    const url = `${ORIGIN}/api/exam/start/${tag}`;
    const started = await startOrResumeAttempt({
      request: new Request(url, {
        method: "POST",
        headers: { host: "rec.example", [shared.SEB_CONFIG_KEY_HEADER]: sha256(url + second.configKey) },
      }),
      slug: tag,
      userId: studentId,
      sessionId: windowId,
    });
    expect(started.ok, started.ok ? "" : started.message).toBe(true);
    const attempt = await db.assessmentAttempt.findFirstOrThrow({ where: { assessmentId: paperId } });

    // A window on a practice problem is not this paper's.
    const practice = await seb("problems", await pressed("problems"));
    await open("problems", practice.startUrl, practice.configKey);
    const practiceId = (await session.currentSessionId())!;

    const { autoSubmitOnFocusLimit } = await import("@/lib/exam/attempt");
    const handIn = () =>
      autoSubmitOnFocusLimit({ attemptId: attempt.id, userId: studentId, warnings: 1, maxWarnings: 1, now: new Date() });
    expect(await handIn()).toBe(true);
    expect(await db.session.count({ where: { id: windowId } }), "the exam window").toBe(0);
    expect(await db.session.count({ where: { id: practiceId } }), "the practice window").toBe(1);
    expect(await db.session.count({ where: { userId: studentId, signedInBy: "GOOGLE" } }), "the usual browser").toBe(3);
  });

  it("the database refuses a code, a row for nothing, and a session with no code spent", async () => {
    const row = { userId: studentId, assessmentId: paperId, codeHash: "a".repeat(64), mintedInSessionId: "s", expiresAt: new Date(Date.now() + 60_000) };
    await expect(db.sebLaunch.create({ data: { ...row, codeHash: "not-a-digest" } })).rejects.toThrow(/code_is_a_digest/);
    await expect(db.sebLaunch.create({ data: { ...row, problemId } })).rejects.toThrow(/one_target/);
    await expect(db.sebLaunch.create({ data: { ...row, assessmentId: null } })).rejects.toThrow(/one_target/);
    await session.createSession(studentId);
    await expect(db.sebLaunch.create({ data: { ...row, sessionId: (await session.currentSessionId())! } })).rejects.toThrow(/session_implies_spent/);
  });
});

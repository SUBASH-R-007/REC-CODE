import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * No full mock reaches a student until an admin adds it (December 2026).
 *
 * Against recx_test, through the real student queries and the real admin
 * action:
 *   * a published pattern is hidden by default — not on the hub, no cover
 *     page, and Start says it is not available;
 *   * showing one the published bank cannot fill is refused, with the
 *     shortfall in words, and leaves it hidden;
 *   * once shown, the hub and the cover page have it;
 *   * hiding it again stops new sittings, but a student with a sitting
 *     already under way still sees it and can resume it.
 *
 * Every row is tagged and deleted afterwards; the sitting here is never
 * finished, because a scored MockAttempt can never be deleted.
 *
 * Opt-in: RECX_DB_TESTS=1.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";

vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
    process.env.IP_HASH_PEPPER ??= "mock-visibility-test-pepper";
  }
});

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, set: () => undefined, delete: () => undefined }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined, revalidateTag: () => undefined }));

let actorId = "";
vi.mock("@/lib/auth/guards", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/guards")>();
  return { ...actual, requireActionRole: async () => ({ id: actorId, role: "ADMIN" as const }) };
});

describe.skipIf(!ENABLED)("which full mocks students see, against recx_test", () => {
  const tag = `mockvis-${randomBytes(4).toString("hex")}`;
  let db: (typeof import("@/lib/db"))["db"];
  let queries: typeof import("@/server/queries/aptitude");
  let start: typeof import("@/lib/aptitude/start");
  let setMockPatternVisibility: (typeof import("@/server/actions/admin-aptitude"))["setMockPatternVisibility"];
  const userIds: string[] = [];
  let studentId = "";
  let patternId = "";
  const slug = `${tag}-pattern`;

  async function user(suffix: string, role: "STUDENT" | "ADMIN"): Promise<string> {
    const row = await db.user.create({
      data: {
        collegeId: `${tag}-${suffix}`.toUpperCase().slice(0, 32),
        email: `${tag}-${suffix}@rajalakshmi.edu.invalid`,
        firstName: "Mock",
        lastName: suffix,
        handle: `${tag}-${suffix}`.slice(0, 30),
        role,
        status: "ACTIVE",
        passwordHash: null,
      },
      select: { id: true },
    });
    userIds.push(row.id);
    return row.id;
  }

  const onHub = async (userId: string) =>
    (await queries.patternCardsFor(userId)).some((card) => card.slug === slug);
  const visible = async () =>
    (await db.mockPattern.findUniqueOrThrow({ where: { id: patternId }, select: { visibleToStudents: true } }))
      .visibleToStudents;

  beforeAll(async () => {
    ({ db } = await import("@/lib/db"));
    queries = await import("@/server/queries/aptitude");
    start = await import("@/lib/aptitude/start");
    ({ setMockPatternVisibility } = await import("@/server/actions/admin-aptitude"));
    studentId = await user("student", "STUDENT");
    actorId = await user("admin", "ADMIN");

    // One section asking for more PERCENTAGES questions than the published
    // bank holds, so the paper cannot be filled whatever else recx_test has.
    const available = await db.aptitudeQuestion.count({ where: { status: "PUBLISHED", topic: "PERCENTAGES" } });
    const wanted = available + 1;
    const pattern = await db.mockPattern.create({
      data: {
        slug,
        name: "Visibility pattern",
        funnelLabel: "A visibility-suite funnel",
        sourceNote: "Written for the visibility suite, 2026.",
        description: "A pattern used by the visibility suite; it models nobody and is deleted afterwards.",
      },
      select: { id: true },
    });
    patternId = pattern.id;
    await db.aptitudeSection.create({
      data: {
        patternId,
        position: 1,
        key: "quantitative",
        label: "Quantitative aptitude",
        area: "QUANTITATIVE",
        topicMix: [{ topic: "PERCENTAGES", count: wanted }],
        questionCount: wanted,
        timeLimitSec: 600,
      },
    });
    await db.mockPattern.update({ where: { id: patternId }, data: { status: "PUBLISHED" } });
  }, 120_000);

  afterAll(async () => {
    if (!ENABLED || !db) return;
    if (patternId) {
      await db.mockAttempt.deleteMany({ where: { patternId } });
      // A published pattern cannot lose its last section.
      await db.mockPattern.update({ where: { id: patternId }, data: { status: "DRAFT" } });
      await db.aptitudeSection.deleteMany({ where: { patternId } });
      await db.mockPattern.delete({ where: { id: patternId } });
    }
    if (userIds.length > 0) {
      await db.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
    }
  }, 120_000);

  it("hides a published pattern until an admin adds it", async () => {
    expect(await visible()).toBe(false);
    expect(await onHub(studentId)).toBe(false);
    expect(await queries.patternCoverFor(slug, studentId)).toBeNull();
    await expect(start.startOrResumeMock({ userId: studentId, slug, now: new Date() })).rejects.toThrow(
      /not available/i,
    );
  }, 120_000);

  it("refuses to show a mock the published bank cannot fill, and says what is short", async () => {
    const result = await setMockPatternVisibility({ patternId, visible: true });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatch(/Students cannot sit this mock yet/);
      expect(result.error).toMatch(/PERCENTAGES/);
    }
    expect(await visible()).toBe(false);
    expect(await start.patternFillProblem(patternId)).toMatch(/needs \d+ PERCENTAGES and has \d+/);
  }, 120_000);

  it("shows a mock once added, and hiding it again removes it from the hub", async () => {
    // Added past the fill check, which the test above proves on its own: the
    // bank here is short on purpose, and the question is what a student sees.
    await db.mockPattern.update({ where: { id: patternId }, data: { visibleToStudents: true } });
    expect(await onHub(studentId)).toBe(true);
    expect(await queries.patternCoverFor(slug, studentId)).not.toBeNull();

    const hidden = await setMockPatternVisibility({ patternId, visible: false });
    expect(hidden.ok).toBe(true);
    expect(await visible()).toBe(false);
    expect(await onHub(studentId)).toBe(false);

    const audit = await db.auditLog.findFirst({
      where: { actorId, action: "aptitude.mock.hidden", entityId: patternId },
      select: { id: true },
    });
    expect(audit).not.toBeNull();
  }, 120_000);

  it("lets a sitting already under way finish after the mock is hidden", async () => {
    const now = new Date();
    const sitting = await db.mockAttempt.create({
      data: { patternId, userId: studentId, seed: 1, expiresAt: new Date(now.getTime() + 600_000), layout: { sections: [] } },
      select: { id: true },
    });
    const otherStudent = await user("other", "STUDENT");

    expect(await onHub(studentId)).toBe(true);
    expect(await queries.patternCoverFor(slug, studentId)).not.toBeNull();
    await expect(start.startOrResumeMock({ userId: studentId, slug, now })).resolves.toEqual({
      attemptId: sitting.id,
      resumed: true,
    });
    // Nobody else can start one.
    expect(await onHub(otherStudent)).toBe(false);
    await expect(start.startOrResumeMock({ userId: otherStudent, slug, now })).rejects.toThrow(/not available/i);
  }, 120_000);
});

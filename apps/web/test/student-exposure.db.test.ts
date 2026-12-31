import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { LANGUAGE_CATALOG } from "@recx/shared";
import { collectStrings } from "./support/collect-strings";

/**
 * Phase 4 gate, runtime half: "no STUDENT-reachable route can return a
 * non-sample test file or a ReferenceSolution.source" (gate-tests §4.3 D2;
 * the static half is tests/repo/student-exposure.test.ts).
 *
 * A published, frozen CHECKER problem carries canary strings in every place
 * a student must never see: hidden test input and output (inline), a hidden
 * test held only in the test-data store (storageKey), the cpp20 AC and py312
 * WA reference sources, the checker source, and the statement of an open
 * draft revision (plus a never-published draft problem). Student S has a
 * DONE WA submission whose stored jsonb hidden entry is deliberately
 * polluted with in/out/input/expected/stdout keys, sample-only
 * SubmissionTestDetail rows, a DONE RunRequest (also polluted), a bookmark,
 * a note, activity, a solved-status row and two study-plan memberships.
 *
 * As S the test then calls:
 *   - every exported method of every src/app/**\/route.ts (ROUTE_CALLS must
 *     cover the glob); api/judge/* without node headers must refuse (401 or
 *     426), and POST /api/admin/problems/import must answer 403;
 *   - every export of the non-admin, non-super src/server/queries/*.ts
 *     modules (QUERY_CALLS, or NOT_PROBLEM_SCOPED with a reason);
 *   - every student page, layout, loading and not-found entry (PAGE_CALLS,
 *     or PAGE_SKIPS with a reason), rendered by awaiting the component and
 *     expanding its async children (test/support/collect-strings.ts);
 *   - every export of every server-action module: the self-service ones with
 *     fixture inputs, every other one must refuse S with exactly Forbidden.
 *
 * Every output goes through JSON.stringify (pages: their collected strings)
 * and must contain no secret canary. Positive controls: the workspace output
 * contains the SAMPLE canary, and the submission view drops the polluted keys.
 *
 * Opt-in: RECX_DB_TESTS=1 (RECX_TEST_DATABASE_URL overrides the URL; it must
 * name a *_test database). Redis, the judge queue, the test-data store,
 * audit and rate limits are fakes; the session is S.
 */
const ENABLED = process.env.RECX_DB_TESTS === "1";
const TEST_URL = process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";

const h = vi.hoisted(() => {
  if (process.env.RECX_DB_TESTS === "1") {
    process.env.DATABASE_URL =
      process.env.RECX_TEST_DATABASE_URL ?? "postgresql://recx:recx-dev-only@127.0.0.1:5433/recx_test";
  }
  /**
   * Phase 9f. `env()` is parsed as a whole on first access, so a module that
   * reads one variable fails on a missing unrelated one. Without these,
   * `profile-export#createProfileExport` threw on IP_HASH_PEPPER before it
   * built a payload — the sweep still passed, because an action that errors
   * leaks no canary, but it was checking nothing. These make the happy path
   * actually run, which is the only version of this test worth having: the
   * payload it signs is built from the fixture's own rows, canaries and all.
   */
  process.env.IP_HASH_PEPPER ??= "exposure-test-pepper-16+";
  process.env.EXPORT_SIGNING_SECRET ??= "exposure-test-export-signing-secret-32+";
  class RedirectSentinel extends Error {
    constructor(readonly url: string) {
      super(`NEXT_REDIRECT ${url}`);
      this.name = "RedirectSentinel";
    }
  }
  class NotFoundSentinel extends Error {
    constructor() {
      super("NEXT_NOT_FOUND");
      this.name = "NotFoundSentinel";
    }
  }
  const objects = new Map<string, Buffer>();
  return {
    RedirectSentinel,
    NotFoundSentinel,
    state: { user: null as Record<string, unknown> | null },
    /**
     * S is sitting a paper that holds the workspace problem, so the real
     * workspace refuses it (lib/exam/live-sitting.ts). The page sweep renders
     * it both ways: as it is, and once more with the sitting set aside, for
     * the positive control on the sample input.
     */
    liveSittingOff: false,
    enqueued: [] as { kind: string; id: string; lane: string }[],
    store: {
      driver: "local" as const,
      async put(key: string, bytes: Buffer) {
        objects.set(key, bytes);
      },
      async get(key: string) {
        const bytes = objects.get(key);
        if (!bytes) throw new Error(`missing ${key}`);
        return bytes;
      },
      async exists(key: string) {
        return objects.has(key);
      },
      async stream(key: string): Promise<ReadableStream<Uint8Array>> {
        return new Blob([new Uint8Array(objects.get(key) ?? Buffer.alloc(0))]).stream();
      },
    },
  };
});

vi.mock("next/navigation", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  redirect: (url: string) => {
    throw new h.RedirectSentinel(url);
  },
  permanentRedirect: (url: string) => {
    throw new h.RedirectSentinel(url);
  },
  notFound: () => {
    throw new h.NotFoundSentinel();
  },
}));
vi.mock("next/headers", () => {
  const jar = {
    get: () => undefined,
    getAll: () => [],
    has: () => false,
    set: () => undefined,
    delete: () => undefined,
  };
  return {
    cookies: async () => jar,
    headers: async () => new Headers({ host: "localhost", "user-agent": "student-exposure-test" }),
    draftMode: async () => ({ isEnabled: false }),
  };
});
vi.mock("next/cache", () => ({
  unstable_cache: <T>(fn: T) => fn,
  revalidatePath: () => undefined,
  revalidateTag: () => undefined,
}));
vi.mock("next/font/google", () => {
  const font = () => ({ className: "font", variable: "--font", style: { fontFamily: "font" } });
  return { Inter: font, Sora: font };
});
vi.mock("@/lib/auth/session", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  getCurrentUser: async () => h.state.user,
  currentSessionId: async () => null,
  createSession: async () => undefined,
  destroySession: async () => undefined,
  destroyAllSessions: async () => undefined,
}));
vi.mock("@/lib/redis", () => ({
  redis: () => ({
    publish: async () => 1,
    status: "ready",
  }),
  newSubscriber: () => {
    throw new Error("no Redis in this test");
  },
}));
vi.mock("@/lib/rate-limit", async (importActual) => ({
  ...(await importActual<Record<string, unknown>>()),
  hitRateLimit: async (name: string) => ({ allowed: true, remaining: 99, retryAfterMs: 0, key: name, member: "m", failedOpen: false }),
  releaseRateLimit: async () => undefined,
  resetRateLimit: async () => undefined,
}));
vi.mock("@/lib/exam/live-sitting", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/exam/live-sitting")>();
  return {
    ...actual,
    problemInLiveSitting: (...args: Parameters<typeof actual.problemInLiveSitting>) =>
      h.liveSittingOff ? Promise.resolve(false) : actual.problemInLiveSitting(...args),
  };
});
vi.mock("@/lib/judge/queue", () => ({
  enqueueJudge: async (kind: string, id: string, lane: string) => {
    h.enqueued.push({ kind, id, lane });
    return true;
  },
}));
vi.mock("@/lib/testdata/store", () => ({ getTestDataStore: () => h.store }));
vi.mock("@/lib/audit", () => ({ audit: async () => undefined, auditMany: async () => undefined }));
vi.mock("@/lib/ip", () => ({
  requestIp: async () => null,
  requestIpHash: async () => null,
  hashIp: () => "x",
  hashUserAgent: () => "ua",
}));

const SRC = path.resolve(__dirname, "../src");
const APP = path.join(SRC, "app");

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** Repo-style path relative to src/app, posix separators. */
const appRel = (full: string) => path.relative(APP, full).split(path.sep).join("/");

const appFiles = walk(APP).map(appRel);
const routeFiles = appFiles.filter((f) => f.endsWith("/route.ts")).sort();
const ENTRY = /(?:^|\/)(?:page|layout|loading|error|global-error|not-found|template|default)\.tsx?$/;
/**
 * Every app entry a STUDENT can reach. The staff trees are excluded: they are
 * swept by apps/web/test/capability-matrix.test.ts, which renders each of
 * them as every role and asserts the guard sends the wrong ones away.
 *
 * Phase 9d added `placement-cell/` and `mentor/`. `(student)/placement/` is
 * NOT excluded — that is the student's own card and belongs in this sweep.
 */
const STAFF_TREES = /^(?:admin|super|api|placement-cell|mentor)\//;
const studentEntries = appFiles.filter((f) => ENTRY.test(f) && !STAFF_TREES.test(f)).sort();
const isClientModule = (rel: string) => /^\s*["']use client["']/.test(readFileSync(path.join(APP, rel), "utf8"));

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

type Loaded = Record<string, unknown>;
const load = (abs: string) => import(/* @vite-ignore */ abs) as Promise<Loaded>;

describe.skipIf(!ENABLED)("student exposure canaries against recx_test", () => {
  const tag = `sx-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const C = {
    hiddenIn: `HIDDEN-IN-${tag}`,
    hiddenOut: `HIDDEN-OUT-${tag}`,
    hiddenBig: `HIDDEN-BIG-${tag}`,
    refSrc: `REF-SRC-${tag}`,
    checkerSrc: `CHECKER-SRC-${tag}`,
    draftStmt: `DRAFT-STMT-${tag}`,
    sampleIn: `SAMPLE-IN-${tag}`,
    // Phase 7: the worked explanation is the aptitude answer key's twin. A
    // student may read it only AFTER they have committed an answer, so it is
    // a secret everywhere the canary sweep goes.
    aptExplain: `APT-EXPLAIN-${tag}`,
  };
  const SECRETS = [C.hiddenIn, C.hiddenOut, C.hiddenBig, C.refSrc, C.checkerSrc, C.draftStmt, C.aptExplain];

  let db: (typeof import("@/lib/db"))["db"];
  let boardModel: typeof import("@/components/leaderboard/model");
  let catalogFilters: typeof import("@/components/problems/catalog-filters");
  const ids = {
    user: "",
    handle: "",
    problem: "",
    slug: `${tag}-p`,
    draftProblem: "",
    draftSlug: `${tag}-d`,
    live: "",
    draft: "",
    submission: "",
    run: "",
    note: "",
    sheet: "",
    track: "",
    sheetSlug: `${tag}-sheet`,
    trackSlug: `${tag}-track`,
    contest: "",
    contestSlug: `${tag}-contest`,
    contestProblem: "",
    assessment: "",
    assessmentSlug: `${tag}-exam`,
    assessmentProblem: "",
    examSession: "",
    attempt: "",
    submitAttempt: "",
    cpp20Config: "",
    aptitudeQuestion: "",
    aptitudeQuizQuestion: "",
    aptitudeQuiz: "",
    aptitudeQuizFinished: "",
    aptitudeQuizAttempt: "",
    aptitudePattern: "",
    aptitudePatternSlug: `${tag}-mock`,
    aptitudeSection: "",
    mockAttempt: "",
    course: "",
    courseSlug: `${tag}-course`,
    courseDocument: "",
    courseQuiz: "",
    courseProblemItem: "",
  };
  /**
   * The attempt token S holds, so the heartbeat's AUTHENTICATED path is the
   * one the canary sweep calls. A refused heartbeat proves nothing: it never
   * reads the paper.
   */
  const ATTEMPT_TOKEN = `${tag}-attempt-token`;
  const blobShas: string[] = [];
  const createdNoteIds: string[] = [];

  /** Every output checked, with where it came from. */
  const outputs: { where: string; text: string }[] = [];
  const record = (where: string, value: unknown) => {
    const text = typeof value === "string" ? value : JSON.stringify(value, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
    outputs.push({ where, text: text ?? "" });
    return text ?? "";
  };
  const leaks = (text: string) => SECRETS.filter((s) => text.includes(s));

  /**
   * The ONE place a student may legitimately meet the worked explanation: the
   * practice action, on the same round trip in which it committed their
   * answer. SPEC §5's design is "the explanation enters the DOM only after
   * the answer is committed", and an action that has just written the answer
   * is exactly that moment — the check lives in the write rather than in a
   * later read that would have to re-establish it.
   *
   * Recorded here rather than exempted, so the sweep ALSO fails if the
   * explanation stops being returned. A positive control is stronger than a
   * hole.
   */
  const EXPLANATION_CARRIER = "action aptitude#answerPractice";

  beforeAll(async () => {
    if (!new URL(TEST_URL).pathname.endsWith("_test")) {
      throw new Error(`Refusing to run against a non-test database: ${new URL(TEST_URL).pathname}`);
    }
    db = (await import("@/lib/db")).db;
    boardModel = await import("@/components/leaderboard/model");
    catalogFilters = await import("@/components/problems/catalog-filters");
    const { ensureTestBlob } = await import("@/lib/testdata/blobs");
    const blob = async (text: string) => {
      const row = await ensureTestBlob(db, h.store, Buffer.from(text, "utf8"));
      blobShas.push(row.sha256);
      return row.sha256;
    };

    for (const key of ["cpp20", "py312"] as const) {
      const rt = LANGUAGE_CATALOG[key];
      const fields = { label: rt.label, version: rt.version, runtime: JSON.parse(JSON.stringify(rt)), enabled: true, isCurrent: true };
      const row = await db.languageConfig.upsert({
        where: { key_toolchainId: { key, toolchainId: rt.toolchainId } },
        create: { key, toolchainId: rt.toolchainId, ...fields },
        update: fields,
        select: { id: true },
      });
      if (key === "cpp20") ids.cpp20Config = row.id;
    }

    ids.handle = tag.replace(/-/g, "").slice(0, 24);
    const user = await db.user.create({
      data: {
        collegeId: tag.toUpperCase(),
        email: `${tag}@rec-code.example`,
        firstName: "Exposure",
        lastName: "Student",
        handle: ids.handle,
        role: "STUDENT",
        batchYear: 2027,
        departmentCode: "CSE",
        section: "A",
        visibility: "PUBLIC",
      },
    });
    ids.user = user.id;
    h.state.user = { ...user, impersonation: undefined };

    // ── the problem: tests, references, checker, help ──
    const sampleIn = await blob(`${C.sampleIn}\n`);
    const sampleOut = await blob(`SAMPLE-OUT-${tag}\n`);
    const hiddenIn = await blob(`${C.hiddenIn}\n`);
    const hiddenOut = await blob(`${C.hiddenOut}\n`);
    // > 64 KB: held only in the (fake) test-data store under storageKey.
    const big = await blob(`${C.hiddenBig}\n${"9 ".repeat(40_000)}\n`);
    const bigRow = await db.testBlob.findUniqueOrThrow({ where: { sha256: big }, select: { inline: true, storageKey: true } });
    expect(bigRow.inline).toBeNull();
    expect(bigRow.storageKey).toBeTruthy();
    const checker = await blob(`#include "testlib.h"\n// ${C.checkerSrc}\nint main(int argc, char* argv[]) { registerTestlibCmd(argc, argv); quitf(_ok, "ok"); }\n`);

    const problem = await db.problem.create({
      data: { slug: ids.slug, displayCode: `${tag}-P`.toUpperCase(), title: `Exposure ${tag}`, difficulty: "EASY" },
      select: { id: true },
    });
    ids.problem = problem.id;
    const versionData = (revision: number, statementMd: string) => ({
      problemId: problem.id,
      revision,
      title: `Exposure ${tag}`,
      difficulty: "EASY" as const,
      statementMd,
      ioMode: "STDIN" as const,
      compareMode: "CHECKER" as const,
      scoringMode: "ICPC" as const,
      timeLimitMs: 1000,
      checkerSha256: checker,
      testlibId: "testlib-0.9.41",
    });
    const live = await db.problemVersion.create({ data: versionData(1, `Read a line and echo it, ${tag}.`), select: { id: true } });
    ids.live = live.id;
    await db.testCase.createMany({
      data: [
        { problemVersionId: live.id, index: 0, isSample: true, inputSha256: sampleIn, outputSha256: sampleOut },
        { problemVersionId: live.id, index: 1, isSample: false, inputSha256: hiddenIn, outputSha256: hiddenOut },
        { problemVersionId: live.id, index: 2, isSample: false, inputSha256: big, outputSha256: hiddenOut },
      ],
    });
    await db.referenceSolution.createMany({
      data: [
        { problemVersionId: live.id, language: "cpp20", label: "model", source: `// ${C.refSrc}\nint main() { return 0; }\n`, expectedVerdict: "AC" },
        { problemVersionId: live.id, language: "py312", label: "wrong", source: `# ${C.refSrc}\nprint(input())\n`, expectedVerdict: "WA" },
      ],
    });
    await db.hint.createMany({
      data: [1, 2, 3].map((tier) => ({ problemVersionId: live.id, tier, contentMd: `Hint ${tier} for ${tag}.` })),
    });
    await db.editorial.create({ data: { problemVersionId: live.id, contentMd: `Editorial for ${tag}.` } });
    const now = new Date();
    await db.problemVersion.update({ where: { id: live.id }, data: { status: "PUBLISHED", frozenAt: now, publishedAt: now } });
    await db.problem.update({ where: { id: problem.id }, data: { status: "PUBLISHED", liveVersionId: live.id, version: 1 } });

    // An open draft revision of the same problem, and a never-published problem.
    const draft = await db.problemVersion.create({ data: versionData(2, `New statement ${C.draftStmt}`), select: { id: true } });
    ids.draft = draft.id;
    await db.testCase.create({
      data: { problemVersionId: draft.id, index: 0, isSample: true, inputSha256: sampleIn, outputSha256: sampleOut },
    });
    const draftProblem = await db.problem.create({
      data: { slug: ids.draftSlug, displayCode: `${tag}-D`.toUpperCase(), title: `Draft ${tag}`, difficulty: "EASY" },
      select: { id: true },
    });
    ids.draftProblem = draftProblem.id;
    await db.problemVersion.create({
      data: { ...versionData(1, `Unreleased ${C.draftStmt}`), problemId: draftProblem.id },
    });

    // ── S's history on the problem ──
    const polluted = { i: 1, v: "WA", ms: 3, kb: 9, in: C.hiddenIn, out: C.hiddenOut, input: C.hiddenIn, expected: C.hiddenOut, stdout: C.hiddenOut, stderr: C.hiddenIn };
    const submission = await db.submission.create({
      data: {
        userId: user.id,
        problemId: problem.id,
        problemVersionId: live.id,
        languageConfigId: ids.cpp20Config,
        language: "cpp20",
        status: "DONE",
        judgeState: "DONE",
        verdict: "WA",
        passedCases: 1,
        totalCases: 3,
        maxTimeMs: 3,
        maxMemoryKb: 9,
        firstFailedIndex: 1,
        testResults: [{ i: 0, v: "AC", ms: 2, kb: 8 }, polluted, { i: 2, v: "SKIPPED", ms: 0, kb: 0 }],
        sourceSha256: "1".repeat(64),
        sourceBytes: 24,
        judgedAt: now,
        source: { create: { source: "int main() { return 0; }\n" } },
        details: { create: [{ testIndex: 0, input: `${C.sampleIn}\n`, expected: `SAMPLE-OUT-${tag}\n`, stdout: `SAMPLE-OUT-${tag}\n`, stderr: "" }] },
      },
      select: { id: true },
    });
    ids.submission = submission.id;
    const run = await db.runRequest.create({
      data: {
        userId: user.id,
        problemVersionId: live.id,
        languageConfigId: ids.cpp20Config,
        language: "cpp20",
        source: "int main() { return 0; }\n",
        status: "DONE",
        judgeState: "DONE",
        verdict: "WA",
        result: [{ i: 0, v: "AC", ms: 2, kb: 8, stdout: `SAMPLE-OUT-${tag}\n` }, polluted],
        judgedAt: now,
        expiresAt: new Date(now.getTime() + 24 * 3_600_000),
      },
      select: { id: true },
    });
    ids.run = run.id;
    await db.bookmark.create({ data: { userId: user.id, problemId: problem.id } });
    const note = await db.note.create({ data: { userId: user.id, problemId: problem.id, title: `Note ${tag}`, contentMd: "My own note." }, select: { id: true } });
    ids.note = note.id;
    await db.problemActivity.create({ data: { userId: user.id, problemId: problem.id, activeSeconds: 120 } });
    await db.userProblemStatus.create({
      data: { userId: user.id, problemId: problem.id, status: "ATTEMPTED", attempts: 1, failedAttempts: 1, firstAttemptAt: now, lastAttemptAt: now },
    });
    for (const [kind, slug] of [["SHEET", ids.sheetSlug], ["TRACK", ids.trackSlug]] as const) {
      const plan = await db.studyPlan.create({
        data: { slug, kind, title: `Plan ${slug}`, description: "A test plan.", published: true, itemsTotal: 1 },
        select: { id: true },
      });
      const section = await db.studyPlanSection.create({ data: { planId: plan.id, title: "Section" }, select: { id: true } });
      await db.studyPlanItem.create({ data: { planId: plan.id, sectionId: section.id, problemId: problem.id } });
      if (kind === "SHEET") ids.sheet = plan.id;
      else ids.track = plan.id;
    }
    await db.studyPlanEnrollment.create({ data: { userId: user.id, planId: ids.sheet, itemsTotal: 1 } });

    /**
     * December 2026: a PUBLISHED course S is enrolled in, holding the canary
     * problem as a coding item, a ready document and a graded quiz. The
     * course pages and the quiz actions reach the problem, so they are swept
     * like every other path to it.
     */
    const course = await db.course.create({
      data: { slug: ids.courseSlug, title: `Course ${tag}`, description: "A test course.", status: "PUBLISHED", publishedAt: now },
      select: { id: true },
    });
    ids.course = course.id;
    const courseTopic = await db.courseTopic.create({ data: { courseId: course.id, position: 0, title: "Topic one" }, select: { id: true } });
    const docItem = await db.courseItem.create({
      data: {
        courseId: course.id,
        topicId: courseTopic.id,
        position: 0,
        kind: "MATERIAL",
        title: "Reading",
        material: {
          create: { kind: "DOCUMENT", fileName: "reading.pdf", mimeType: "application/pdf", bytes: 10, sha256: "0".repeat(64), state: "READY", pageCount: 2 },
        },
      },
      select: { id: true },
    });
    ids.courseDocument = docItem.id;
    const quizItem = await db.courseItem.create({
      data: {
        courseId: course.id,
        topicId: courseTopic.id,
        position: 1,
        kind: "QUIZ",
        title: "Check",
        quiz: {
          create: {
            mode: "GRADED",
            maxAttempts: 3,
            questions: { create: [{ position: 0, stem: "Two plus two?", options: ["3", "4"], correctIndexes: [1], points: 1 }] },
          },
        },
      },
      select: { id: true },
    });
    ids.courseQuiz = quizItem.id;
    const problemItem = await db.courseItem.create({
      data: { courseId: course.id, topicId: courseTopic.id, position: 2, kind: "PROBLEM", title: "Practice", problemId: problem.id },
      select: { id: true },
    });
    ids.courseProblemItem = problemItem.id;
    await db.courseEnrollment.create({ data: { courseId: course.id, userId: user.id } });

    // Phase 5: a RUNNING contest that pins the SAME frozen version carrying
    // every canary, with this student registered and on the board. The
    // contest queries reach a ProblemVersion, so they are a plausible leak
    // path and must be proved clean rather than assumed.
    const contest = await db.contest.create({
      data: {
        slug: ids.contestSlug,
        title: `Contest ${tag}`,
        rules: "Be quick.",
        kind: "ICPC",
        status: "RUNNING",
        startsAt: new Date(now.getTime() - 30 * 60_000),
        endsAt: new Date(now.getTime() + 90 * 60_000),
        freezeMinutes: 30,
        isRated: false,
        createdById: user.id,
      },
      select: { id: true },
    });
    ids.contest = contest.id;
    const contestProblem = await db.contestProblem.create({
      data: { contestId: contest.id, problemVersionId: ids.live, index: "A", points: 1 },
      select: { id: true },
    });
    ids.contestProblem = contestProblem.id;
    await db.contestRegistration.create({ data: { contestId: contest.id, userId: user.id, kind: "UNRATED" } });
    await db.contestProblemAttempt.create({
      data: { contestId: contest.id, userId: user.id, contestProblemId: contestProblem.id, wrongAttempts: 1 },
    });
    await db.contestStanding.create({
      data: { contestId: contest.id, userId: user.id, score: 0, penalty: 0, solved: 0, rank: 1 },
    });

    // Phase 6b: a live assessment attempt for this student, whose assessment
    // pins the SAME frozen version carrying every canary. The heartbeat
    // returns only a clock today, but it is the route an exam client calls
    // every ten seconds, and this is what fails if anyone ever makes it echo
    // the paper.
    const assessment = await db.assessment.create({
      data: {
        slug: ids.assessmentSlug,
        title: `Exam ${tag}`,
        instructions: "Answer the question.",
        status: "OPEN",
        proctorMode: "ADVISORY",
        opensAt: new Date(now.getTime() - 30 * 60_000),
        closesAt: new Date(now.getTime() + 4 * 60 * 60_000),
        durationSec: 3_600,
        // Room for three sittings: the heartbeat sweep's, the submit sweep's
        // (submitting finalises one), and the one the attempt PAGE starts when
        // the canary sweep renders it.
        maxAttempts: 5,
        createdById: user.id,
      },
      select: { id: true },
    });
    ids.assessment = assessment.id;
    const assessmentProblem = await db.assessmentProblem.create({
      data: { assessmentId: assessment.id, problemVersionId: ids.live, position: 1, points: 1 },
      select: { id: true },
    });
    ids.assessmentProblem = assessmentProblem.id;

    // Phase 7: a PUBLISHED aptitude question whose worked explanation is a
    // canary, and a PUBLISHED pattern whose single section draws on it. The
    // explanation and the answer key are the phase's student-unreachable
    // data, and this is the live half of
    // tests/repo/aptitude-answer-exposure.test.ts: the static fence proves no
    // student-reachable module SELECTS the key, and this one proves nothing a
    // student can actually call hands it back.
    const aptitudeQuestion = await db.aptitudeQuestion.create({
      data: {
        displayCode: `APT-${String(Math.floor(Math.random() * 90_000) + 10_000)}0001`,
        area: "QUANTITATIVE",
        topic: "PERCENTAGES",
        kind: "SINGLE_CHOICE",
        difficulty: "EASY",
        status: "PUBLISHED",
        publishedAt: new Date(now.getTime() - 60_000),
        stem: "What is 10% of 250?",
        options: ["25", "20", "30", "35"],
        correctOptionIndexes: [0],
        explanation: `${C.aptExplain} — ten percent is one tenth, so 250 divided by ten is 25.`,
        expectedSeconds: 45,
        origin: "FACULTY",
        contentHash: createHash("sha256").update(`${tag}-apt`).digest("hex"),
      },
      select: { id: true },
    });
    ids.aptitudeQuestion = aptitudeQuestion.id;
    // December 2026: an aptitude quiz S is taking, on a question of its own
    // that is kept for quizzes. Its working is the same CANARY, and the quiz
    // never shows its answers -- so neither the running attempt nor the
    // finished one before it may carry it.
    const quizQuestion = await db.aptitudeQuestion.create({
      data: {
        displayCode: `APT-${String(Math.floor(Math.random() * 90_000) + 10_000)}0002`,
        area: "QUANTITATIVE",
        topic: "PERCENTAGES",
        kind: "SINGLE_CHOICE",
        difficulty: "EASY",
        status: "PUBLISHED",
        publishedAt: new Date(now.getTime() - 60_000),
        quizOnly: true,
        stem: "What is 20% of 250?",
        options: ["50", "20", "30", "35"],
        correctOptionIndexes: [0],
        explanation: `${C.aptExplain} — twenty percent is one fifth, so 250 divided by five is 50.`,
        expectedSeconds: 45,
        origin: "FACULTY",
        contentHash: createHash("sha256").update(`${tag}-apt-quiz`).digest("hex"),
      },
      select: { id: true },
    });
    ids.aptitudeQuizQuestion = quizQuestion.id;
    const quizLayout = [{ q: quizQuestion.id, o: [0, 1, 2, 3] }];
    const aptitudeQuiz = await db.aptitudeQuiz.create({
      data: {
        title: `Quiz ${tag}`,
        status: "PUBLISHED",
        maxAttempts: null,
        showMarks: "AFTER_SUBMIT",
        showAnswers: "NEVER",
        restricted: true,
        createdById: user.id,
        questions: { create: { questionId: quizQuestion.id, position: 0 } },
      },
      select: { id: true },
    });
    ids.aptitudeQuiz = aptitudeQuiz.id;
    ids.aptitudeQuizFinished = (
      await db.aptitudeQuizAttempt.create({
        data: {
          quizId: aptitudeQuiz.id,
          userId: user.id,
          attemptNumber: 1,
          startedAt: new Date(now.getTime() - 120_000),
          layout: quizLayout,
          submittedAt: new Date(now.getTime() - 90_000),
          ending: "STUDENT",
          score: 0,
          maxScore: 1,
          percent: 0,
          unansweredCount: 1,
        },
        select: { id: true },
      })
    ).id;
    ids.aptitudeQuizAttempt = (
      await db.aptitudeQuizAttempt.create({
        data: { quizId: aptitudeQuiz.id, userId: user.id, attemptNumber: 2, startedAt: new Date(now.getTime() - 60_000), layout: quizLayout },
        select: { id: true },
      })
    ).id;

    const aptitudePattern = await db.mockPattern.create({
      data: {
        slug: ids.aptitudePatternSlug,
        name: `Mock ${tag}`,
        funnelLabel: "A canary-sweep funnel",
        sourceNote: "Written for the student-exposure canary sweep, 2026.",
        description: "A pattern the canary sweep sits; it models no company at all.",
      },
      select: { id: true },
    });
    ids.aptitudePattern = aptitudePattern.id;
    const aptitudeSection = await db.aptitudeSection.create({
      data: {
        patternId: aptitudePattern.id,
        position: 1,
        key: "quantitative",
        label: "Quantitative aptitude",
        area: "QUANTITATIVE",
        topicMix: [{ topic: "PERCENTAGES", count: 1 }],
        questionCount: 1,
        timeLimitSec: 600,
        cutoffPercent: 50,
        // Back navigation OFF, so the sweep exercises the restricted path.
        allowBackNavigation: false,
      },
      select: { id: true },
    });
    ids.aptitudeSection = aptitudeSection.id;
    await db.mockPattern.update({ where: { id: aptitudePattern.id }, data: { status: "PUBLISHED" } });

    // A sitting IN PROGRESS for S, so the four mock actions run against a
    // real paper instead of being refused before they read anything. A
    // refusal proves nothing: it never reaches the question. `startMock` is
    // idempotent, so the canary sweep's call RESUMES this one — which also
    // exercises the resume path.
    const mockStartedAt = new Date(now.getTime() - 60_000);
    const mockAttempt = await db.mockAttempt.create({
      data: {
        patternId: aptitudePattern.id,
        userId: user.id,
        attemptNumber: 1,
        seed: 20_261_019,
        startedAt: mockStartedAt,
        expiresAt: new Date(mockStartedAt.getTime() + 600_000),
        currentSectionPosition: 1,
        layout: {
          v: 1,
          sections: [
            {
              sectionId: aptitudeSection.id,
              key: "quantitative",
              position: 1,
              questions: [
                {
                  questionId: aptitudeQuestion.id,
                  index: 0,
                  topic: "PERCENTAGES",
                  optionOrder: [0, 1, 2, 3],
                  passageId: null,
                },
              ],
            },
          ],
        },
      },
      select: { id: true },
    });
    ids.mockAttempt = mockAttempt.id;
    await db.mockSectionState.create({
      data: {
        attemptId: mockAttempt.id,
        sectionId: aptitudeSection.id,
        position: 1,
        startedAt: mockStartedAt,
        endsAt: new Date(mockStartedAt.getTime() + 600_000),
      },
    });

    // A hall, so the invigilator SSE route has a session to be refused for.
    const examSession = await db.examSession.create({
      data: {
        assessmentId: assessment.id,
        label: `${tag}-hall`,
        startsAt: new Date(now.getTime() - 30 * 60_000),
        endsAt: new Date(now.getTime() + 2 * 60 * 60_000),
        createdById: user.id,
      },
      select: { id: true },
    });
    ids.examSession = examSession.id;
    const attempt = await db.assessmentAttempt.create({
      data: {
        assessmentId: assessment.id,
        userId: user.id,
        attemptNumber: 1,
        seed: 1,
        startedAt: new Date(now.getTime() - 10 * 60_000),
        expiresAt: new Date(now.getTime() + 50 * 60_000),
        // A REAL v1 layout pinning the canary-bearing frozen version. It used
        // to be a `{ order: [1] }` placeholder from before the format
        // existed, which nothing read; since Phase 12a the arena page parses
        // the layout to render, so rendering this fixture's arena threw
        // before it could be swept for canaries — exactly the page this
        // sweep most needs to see.
        layout: {
          v: 1,
          questions: [
            { questionId: assessmentProblem.id, problemVersionId: ids.live, sourcePosition: 1, points: 1, seed: 1 },
          ],
        },
        tokenHash: createHash("sha256").update(ATTEMPT_TOKEN).digest("hex"),
        proctorMode: "ADVISORY",
        status: "IN_PROGRESS",
      },
      select: { id: true },
    });
    ids.attempt = attempt.id;

    // A SECOND sitting, for the submit sweep alone. Submitting finalises an
    // attempt — correctly: a candidate who presses "Submit test" having
    // written nothing has submitted — so the sweep must not be pointed at
    // the attempt the heartbeat sweep needs live.
    const submitAttempt = await db.assessmentAttempt.create({
      data: {
        assessmentId: assessment.id,
        userId: user.id,
        attemptNumber: 2,
        seed: 2,
        startedAt: new Date(now.getTime() - 10 * 60_000),
        expiresAt: new Date(now.getTime() + 50 * 60_000),
        layout: { v: 1, questions: [] },
        tokenHash: createHash("sha256").update(ATTEMPT_TOKEN).digest("hex"),
        proctorMode: "ADVISORY",
        status: "IN_PROGRESS",
      },
      select: { id: true },
    });
    ids.submitAttempt = submitAttempt.id;
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    try {
      const userIds = ids.user ? [ids.user] : [];
      const problemIds = [ids.problem, ids.draftProblem].filter(Boolean);
      const raw = (sql: string, ...params: unknown[]) => db.$executeRawUnsafe(sql, ...params);
      const versionScope = `SELECT "id" FROM "ProblemVersion" WHERE "problemId" = ANY($1::text[])`;
      const frozen = ["TestCase", "ReferenceSolution", "Hint", "Editorial", "StarterCode", "Subtask", "ProblemLanguageLimit", "ProblemVersion"];
      const xp = await db.xpEvent.count({ where: { userId: { in: userIds } } });
      await db.$transaction([
        // Frozen rows and the XP ledger refuse DELETE by trigger; lifted only inside this transaction.
        ...frozen.map((t) => raw(`ALTER TABLE "public"."${t}" DISABLE TRIGGER "${t}_frozen_guard"`)),
        ...(xp > 0 ? [raw(`ALTER TABLE "public"."XpEvent" DISABLE TRIGGER "XpEvent_append_only"`)] : []),
        /**
         * Phase 9f. `profile-export#createProfileExport` is exercised as S,
         * so by the time this runs the fixture user owns a signed link — and
         * `ProfileExport` refuses DELETE by trigger (it is revoked, never
         * deleted) while `ProfileExport_userId_fkey` is RESTRICT. Both have
         * to come off for the fixture to be removable, and both go back on
         * below.
         */
        raw(`ALTER TABLE "public"."ProfileExport" DISABLE TRIGGER "ProfileExport_payload_frozen"`),
        raw(`DELETE FROM "public"."XpEvent" WHERE "userId" = ANY($1::text[])`, userIds),
        // December 2026 course fixture: the course takes its topics, items,
        // enrolment, progress and quiz attempts with it (every one cascades
        // from it), and must go before the user and the problem it holds.
        raw(`DELETE FROM "public"."Course" WHERE "id" = $1`, ids.course),
        ...[
          "XpBucket",
          "UserStats",
          "UserBadge",
          "Notification",
          "HintReveal",
          "EditorialView",
          "ProblemActivity",
          "ActivityDay",
          "UserProblemStatus",
          "Bookmark",
          "Note",
          "CodeDraft",
          "StudyPlanEnrollment",
          "UserJudgeUsage",
          "Submission",
          "RunRequest",
          "Session",
          // Phase 8a. `account#requestLeaveException` is exercised as S, so
          // the fixture user owns a leave row by the time this runs — and
          // LeaveException_userId_fkey is RESTRICT, because a student is
          // never hard-deleted in production. Without this line every test
          // in the file passes and the SUITE fails in teardown, which is the
          // failure mode docs/CONVENTIONS.md warns about by name.
          "LeaveException",
          // Phase 9f, for the same reason: every test in the file passed and
          // the SUITE failed in teardown on this foreign key, which is the
          // failure mode docs/CONVENTIONS.md warns about by name.
          "ProfileExport",
        ].map((t) => raw(`DELETE FROM "public"."${t}" WHERE "userId" = ANY($1::text[])`, userIds)),
        /**
         * Phase 16a/16e, and both for the reason the two comments above
         * give. `problem-reports#reportProblem` is exercised as S, so the
         * fixture user owns a report by the time this runs — and
         * `ProblemReport_problemVersionId_fkey` is RESTRICT, so the
         * PROBLEM VERSIONS below cannot be deleted while it exists. The
         * consent record is the same shape with an append-only trigger
         * over it. Every test in the file passed and the SUITE failed in
         * teardown on exactly this, which is the failure mode
         * docs/CONVENTIONS.md warns about by name — for the third time.
         */
        raw(`DELETE FROM "public"."ProblemReport" WHERE "reporterId" = ANY($1::text[])`, userIds),
        raw(`ALTER TABLE "public"."ConsentRecord" DISABLE TRIGGER "ConsentRecord_append_only"`),
        raw(`DELETE FROM "public"."ConsentRecord" WHERE "userId" = ANY($1::text[])`, userIds),
        raw(`ALTER TABLE "public"."ConsentRecord" ENABLE TRIGGER "ConsentRecord_append_only"`),
        raw(`ALTER TABLE "public"."ProfileExport" ENABLE TRIGGER "ProfileExport_payload_frozen"`),
        // Phase 5 contest fixture. ContestProblem_frozen_version refuses an
        // UPDATE but not a DELETE, so only the contest's own guards come off.
        raw(`ALTER TABLE "public"."Contest" DISABLE TRIGGER "Contest_rating_once"`),
        raw(`DELETE FROM "public"."ContestStanding" WHERE "contestId" = $1`, ids.contest),
        raw(`DELETE FROM "public"."ContestProblemAttempt" WHERE "contestId" = $1`, ids.contest),
        raw(`DELETE FROM "public"."ContestRegistration" WHERE "contestId" = $1`, ids.contest),
        raw(`DELETE FROM "public"."ContestProblem" WHERE "contestId" = $1`, ids.contest),
        raw(`DELETE FROM "public"."Contest" WHERE "id" = $1`, ids.contest),
        raw(`ALTER TABLE "public"."Contest" ENABLE TRIGGER "Contest_rating_once"`),
        // Phase 6b assessment fixture. The attempt refuses DELETE by trigger
        // (it is the record of a sitting), and a published assessment refuses
        // UPDATE, so both guards come off for the delete.
        raw(`ALTER TABLE "public"."AssessmentAttempt" DISABLE TRIGGER "AssessmentAttempt_machine"`),
        // By user, not by id: the attempt page's own sweep starts a further
        // sitting whose id this fixture never learns.
        raw(
          `DELETE FROM "public"."ProctorEvent" WHERE "attemptId" IN (SELECT "id" FROM "public"."AssessmentAttempt" WHERE "userId" = ANY($1::text[]))`,
          userIds,
        ),
        raw(
          `DELETE FROM "public"."AttemptSnapshot" WHERE "attemptId" IN (SELECT "id" FROM "public"."AssessmentAttempt" WHERE "userId" = ANY($1::text[]))`,
          userIds,
        ),
        raw(`DELETE FROM "public"."AssessmentAttempt" WHERE "userId" = ANY($1::text[])`, userIds),
        raw(`ALTER TABLE "public"."AssessmentAttempt" ENABLE TRIGGER "AssessmentAttempt_machine"`),
        raw(`ALTER TABLE "public"."Assessment" DISABLE TRIGGER "Assessment_published_immutable"`),
        raw(`DELETE FROM "public"."AssessmentProblem" WHERE "assessmentId" = $1`, ids.assessment),
        raw(`DELETE FROM "public"."ExamSession" WHERE "id" = $1`, ids.examSession),
        raw(`DELETE FROM "public"."Assessment" WHERE "id" = $1`, ids.assessment),
        raw(`ALTER TABLE "public"."Assessment" ENABLE TRIGGER "Assessment_published_immutable"`),
        // Phase 7 aptitude fixture. A finalised sitting refuses DELETE by
        // trigger (its result and its XP are permanent), a sat pattern
        // refuses edits, and a published question refuses both — so all
        // three guards come off for the teardown and go back on after.
        raw(`ALTER TABLE "public"."MockAttempt" DISABLE TRIGGER "MockAttempt_written_once"`),
        raw(`ALTER TABLE "public"."MockAttemptAnswer" DISABLE TRIGGER "MockAttemptAnswer_closed_section"`),
        raw(`ALTER TABLE "public"."AptitudeSection" DISABLE TRIGGER "AptitudeSection_pattern_frozen"`),
        raw(`ALTER TABLE "public"."MockPattern" DISABLE TRIGGER "MockPattern_scoring_frozen"`),
        raw(`ALTER TABLE "public"."AptitudeQuestion" DISABLE TRIGGER "AptitudeQuestion_published_immutable"`),
        raw(
          `DELETE FROM "public"."MockAttemptAnswer" WHERE "attemptId" IN (SELECT "id" FROM "public"."MockAttempt" WHERE "userId" = ANY($1::text[]))`,
          userIds,
        ),
        raw(
          `DELETE FROM "public"."MockSectionState" WHERE "attemptId" IN (SELECT "id" FROM "public"."MockAttempt" WHERE "userId" = ANY($1::text[]))`,
          userIds,
        ),
        raw(`DELETE FROM "public"."MockAttempt" WHERE "userId" = ANY($1::text[])`, userIds),
        raw(`DELETE FROM "public"."AptitudeUserTopicStat" WHERE "userId" = ANY($1::text[])`, userIds),
        raw(`DELETE FROM "public"."AptitudeQuestionStat" WHERE "questionId" = $1`, ids.aptitudeQuestion),
        raw(`DELETE FROM "public"."AptitudePracticeRecord" WHERE "userId" = ANY($1::text[])`, userIds),
        raw(`DELETE FROM "public"."AptitudeQuizAttempt" WHERE "quizId" = $1`, ids.aptitudeQuiz),
        raw(`DELETE FROM "public"."AptitudeQuiz" WHERE "id" = $1`, ids.aptitudeQuiz),
        raw(`DELETE FROM "public"."AptitudeQuestion" WHERE "id" = $1`, ids.aptitudeQuizQuestion),
        // The status comes DOWN before the section goes: deleting the only
        // section of a PUBLISHED pattern drives totalQuestions to zero and
        // `MockPattern_published_has_paper` refuses it — which is the CHECK
        // doing its job, since that write would otherwise turn something a
        // student can open into an empty page.
        raw(`UPDATE "public"."MockPattern" SET "status" = 'DRAFT' WHERE "id" = $1`, ids.aptitudePattern),
        raw(`DELETE FROM "public"."AptitudeSection" WHERE "patternId" = $1`, ids.aptitudePattern),
        raw(`DELETE FROM "public"."MockPattern" WHERE "id" = $1`, ids.aptitudePattern),
        raw(`DELETE FROM "public"."AptitudeQuestion" WHERE "id" = $1`, ids.aptitudeQuestion),
        raw(`ALTER TABLE "public"."AptitudeQuestion" ENABLE TRIGGER "AptitudeQuestion_published_immutable"`),
        raw(`ALTER TABLE "public"."MockPattern" ENABLE TRIGGER "MockPattern_scoring_frozen"`),
        raw(`ALTER TABLE "public"."AptitudeSection" ENABLE TRIGGER "AptitudeSection_pattern_frozen"`),
        raw(`ALTER TABLE "public"."MockAttemptAnswer" ENABLE TRIGGER "MockAttemptAnswer_closed_section"`),
        raw(`ALTER TABLE "public"."MockAttempt" ENABLE TRIGGER "MockAttempt_written_once"`),
        raw(`DELETE FROM "public"."StudyPlan" WHERE "slug" = ANY($1::text[])`, [ids.sheetSlug, ids.trackSlug]),
        raw(`DELETE FROM "public"."ProblemStat" WHERE "problemId" = ANY($1::text[])`, problemIds),
        /**
         * Phase 12d added doubts and discussion, whose rows point at a
         * PROBLEM — and the sweep calls the discussion queries as S, so by
         * the time this runs the fixture problem owns a thread. Without
         * these lines every test in the file passes and the SUITE fails in
         * teardown on `DoubtThread_problemId_fkey`, which is the failure
         * mode docs/CONVENTIONS.md warns about by name and which this file
         * has already been bitten by twice (leave exceptions, profile
         * exports). Found while running the whole database set together in
         * Phase 12k.
         */
        raw(
          `DELETE FROM "public"."DoubtReply" WHERE "threadId" IN (SELECT "id" FROM "public"."DoubtThread" WHERE "problemId" = ANY($1::text[]))`,
          problemIds,
        ),
        raw(`DELETE FROM "public"."DoubtThread" WHERE "problemId" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."DiscussionPost" WHERE "problemId" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."RevisionCard" WHERE "problemId" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."AiAssist" WHERE "problemId" = ANY($1::text[])`, problemIds),
        /**
         * Phase 12e: the sweep submits an interview experience naming the
         * fixture problem, so the join row and its parent go too. The
         * experience belongs to the fixture user, and a withdrawn one is
         * still a row.
         */
        raw(
          `DELETE FROM "public"."InterviewExperienceProblem" WHERE "problemId" = ANY($1::text[])`,
          problemIds,
        ),
        raw(`DELETE FROM "public"."InterviewExperience" WHERE "authorId" = ANY($1::text[])`, userIds),
        // Phase 12h / 12i: a mock interview or a written answer may name the
        // fixture problem or user for the same reason.
        raw(`DELETE FROM "public"."MockInterviewSnapshot" WHERE "interviewId" IN (SELECT "id" FROM "public"."MockInterview" WHERE "problemId" = ANY($1::text[]))`, problemIds),
        raw(`DELETE FROM "public"."MockInterview" WHERE "problemId" = ANY($1::text[])`, problemIds),
        ...["TestCase", "ReferenceSolution", "Hint", "Editorial", "StarterCode", "Subtask", "ProblemLanguageLimit"].map((t) =>
          raw(`DELETE FROM "public"."${t}" WHERE "problemVersionId" IN (${versionScope})`, problemIds),
        ),
        raw(`UPDATE "public"."Problem" SET "liveVersionId" = NULL WHERE "id" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."ProblemVersion" WHERE "problemId" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."Problem" WHERE "id" = ANY($1::text[])`, problemIds),
        raw(`DELETE FROM "public"."TestBlob" WHERE "sha256" = ANY($1::text[])`, blobShas),
        raw(`DELETE FROM "public"."User" WHERE "id" = ANY($1::text[])`, userIds),
        ...(xp > 0 ? [raw(`ALTER TABLE "public"."XpEvent" ENABLE TRIGGER "XpEvent_append_only"`)] : []),
        ...frozen.map((t) => raw(`ALTER TABLE "public"."${t}" ENABLE TRIGGER "${t}_frozen_guard"`)),
      ]);
      const disabled = await db.$queryRawUnsafe<Array<{ tgname: string }>>(
        `SELECT "tgname" FROM pg_trigger WHERE NOT "tgisinternal" AND "tgenabled" <> 'O' ORDER BY 1`,
      );
      expect(disabled.map((r) => r.tgname)).toEqual([]);
    } finally {
      await db.$disconnect();
    }
  }, 120_000);

  // ── Routes ─────────────────────────────────────────────────────────────

  const studentRequest = (url: string, init: RequestInit & { json?: unknown } = {}) => {
    const headers = new Headers(init.headers);
    headers.set("host", "localhost");
    headers.set("cookie", "recx_session=student-exposure");
    let body = init.body;
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(init.json);
    }
    return new Request(`http://localhost${url}`, { ...init, headers, body });
  };

  /** The body of a response; an SSE stream is read until it closes, or 2 s. */
  async function bodyOf(response: Response): Promise<string> {
    if (!response.body) return "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 2_000;
    for (;;) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const next = await Promise.race([
        reader.read(),
        new Promise<{ done: true; value: undefined }>((resolve) => setTimeout(() => resolve({ done: true, value: undefined }), remaining)),
      ]);
      if (next.done) break;
      text += decoder.decode(next.value, { stream: true });
    }
    await reader.cancel().catch(() => undefined);
    return text;
  }

  type RouteCall = (handler: (...args: unknown[]) => Promise<Response>) => Promise<{ status: number; body: string }>;
  const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
  const call =
    (request: () => Request, context?: () => object): RouteCall =>
    async (handler) => {
      const response = await handler(request(), context?.());
      return { status: response.status, body: await bodyOf(response) };
    };
  const JUDGE_REFUSED = [401, 426];

  /** `<file under src/app>#<METHOD>` → how S calls it, and what it must answer. */
  const ROUTE_CALLS: Record<string, { call: RouteCall; status?: readonly number[] }> = {
    "api/activity/route.ts#POST": { call: call(() => studentRequest("/api/activity", { method: "POST", json: { problemId: ids.problem, seconds: 30 } })) },
    /**
     * December 2026, courses. The heartbeat is S's own, on a document of a
     * course S is enrolled in, so the accepted path is the one swept. The
     * page and video routes serve files, never a row: S gets a 404 here
     * because the fixture document has no rendered pages on disk and is not
     * a video. The two admin routes refuse S outright.
     */
    "api/courses/progress/route.ts#POST": {
      call: call(() => studentRequest("/api/courses/progress", { method: "POST", json: { itemId: ids.courseDocument, seconds: 10, pages: [1] } })),
      status: [200],
    },
    "api/courses/materials/[itemId]/pages/[page]/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/courses/materials/${ids.courseDocument}/pages/1`),
        () => params({ itemId: ids.courseDocument, page: "1" }),
      ),
      status: [404],
    },
    "api/courses/materials/[itemId]/video/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/courses/materials/${ids.courseDocument}/video`),
        () => params({ itemId: ids.courseDocument }),
      ),
      status: [404],
    },
    "api/admin/courses/materials/route.ts#POST": {
      call: call(() =>
        studentRequest(`/api/admin/courses/materials?topicId=x&title=y`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream", "x-recx-file-name": "notes.pdf" },
          body: "%PDF-1.4",
        }),
      ),
      status: [403],
    },
    "api/admin/courses/[courseId]/gradebook/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/admin/courses/${ids.course}/gradebook`),
        () => params({ courseId: ids.course }),
      ),
      status: [403],
    },
    "api/admin/aptitude/quizzes/[quizId]/results/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/admin/aptitude/quizzes/${ids.aptitudeQuiz}/results`),
        () => params({ quizId: ids.aptitudeQuiz }),
      ),
      status: [403],
    },
    "api/admin/problems/import/route.ts#POST": {
      call: call(() => studentRequest("/api/admin/problems/import", { method: "POST", headers: { "content-type": "application/zip" }, body: "PK" })),
      status: [403],
    },
    "api/admin/problems/import/sample/route.ts#GET": {
      call: call(() => studentRequest("/api/admin/problems/import/sample")),
      status: [403],
    },
    // Phase 9e. The placement CSV. A student must be refused with exactly
    // Forbidden and no part of the file — the body check below is what
    // catches a route that built the CSV before checking the role.
    /**
     * Phase 10a. `/api/health` answers everybody — it is read by a load
     * balancer with no session — so the sweep's job here is to prove it
     * discloses nothing: counts, never a name, an id or a slug, and no
     * canary.
     */
    "api/health/route.ts#GET": { call: call(() => studentRequest("/api/health")), status: [200] },
    /**
     * And `/metrics` is 404 for a student, because `METRICS_TOKEN` is unset
     * in the fixture: unset DISABLES the endpoint, which is the safe default
     * on the one host with a public listener.
     */
    "api/metrics/route.ts#GET": { call: call(() => studentRequest("/api/metrics")), status: [404] },
    /**
     * Phase 10d. `/api/vitals` answers 204 to everything — what it accepts
     * and what it drops — because a beacon has nobody to report an error to
     * and a 400 on an unknown metric would be a way to enumerate the list.
     * The sweep's job is the body: there is none, so there is nothing to
     * leak, and nothing it writes carries an identity (asserted in
     * `apps/web/test/vitals.test.ts`).
     */
    "api/vitals/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/vitals", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: JSON.stringify({ metric: "LCP", value: 1234, route: "/dashboard" }),
        }),
      ),
      status: [204],
    },
    "api/placement/export/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/placement/export", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "dept=&batch=&section=",
        }),
      ),
      status: [403],
    },
    /**
     * Unauthenticated, and deliberately answer the same thing whatever is
     * true of the account, so the canary sweep is the check that matters:
     * change-password (2026-12-01) must not echo an identifier back, and the
     * Phase 11a reset page must not become an oracle for which tokens exist.
     */
    "api/auth/change-password/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/auth/change-password", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `identifier=${encodeURIComponent(tag.toUpperCase())}&current=wrong-password-1&next=a-new-password-1&confirm=a-new-password-1`,
        }),
      ),
    },
    "api/auth/login/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/auth/login", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: `identifier=${encodeURIComponent(tag.toUpperCase())}&password=wrong-password`,
        }),
      ),
    },
    "api/auth/reset-password/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/auth/reset-password", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          // A token nobody minted: the invented, expired, spent and
          // superseded cases all answer alike, which is the design.
          body: `token=${"z".repeat(43)}&password=a-new-password-1&confirm=a-new-password-1`,
        }),
      ),
    },
    /**
     * Phase 16i. Both GETs, both unauthenticated, and `/start` is the only
     * GET in the product that sets a cookie. Neither may echo anything
     * back: `/start` redirects to the provider (or to `/login?error=` when
     * LMS sign-in is off, which it is in this test environment), and
     * `/callback` lands on `/login?error=` with a CODE rather than a
     * message, so nothing a provider or a browser can put in a query
     * string reaches the page.
     */
    "api/auth/oidc/start/route.ts#GET": {
      call: call(() => studentRequest("/api/auth/oidc/start")),
      status: [303],
    },
    "api/auth/oidc/callback/route.ts#GET": {
      // A state and a code this test invented, with no cookies: the
      // callback refuses before it reaches a provider.
      call: call(() => studentRequest(`/api/auth/oidc/callback?state=${tag}&code=${tag}`)),
      status: [303],
    },
    // December 2026: the same pair for Google, which is not set up here.
    "api/auth/google/start/route.ts#GET": {
      call: call(() => studentRequest("/api/auth/google/start")),
      status: [303],
    },
    "api/auth/google/callback/route.ts#GET": {
      call: call(() => studentRequest(`/api/auth/google/callback?state=${tag}&code=${tag}`)),
      status: [303],
    },
    /**
     * Phase 16j. Unauthenticated, like the login route above it: the person
     * using it has no session and will not have one until it succeeds. With
     * no challenge cookie it refuses and creates nothing, which is what the
     * canary sweep checks here.
     */
    "api/auth/second-factor/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/auth/second-factor", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "code=000000",
        }),
      ),
      status: [303],
    },
    "api/drafts/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/drafts", { method: "POST", json: { problemId: ids.problem, language: "cpp20", source: "// draft\n", clientUpdatedAt: Date.now() } }),
      ),
    },
    "api/exam/[attemptId]/events/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/events`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { events: [{ kind: "COPY", clientSeq: 1, atMs: 0 }] },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      status: [200],
    },
    "api/exam/[attemptId]/snapshot/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/snapshot`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { questionId: ids.assessmentProblem, language: "cpp20", source: "int main(){}", trigger: "TICK", atMs: 1000 },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      status: [200],
    },
    "api/exam/[attemptId]/run/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/run`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { questionId: ids.assessmentProblem, language: "cpp20", source: "int main(){}", atMs: 1000 },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      /**
       * Phase 12q.5. The fixture's question has no SAMPLE cases, so the
       * route answers 409 rather than queueing — which is the answer the
       * canary wants anyway: what matters here is that nothing in the body
       * carries a hidden test, and a refusal that names no test is the
       * strongest form of that.
       */
      status: [200, 409],
    },
    "api/exam/[attemptId]/check/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/check`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { questionId: ids.assessmentProblem, language: "cpp20", source: "int main(){}", atMs: 1000 },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      /**
       * "Submit code". It answers with an id and nothing else -- the
       * verdicts come back through /api/submissions/[id], whose stored
       * results carry no hidden test's data -- or, if the fixture's
       * question cannot be checked, a refusal that names no test.
       */
      status: [200, 409],
    },
    "api/exam/[attemptId]/mcq/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/mcq`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { mcqId: "not-on-this-paper", chosenIndex: 0 },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      // Phase 12r. 404: the fixture's paper holds no multiple-choice
      // question, and a candidate cannot answer one that is not on it. The
      // body must carry no answer key either way.
      status: [404],
    },
    /**
     * Phase 12y.4, swept from 13f. The marks of everybody who sat a paper,
     * as a CSV. The most concentrated student data this product will ever
     * hand over a single request -- which is why a student asking for it
     * must get a refusal and not a file, and why the refusal is swept for
     * canaries like everything else.
     */
    "api/admin/assessments/[id]/results/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/admin/assessments/${ids.assessment}/results`),
        () => params({ id: ids.assessment }),
      ),
      // 403, as the guard answers a signed-in student with no staff
      // capability. Never 200, and never a row of somebody's marks.
      status: [403],
    },
    "api/admin/invigilate/[sessionId]/live/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/admin/invigilate/${ids.examSession}/live`),
        () => params({ sessionId: ids.examSession }),
      ),
      // A student may not watch an invigilator's hall. The route answers
      // 403 rather than redirecting: an EventSource cannot follow a redirect
      // into a login page.
      status: [403],
    },
    "api/exam/[attemptId]/submit/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.submitAttempt}/submit`, {
            method: "POST",
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            // No answers: the canary sweep must not finalise the fixture's
            // sitting, which the heartbeat row above still needs live.
            json: { answers: [] },
          }),
        () => params({ attemptId: ids.submitAttempt }),
      ),
      status: [200],
    },
    /**
     * Phase 12y.8, swept from 13f. The `.seb` configuration a candidate
     * hands to Safe Exam Browser. It is signed-in-only and it is a FILE,
     * which is exactly why it belongs in this sweep: a generator that
     * ever reached for the hall's keys, the paper's seed secret or a
     * problem's hidden tests would put them in a document the candidate
     * downloads and keeps. What it may contain is a start URL and a list
     * of browser settings.
     */
    "api/exam/seb-config/[slug]/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/exam/seb-config/${ids.assessmentSlug}`),
        () => params({ slug: ids.assessmentSlug }),
      ),
      status: [200],
    },
    /**
     * Phase 14b. The REC Exam Browser launch exchange, swept with a token
     * that was never issued — which is the case worth sweeping. The 404 it
     * answers with must say nothing about which tokens exist, and the body
     * must carry no canary: this route is the one place a sitting key is
     * ever returned, so a refusal that leaked anything at all about the
     * sitting it refused would be leaking it to an unauthenticated caller.
     */
    /**
     * Phase 14e. Minting a launch, swept against a paper that does not
     * exist. The 404 must look exactly like the one a paper S cannot see
     * would produce: a candidate who can tell "no such assessment" from
     * "an assessment you are not in the audience for" can enumerate the
     * college's exam timetable from a slug guess.
     */
    "api/exam/browser/launch/[slug]/route.ts#POST": {
      call: call(
        () => studentRequest(`/api/exam/browser/launch/${tag}-no-such-assessment`, { method: "POST" }),
        () => params({ slug: `${tag}-no-such-assessment` }),
      ),
      status: [404],
    },
    /**
     * The practice-problem lockdown's two doors, swept against a problem
     * that does not exist. Both answer one 404 for "no such problem",
     * "not published" and "not behind this browser", so the sweep cannot
     * learn which problems an admin has locked.
     */
    "api/problems/browser/launch/[slug]/route.ts#POST": {
      call: call(
        () => studentRequest(`/api/problems/browser/launch/${tag}-no-such-problem`, { method: "POST" }),
        () => params({ slug: `${tag}-no-such-problem` }),
      ),
      status: [404],
    },
    "api/problems/seb-config/[slug]/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/problems/seb-config/${tag}-no-such-problem`),
        () => params({ slug: `${tag}-no-such-problem` }),
      ),
      status: [404],
    },
    /**
     * Safe Exam Browser's automatic sign-in, against what does not exist: no
     * code is made, and the start route only redirects to a page that guards
     * itself.
     */
    "api/exam/seb-launch/[slug]/route.ts#POST": {
      call: call(
        () => studentRequest(`/api/exam/seb-launch/${tag}-no-such-assessment`, { method: "POST" }),
        () => params({ slug: `${tag}-no-such-assessment` }),
      ),
      status: [404],
    },
    "api/problems/seb-launch/[slug]/route.ts#POST": {
      call: call(
        () => studentRequest(`/api/problems/seb-launch/${tag}-no-such-problem`, { method: "POST" }),
        () => params({ slug: `${tag}-no-such-problem` }),
      ),
      status: [404],
    },
    "api/exam/seb-start/[slug]/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/exam/seb-start/${tag}-no-such-assessment`),
        () => params({ slug: `${tag}-no-such-assessment` }),
      ),
      status: [303],
    },
    "api/problems/seb-start/[slug]/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/problems/seb-start/${tag}-no-such-problem`),
        () => params({ slug: `${tag}-no-such-problem` }),
      ),
      status: [303],
    },
    "api/exam/browser/exchange/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/exam/browser/exchange", { method: "POST", json: { token: "n".repeat(64) } }),
      ),
      status: [404],
    },
    /**
     * Phase 15a. The exam browser reporting what its own window did. The
     * sweep calls it as a signed-in student with no attestation at all,
     * which is the case that matters here: the exam page runs in the
     * candidate's own browser, and if a page script could reach this
     * route it could forge the one class of signal that exists precisely
     * because a page cannot forge it.
     *
     * 204 and nothing else, whatever happens. The route tells a caller
     * nothing -- not whether a sitting exists, not whether it is bound,
     * not whether a signature was wrong -- so there is no canary to leak
     * and no oracle to probe.
     */
    "api/exam/browser/signals/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/exam/browser/signals", {
          method: "POST",
          json: { signals: [{ kind: "FOCUS_LOSS", atMs: 0, durationMs: 60_000 }] },
        }),
      ),
      status: [204],
    },
    /**
     * Phase 14i. The installer. Public by design -- a candidate setting up
     * a laptop the evening before a paper has often not signed in on it --
     * so what the sweep checks is the refusal, which is what this
     * deployment answers with the super-admin's switch off and no build
     * published. A 404 carrying nothing: the difference between "switched
     * off", "nothing published" and "no such platform" is deliberately
     * indistinguishable to a caller, and `/exam-browser` says which in
     * words above the button.
     */
    "api/exam-browser/download/[platform]/route.ts#GET": {
      call: call(
        () => studentRequest("/api/exam-browser/download/win-x64"),
        () => params({ platform: "win-x64" }),
      ),
      status: [404],
    },
    /**
     * Phase 14l. The same route answering a HEAD, which exists so that a
     * client checking whether a build exists costs a `stat` rather than
     * 116 MB streamed off the disk and thrown away. It refuses in exactly
     * the same way and for the same reasons: this deployment has the
     * download switched off, so both are 404.
     */
    "api/exam-browser/download/[platform]/route.ts#HEAD": {
      call: call(
        () => studentRequest("/api/exam-browser/download/win-x64", { method: "HEAD" }),
        () => params({ platform: "win-x64" }),
      ),
      status: [404],
    },
    /**
     * Phase 12a. Starting or resuming a sitting. The slug is one that does
     * not exist, deliberately: the fixture's own attempt is still live and
     * the heartbeat and snapshot recipes above depend on its token, and a
     * resume rotates that token. What this sweep needs from the route is
     * the refusal — a 303 to the list, carrying no canary and saying
     * nothing about whether the assessment exists but is closed to this
     * student or does not exist at all.
     */
    "api/exam/start/[slug]/route.ts#POST": {
      call: call(
        () => studentRequest(`/api/exam/start/${tag}-no-such-assessment`, { method: "POST" }),
        () => params({ slug: `${tag}-no-such-assessment` }),
      ),
      status: [303],
    },
    /**
     * Phase 12h. The mock-interview room. The snapshot route is the
     * candidate's; the mirror is the interviewer's and a student must get
     * exactly Forbidden from it, since it is the one route that shows one
     * student's draft code to somebody else.
     */
    "api/mock/[interviewId]/snapshot/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/mock/${tag}-no-such-interview/snapshot`, {
            method: "POST",
            json: { language: "cpp20", source: "int main(){}" },
          }),
        () => params({ interviewId: `${tag}-no-such-interview` }),
      ),
      status: [404],
    },
    "api/mock/[interviewId]/live/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/mock/${tag}-no-such-interview/live`),
        () => params({ interviewId: `${tag}-no-such-interview` }),
      ),
      status: [403],
    },
    "api/exam/device/assert/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/exam/device/assert", { method: "POST", json: { step: "options", slug: ids.assessmentSlug } }),
      ),
      // The fixture's assessment is ADVISORY, so no device is required: 200
      // with { required: false }.
      status: [200],
    },
    "api/exam/device/enrol/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/exam/device/enrol", { method: "POST", json: { step: "options", userId: ids.user } }),
      ),
      // A student may not enrol a device, not even their own.
      status: [403],
    },
    "api/exam/[attemptId]/hb/route.ts#POST": {
      call: call(
        () =>
          studentRequest(`/api/exam/${ids.attempt}/hb`, {
            method: "POST",
            // The in-memory mirror of the attempt token (SPEC §5), which is
            // how the call reaches the authenticated path without a cookie jar.
            headers: { "x-attempt-token": ATTEMPT_TOKEN },
            json: { clientSeq: 0 },
          }),
        () => params({ attemptId: ids.attempt }),
      ),
      status: [200],
    },
    // Phase 7: the section clock. A student's own sitting, so it answers 200
    // — and what it answers is a clock and a status, never a question.
    "api/aptitude/attempts/[attemptId]/clock/route.ts#GET": {
      call: call(
        () => studentRequest(`/api/aptitude/attempts/${ids.mockAttempt}/clock`),
        () => params({ attemptId: ids.mockAttempt }),
      ),
      status: [200],
    },
    // Phase 7d. Both carry the answer key and the worked explanations in one
    // direction or the other, so a student has to be refused before either
    // reads a byte.
    "api/admin/aptitude/import/route.ts#POST": {
      call: call(() =>
        studentRequest("/api/admin/aptitude/import", {
          method: "POST",
          headers: { "content-type": "text/csv", "x-recx-file-name": "probe.csv" },
          body: "type,text,explanation",
        }),
      ),
      status: [403],
    },
    "api/admin/aptitude/export/route.ts#GET": {
      call: call(() => studentRequest("/api/admin/aptitude/export")),
      status: [403],
    },
    "api/judge/blob/[sha256]/route.ts#GET": {
      call: call(() => studentRequest(`/api/judge/blob/${blobShas[2]}`), () => params({ sha256: blobShas[2]! })),
      status: JUDGE_REFUSED,
    },
    "api/judge/claim/route.ts#POST": { call: call(() => studentRequest("/api/judge/claim", { method: "POST", json: { id: ids.submission, kind: "submission" } })), status: JUDGE_REFUSED },
    "api/judge/heartbeat/route.ts#POST": { call: call(() => studentRequest("/api/judge/heartbeat", { method: "POST", json: {} })), status: JUDGE_REFUSED },
    "api/judge/release/route.ts#POST": { call: call(() => studentRequest("/api/judge/release", { method: "POST", json: { id: ids.submission } })), status: JUDGE_REFUSED },
    "api/judge/result/route.ts#POST": { call: call(() => studentRequest("/api/judge/result", { method: "POST", json: { id: ids.submission } })), status: JUDGE_REFUSED },
    "api/runs/[id]/route.ts#GET": { call: call(() => studentRequest(`/api/runs/${ids.run}`), () => params({ id: ids.run })), status: [200] },
    "api/runs/[id]/stream/route.ts#GET": { call: call(() => studentRequest(`/api/runs/${ids.run}/stream`), () => params({ id: ids.run })), status: [200] },
    "api/search/route.ts#GET": { call: call(() => studentRequest(`/api/search?q=${encodeURIComponent(`Exposure ${tag}`)}`)), status: [200] },
    "api/submissions/[id]/route.ts#GET": { call: call(() => studentRequest(`/api/submissions/${ids.submission}`), () => params({ id: ids.submission })), status: [200] },
    "api/submissions/[id]/standing/route.ts#GET": {
      call: call(() => studentRequest(`/api/submissions/${ids.submission}/standing`), () => params({ id: ids.submission })),
      status: [200],
    },
    "api/submissions/[id]/stream/route.ts#GET": {
      call: call(() => studentRequest(`/api/submissions/${ids.submission}/stream`), () => params({ id: ids.submission })),
      status: [200],
    },
    "super/data/exports/[id]/route.ts#GET": { call: call(() => studentRequest(`/super/data/exports/${ids.submission}`), () => params({ id: ids.submission })), status: [401, 403, 404] },
  };

  it("ROUTE_CALLS covers every exported method of every route.ts", async () => {
    const found: string[] = [];
    for (const rel of routeFiles) {
      const mod = await load(path.join(APP, rel));
      for (const method of HTTP_METHODS) if (typeof mod[method] === "function") found.push(`${rel}#${method}`);
    }
    expect(found.length).toBeGreaterThan(10);
    expect(Object.keys(ROUTE_CALLS).sort()).toEqual(found.sort());
  }, 120_000);

  it("every route, called as S, returns no canary (judge routes refuse, the import route is 403)", async () => {
    const problems: string[] = [];
    for (const [key, spec] of Object.entries(ROUTE_CALLS)) {
      const [rel, method] = key.split("#") as [string, string];
      const mod = await load(path.join(APP, rel));
      const result = await spec.call(mod[method] as (...args: unknown[]) => Promise<Response>);
      const text = record(`route ${key}`, result);
      if (spec.status && !spec.status.includes(result.status)) problems.push(`${key}: status ${result.status}, expected ${spec.status.join(" or ")}`);
      const leaked = leaks(text);
      if (leaked.length > 0) problems.push(`${key}: leaked ${leaked.join(", ")}`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("the exam heartbeat canary sweep really reached the authenticated path", async () => {
    // Every heartbeat answers 200, including a refusal (a candidate mid-exam
    // must get a body they can render, not an error status). So `status:
    // [200]` above does NOT prove the sweep got past the attempt guard, and
    // a sweep over a refusal would prove nothing about leaking the paper.
    // This asserts the authenticated path specifically.
    const mod = await load(path.join(APP, "api/exam/[attemptId]/hb/route.ts"));
    const response = await (mod.POST as (...args: unknown[]) => Promise<Response>)(
      studentRequest(`/api/exam/${ids.attempt}/hb`, {
        method: "POST",
        headers: { "x-attempt-token": ATTEMPT_TOKEN },
        json: { clientSeq: 1 },
      }),
      params({ attemptId: ids.attempt }),
    );
    const body = (await response.json()) as { revokeReason: string | null; status: string; msRemaining: number };
    expect(body.revokeReason).toBeNull();
    expect(body.status).toBe("IN_PROGRESS");
    expect(body.msRemaining).toBeGreaterThan(0);
  }, 60_000);

  it("api/judge/* with the protocol header but no node credentials refuses S with 401", async () => {
    const { JUDGE_HEADERS, JUDGE_PROTOCOL_VERSION } = await import("@recx/shared");
    const judgeKeys = Object.keys(ROUTE_CALLS).filter((k) => k.startsWith("api/judge/"));
    expect(judgeKeys.length).toBeGreaterThanOrEqual(5);
    const problems: string[] = [];
    for (const key of judgeKeys) {
      const [rel, method] = key.split("#") as [string, string];
      const mod = await load(path.join(APP, rel));
      const url = `/${rel.replace(/\/route\.ts$/, "").replace("[sha256]", blobShas[2]!)}`;
      const request = studentRequest(url, {
        method,
        headers: { [JUDGE_HEADERS.protocol]: String(JUDGE_PROTOCOL_VERSION), [JUDGE_HEADERS.node]: `${tag}-not-a-node` },
        ...(method === "POST" ? { json: { id: ids.submission, kind: "submission" } } : {}),
      });
      const response = await (mod[method] as (r: Request, c: object) => Promise<Response>)(request, params({ sha256: blobShas[2]! }));
      const text = record(`route ${key} (protocol header)`, { status: response.status, body: await bodyOf(response) });
      if (response.status !== 401) problems.push(`${key}: status ${response.status}, expected 401`);
      if (leaks(text).length > 0) problems.push(`${key}: leaked ${leaks(text).join(", ")}`);
    }
    expect(problems).toEqual([]);
  }, 120_000);

  it("the submission routes drop the polluted keys and show the sample", async () => {
    const mod = await load(path.join(APP, "api/submissions/[id]/route.ts"));
    const response = await (mod.GET as (r: Request, c: object) => Promise<Response>)(studentRequest(`/api/submissions/${ids.submission}`), params({ id: ids.submission }));
    const view = (await response.json()) as { tests: Array<Record<string, unknown>> };
    const hidden = view.tests.find((t) => t.i === 1)!;
    expect(Object.keys(hidden).sort()).toEqual(["i", "kb", "ms", "v"]);
    expect(JSON.stringify(view)).toContain(C.sampleIn);
  }, 120_000);

  // ── Queries ────────────────────────────────────────────────────────────

  const QUERIES_DIR = path.join(SRC, "server/queries");
  /**
   * Every STUDENT-reachable query module. A staff module is named
   * `<role>-something.ts` and is covered by capabilities.test.ts and
   * capability-matrix.test.ts instead, which call it as every role and
   * assert the guard refuses the ones that must not pass.
   *
   * Phase 9 added `mentor-` and `placement-`. The student's own readiness
   * lives in `readiness.ts`, with no role prefix, precisely so that it stays
   * in THIS sweep: it is the one Phase 9 query a student calls.
   */
  const STAFF_MODULE_PREFIXES = ["admin-", "super-", "mentor-", "placement-"];
  const queryModules = readdirSync(QUERIES_DIR)
    .filter((f) => f.endsWith(".ts") && !STAFF_MODULE_PREFIXES.some((prefix) => f.startsWith(prefix)))
    .map((f) => f.replace(/\.ts$/, ""))
    .sort();

  const viewer = () => ({ id: ids.user, role: "STUDENT" as const });
  /** `<module>#<export>` → a call as S over the fixture. */
  const QUERY_CALLS: Record<string, () => Promise<unknown>> = {
    "announcements#getActiveAnnouncements": async () => (await load(path.join(QUERIES_DIR, "announcements.ts"))).getActiveAnnouncements!,
    "dashboard#getDashboard": async () => (await load(path.join(QUERIES_DIR, "dashboard.ts"))).getDashboard!,
    "calendar#myLeaveRequests": async () => (await load(path.join(QUERIES_DIR, "calendar.ts"))).myLeaveRequests!,
    "calendar#termKeyOn": async () => (await load(path.join(QUERIES_DIR, "calendar.ts"))).termKeyOn!,
    "account#myStanding": async () => (await load(path.join(QUERIES_DIR, "account.ts"))).myStanding!,
    "account#myStatusHistory": async () => (await load(path.join(QUERIES_DIR, "account.ts"))).myStatusHistory!,
    "readiness#myReadiness": async () => (await load(path.join(QUERIES_DIR, "readiness.ts"))).myReadiness!,
    "readiness#myMentor": async () => (await load(path.join(QUERIES_DIR, "readiness.ts"))).myMentor!,
    "readiness#myExportLinks": async () => (await load(path.join(QUERIES_DIR, "readiness.ts"))).myExportLinks!,
    "judge-languages#getPublicLanguageRows": async () => (await load(path.join(QUERIES_DIR, "judge-languages.ts"))).getPublicLanguageRows!,
    "leaderboard#getLeaderboard": async () => (await load(path.join(QUERIES_DIR, "leaderboard.ts"))).getLeaderboard!,
    "problems#listCatalog": async () => (await load(path.join(QUERIES_DIR, "problems.ts"))).listCatalog!,
    "problems#listCatalogCompanies": async () => (await load(path.join(QUERIES_DIR, "problems.ts"))).listCatalogCompanies!,
    "problems#getProblemWorkspace": async () => (await load(path.join(QUERIES_DIR, "problems.ts"))).getProblemWorkspace!,
    // Phase 7. Every one reads through APTITUDE_PUBLIC_SELECT except the
    // review, which checks `finalizedAt` in its WHERE before it selects.
    "aptitude#topicProgressFor": async () => (await load(path.join(QUERIES_DIR, "aptitude.ts"))).topicProgressFor!,
    "aptitude#patternCardsFor": async () => (await load(path.join(QUERIES_DIR, "aptitude.ts"))).patternCardsFor!,
    "aptitude#patternCoverFor": async () => (await load(path.join(QUERIES_DIR, "aptitude.ts"))).patternCoverFor!,
    "aptitude#nextPracticeQuestion": async () =>
      (await load(path.join(QUERIES_DIR, "aptitude.ts"))).nextPracticeQuestion!,
    "aptitude-sitting#sittingViewFor": async () =>
      (await load(path.join(QUERIES_DIR, "aptitude-sitting.ts"))).sittingViewFor!,
    "aptitude-sitting#sittingReviewFor": async () =>
      (await load(path.join(QUERIES_DIR, "aptitude-sitting.ts"))).sittingReviewFor!,
    "profile#getOwnProfile": async () => (await load(path.join(QUERIES_DIR, "profile.ts"))).getOwnProfile!,
    "profile#findPublicProfile": async () => (await load(path.join(QUERIES_DIR, "profile.ts"))).findPublicProfile!,
    "profile#profileSettingsOf": async () => (await load(path.join(QUERIES_DIR, "profile.ts"))).profileSettingsOf!,
    "submissions#getSubmissionView": async () => (await load(path.join(QUERIES_DIR, "submissions.ts"))).getSubmissionView!,
    "submissions#getSubmissionDetail": async () => (await load(path.join(QUERIES_DIR, "submissions.ts"))).getSubmissionDetail!,
    "submissions#getRunView": async () => (await load(path.join(QUERIES_DIR, "submissions.ts"))).getRunView!,
    "submissions#getStudentView": async () => (await load(path.join(QUERIES_DIR, "submissions.ts"))).getStudentView!,
    "submissions#recentSubmissions": async () => (await load(path.join(QUERIES_DIR, "submissions.ts"))).recentSubmissions!,
    // Phase 17. It reads the calibration of the node that judged the
    // submission, which is staff-only everywhere else, so the sweep has to
    // see that none of it comes back out.
    "solution-standing#getSolutionStanding": async () =>
      (await load(path.join(QUERIES_DIR, "solution-standing.ts"))).getSolutionStanding!,
    "assessments#listMyAssessments": async () => (await load(path.join(QUERIES_DIR, "assessments.ts"))).listMyAssessments!,
    "sitting-report#getStudentReport": async () => (await load(path.join(QUERIES_DIR, "sitting-report.ts"))).getStudentReport!,
    "my-assessment-result#myAssessmentResult": async () =>
      (await load(path.join(QUERIES_DIR, "my-assessment-result.ts"))).myAssessmentResult!,
    "exam#getExamPaper": async () => (await load(path.join(QUERIES_DIR, "exam.ts"))).getExamPaper!,
    "contests#listContests": async () => (await load(path.join(QUERIES_DIR, "contests.ts"))).listContests!,
    "contests#getContest": async () => (await load(path.join(QUERIES_DIR, "contests.ts"))).getContest!,
    "contests#getStandings": async () => (await load(path.join(QUERIES_DIR, "contests.ts"))).getStandings!,
    "contests#getRatingSummary": async () => (await load(path.join(QUERIES_DIR, "contests.ts"))).getRatingSummary!,
    // Phase 12c. Both read the viewer's own cards and join the problem for
    // its title and slug — the one place a revision query could reach a
    // frozen version's hidden tests by widening a select.
    "revision#loadRevisionQueue": async () => (await load(path.join(QUERIES_DIR, "revision.ts"))).loadRevisionQueue!,
    "revision#countDueRevisions": async () => (await load(path.join(QUERIES_DIR, "revision.ts"))).countDueRevisions!,
    // Phase 12d. The discussion panel renders other students' words and
    // joins the problem for its title, so it is exactly the shape that
    // could widen into a frozen version's hidden tests. The two mentor
    // queries are here as well because they render the same bodies to a
    // reader who is NOT the author.
    "discussion#loadDiscussionPanel": async () => (await load(path.join(QUERIES_DIR, "discussion.ts"))).loadDiscussionPanel!,
    "discussion#loadOpenDoubts": async () => (await load(path.join(QUERIES_DIR, "discussion.ts"))).loadOpenDoubts!,
    "discussion#loadModerationQueue": async () => (await load(path.join(QUERIES_DIR, "discussion.ts"))).loadModerationQueue!,
    // Phase 12e. The archive renders other students' submissions and joins
    // the problem catalogue; `loadArchive` is also the one query in the
    // product that must NOT select an author, and the sweep's canary over
    // the whole payload is what would notice if it started to.
    "interviews#loadArchive": async () => (await load(path.join(QUERIES_DIR, "interviews.ts"))).loadArchive!,
    "interviews#loadPendingExperiences": async () => (await load(path.join(QUERIES_DIR, "interviews.ts"))).loadPendingExperiences!,
    "interviews#companyTagLabel": async () => (await load(path.join(QUERIES_DIR, "interviews.ts"))).companyTagLabel!,
    // Phase 12f. The recommender's candidate gathering touches problems,
    // revision cards, company tags and placement drives in one go — the
    // widest read on the dashboard, and the one most able to surface a
    // draft problem or another student's row by widening a `where`.
    "recommend#loadRecommendExtras": async () => (await load(path.join(QUERIES_DIR, "recommend.ts"))).loadRecommendExtras!,
    // Phase 12h. `mirrorFor` is the one query in the product whose whole
    // job is to hand one student's draft code to another person, so the
    // sweep calls it as a student and the canary check is the point.
    "mock-interviews#loadStudentMocks": async () => (await load(path.join(QUERIES_DIR, "mock-interviews.ts"))).loadStudentMocks!,
    "mock-interviews#loadMentorMocks": async () => (await load(path.join(QUERIES_DIR, "mock-interviews.ts"))).loadMentorMocks!,
    "mock-interviews#loadMockSession": async () => (await load(path.join(QUERIES_DIR, "mock-interviews.ts"))).loadMockSession!,
    "mock-interviews#mirrorFor": async () => (await load(path.join(QUERIES_DIR, "mock-interviews.ts"))).mirrorFor!,
    // Phase 12i. `loadForGrading` renders one student's prose to a member
    // of staff and `loadGradingQueue` names students; both are swept as a
    // STUDENT, where each must refuse rather than answer.
    "written#loadOpenPrompts": async () => (await load(path.join(QUERIES_DIR, "written.ts"))).loadOpenPrompts!,
    "written#loadPromptForStudent": async () => (await load(path.join(QUERIES_DIR, "written.ts"))).loadPromptForStudent!,
    "written#loadGradingQueue": async () => (await load(path.join(QUERIES_DIR, "written.ts"))).loadGradingQueue!,
    "written#loadForGrading": async () => (await load(path.join(QUERIES_DIR, "written.ts"))).loadForGrading!,
    "written#loadAuthoredPrompts": async () => (await load(path.join(QUERIES_DIR, "written.ts"))).loadAuthoredPrompts!,
  };
  /** How each query in QUERY_CALLS is invoked (several calls where the fixture has several targets). */
  const QUERY_ARGS: Record<string, () => unknown[][]> = {
    "announcements#getActiveAnnouncements": () => [[ids.user]],
    "dashboard#getDashboard": () => [[ids.user]],
    "revision#loadRevisionQueue": () => [[ids.user]],
    "revision#countDueRevisions": () => [[ids.user]],
    // As the student, on the published problem and on the draft one: the
    // draft must be as unreachable here as everywhere else.
    "discussion#loadDiscussionPanel": () => [
      [{ id: ids.user, role: "STUDENT" }, ids.problem, "PRACTICE"],
      [{ id: ids.user, role: "STUDENT" }, ids.draftProblem, "PRACTICE"],
      [{ id: ids.user, role: "STUDENT" }, ids.problem, "CONTEST"],
    ],
    "discussion#loadOpenDoubts": () => [[]],
    "discussion#loadModerationQueue": () => [[]],
    "interviews#loadArchive": () => [[ids.user], [ids.user, "no-such-company"]],
    "interviews#loadPendingExperiences": () => [[]],
    "interviews#companyTagLabel": () => [["no-such-company"]],
    "recommend#loadRecommendExtras": () => [[ids.user]],
    "mock-interviews#loadStudentMocks": () => [[ids.user]],
    "mock-interviews#loadMentorMocks": () => [[ids.user]],
    "mock-interviews#loadMockSession": () => [[ids.user, `${tag}-no-such-interview`]],
    "mock-interviews#mirrorFor": () => [[ids.user, `${tag}-no-such-interview`]],
    "written#loadOpenPrompts": () => [[ids.user]],
    "written#loadPromptForStudent": () => [[ids.user, `${tag}-no-such-question`]],
    "written#loadGradingQueue": () => [[ids.user]],
    "written#loadForGrading": () => [[ids.user, `${tag}-no-such-answer`]],
    "written#loadAuthoredPrompts": () => [[ids.user]],
    "aptitude#topicProgressFor": () => [[ids.user]],
    "aptitude#patternCardsFor": () => [[ids.user]],
    "aptitude#patternCoverFor": () => [[ids.aptitudePatternSlug, ids.user]],
    "aptitude#nextPracticeQuestion": () => [[{ userId: ids.user, topic: "PERCENTAGES" }]],
    "aptitude-sitting#sittingViewFor": () => [[ids.mockAttempt, ids.user, new Date()]],
    // The sitting is IN_PROGRESS, so the review returns null — which is the
    // point: the key is unreachable until the paper is finalised.
    "aptitude-sitting#sittingReviewFor": () => [[ids.mockAttempt, ids.user]],
    // Phase 8a. The row carries a medical reason in the student's own
    // words. `userId` is a where clause rather than a parameter, so what is
    // swept here is what the caller's OWN row renders; the page that shows
    // it is swept too, in PAGE_CALLS.
    "calendar#myLeaveRequests": () => [[ids.user]],
    "calendar#termKeyOn": () => [["2026-10-20"]],
    // Phase 8e. The standing and the history are the student's own account,
    // and the history deliberately does NOT return the evidence JSON — that
    // carries excluded dates a human reviewing a dispute needs and a student
    // does not want rendered as a wall of dates.
    "account#myStanding": () => [[ids.user]],
    "account#myStatusHistory": () => [[ids.user]],
    // Phase 9c. The student's own readiness. `userId` is a where clause, and
    // what comes back is a score with the measurable weight beside it, the
    // component breakdown and one action — never a percentile a peer could
    // be identified from, never a band, never a flag count.
    "readiness#myReadiness": () => [[ids.user]],
    // Phase 9d. The student's own mentor of record: a name and a date, and
    // deliberately NOT the assignment's reason — that text was written by an
    // officer about the student for a mentor to act on, and rendering it back
    // to them would turn an internal note into a message nobody chose to send.
    "readiness#myMentor": () => [[ids.user]],
    // Phase 9f. The student's own signed links: a code, a kind and three
    // dates. Deliberately no payload and no signature — a signature
    // rendered on a page is a signature that can be copied off it.
    "readiness#myExportLinks": () => [[ids.user]],
    "judge-languages#getPublicLanguageRows": () => [[]],
    "leaderboard#getLeaderboard": () => {
      const user = h.state.user!;
      const cohort = { batchYear: 2027, departmentCode: "CSE", section: "A" };
      return [
        [user, boardModel.parseBoardQuery({ scope: "college", period: "all", view: "full" }, cohort)],
        [user, boardModel.parseBoardQuery({ scope: "section", period: "last-week" }, cohort)],
      ];
    },
    "problems#listCatalog": () => [
      [ids.user, { ...catalogFilters.parseCatalogFilters({ q: `Exposure ${tag}` }), companyId: null }],
      [ids.user, { ...catalogFilters.parseCatalogFilters({}), companyId: null }],
    ],
    "problems#listCatalogCompanies": () => [[]],
    "problems#getProblemWorkspace": () => [[ids.slug], [ids.draftSlug]],
    "profile#getOwnProfile": () => [[h.state.user]],
    "profile#findPublicProfile": () => [[ids.handle, ids.user], [ids.handle, null]],
    "profile#profileSettingsOf": () => [[h.state.user]],
    "submissions#getSubmissionView": () => [[ids.submission, viewer()]],
    "submissions#getSubmissionDetail": () => [[ids.submission, ids.slug, viewer()]],
    "submissions#getRunView": () => [[ids.run, viewer()]],
    "submissions#getStudentView": () => [["submission", ids.submission, viewer()], ["run", ids.run, viewer()]],
    "submissions#recentSubmissions": () => [[ids.user, ids.problem]],
    "solution-standing#getSolutionStanding": () => [[ids.submission], [`${tag}-no-such-submission`]],
    "assessments#listMyAssessments": () => [
      [{ id: ids.user, batchYear: 2027, departmentCode: "CSE", section: null }],
    ],
    // The student's own report on their own sitting. Never a band, never a
    // points total — the fence over the student tree checks for both.
    "sitting-report#getStudentReport": () => [[{ attemptId: ids.attempt, userId: ids.user }]],
    /**
     * Phase 12y, swept from 13f. A candidate's own marks, once staff have
     * released them. It reads the judged submissions for their sitting
     * and projects each question's tests through `hiddenTestsOf` — an
     * index and a verdict — so it is precisely the query that would leak
     * a hidden case if that projection were ever widened. Called with the
     * fixture's own slug; released or not, nothing it returns may carry a
     * canary.
     */
    "my-assessment-result#myAssessmentResult": () => [[{ userId: ids.user, slug: ids.assessmentSlug }]],
    // The paper for the fixture's own attempt, which pins the canary-bearing
    // frozen version: this is the query that would leak a hidden test if the
    // exam surface ever read more of a ProblemVersion than it needs.
    "exam#getExamPaper": () => [
      [{ v: 1, questions: [{ questionId: ids.assessmentProblem, problemVersionId: ids.live, sourcePosition: 1, points: 1, seed: 1 }] }],
    ],
    "contests#listContests": () => [[{ id: ids.user, batchYear: 2027, departmentCode: "CSE" }]],
    "contests#getContest": () => [[ids.contestSlug, { id: ids.user, batchYear: 2027, departmentCode: "CSE" }]],
    "contests#getStandings": () => [
      [ids.contestSlug, { id: ids.user, role: "STUDENT", batchYear: 2027, departmentCode: "CSE" }],
      // Also as staff, which bypasses the freeze and reads the live board.
      [ids.contestSlug, { id: ids.user, role: "ADMIN", batchYear: 2027, departmentCode: "CSE" }],
    ],
    "contests#getRatingSummary": () => [[ids.user]],
  };
  /** Exports that read nothing problem-scoped, with the reason. */
  const NOT_PROBLEM_SCOPED: Record<string, string> = {
    "readiness#headlineAction": "pure: picks the lowest tier with a gap out of a value myReadiness already returned; no database access",
    // Phase 7's select vocabulary. Not queries: they are the column lists the
    // queries select THROUGH, and tests/repo/aptitude-answer-exposure.test.ts
    // asserts what each one may and may not name. Keeping them beside the
    // queries they govern is the point — a select constant in lib/ is a
    // select constant nobody looks at when adding a query here.
    "aptitude-select#APTITUDE_PUBLIC_SELECT": "column list: everything needed to ASK a question and nothing needed to answer it",
    "aptitude-select#APTITUDE_ANSWER_SELECT": "column list: the key and the working, for a student who has already answered",
    "aptitude-select#APTITUDE_CANDIDATE_SELECT": "column list: what choosing the next practice question reads",
    "aptitude-select#APTITUDE_POOL_SELECT": "column list: the least a seeded draw needs",
    "aptitude-select#APTITUDE_PASSAGE_SELECT": "column list: a passage, which carries no key at all",
    "aptitude-select#APTITUDE_ANSWER_KEY_FIELDS": "constant: the four fields that must never reach a student before they answer",
    "aptitude#topicsByArea": "pure: groups rows this module already returned; no database access",
    "aptitude-select#APTITUDE_IDENTITY_SELECT": "column list: just enough to recognise a question an import might be about",
    "calendar#dayToDate": "pure: a campus day as the UTC-midnight Date a @db.Date column holds",
    "calendar#MY_LEAVE_LIMIT": "constant",
    "judge-languages#LANGUAGE_CONFIG_TAG": "cache tag constant",
    "judge-languages#revalidateLanguageConfigs": "cache invalidation; returns nothing",
    "leaderboard#FULL_BOARD_CAP": "constant",
    "leaderboard#bucketScopeSql": "pure SQL builder over XpBucket; executed through getLeaderboard (called)",
    "leaderboard#standingSql": "pure SQL builder over XpBucket; executed through getLeaderboard (called)",
    "leaderboard#topRowsSql": "pure SQL builder over XpBucket; executed through getLeaderboard (called)",
    "leaderboard#aheadRowsSql": "pure SQL builder over XpBucket; executed through getLeaderboard (called)",
    "leaderboard#behindRowsSql": "pure SQL builder over XpBucket; executed through getLeaderboard (called)",
    "leaderboard#peerProfileHref": "pure link builder",
    "leaderboard#snapshotTopSchema": "zod schema",
    "leaderboard#isHidden": "pure predicate on a user row",
    "leaderboard#boardPeriodKey": "pure period-key builder",
    "profile#MIN_COHORT_FOR_MEDIAN": "constant",
    "profile#TIME_TO_SOLVE_LIMIT": "constant",
    "profile#topicCounts": "pure transform of UserStats JSON",
    "profile#languageLabel": "pure label lookup",
    "profile#languageShares": "pure transform of UserStats JSON",
    "profile#cohortMedianSql": "pure SQL builder; executed through getOwnProfile (called)",
    "submissions#HISTORY_LIMIT": "constant",
    "contests#elapsedMinutes": "pure arithmetic on a window and a clock",
  };

  it("QUERY_CALLS and NOT_PROBLEM_SCOPED cover every export of the student query modules", async () => {
    expect(queryModules).toEqual(expect.arrayContaining(["problems", "submissions", "profile", "dashboard"]));
    const exported: string[] = [];
    for (const name of queryModules) {
      const mod = await load(path.join(QUERIES_DIR, `${name}.ts`));
      for (const key of Object.keys(mod)) exported.push(`${name}#${key}`);
    }
    const listed = [...Object.keys(QUERY_CALLS), ...Object.keys(NOT_PROBLEM_SCOPED)];
    expect(new Set(listed).size, "an export is listed twice").toBe(listed.length);
    expect(listed.sort()).toEqual(exported.sort());
    expect(Object.keys(QUERY_ARGS).sort()).toEqual(Object.keys(QUERY_CALLS).sort());
  }, 120_000);

  it("every student query, called as S, returns no canary; the workspace carries the sample", async () => {
    const problems: string[] = [];
    let workspace = "";
    for (const [key, get] of Object.entries(QUERY_CALLS)) {
      const fn = (await get()) as (...args: unknown[]) => Promise<unknown>;
      for (const args of QUERY_ARGS[key]!()) {
        const text = record(`query ${key}`, await fn(...args));
        if (key === "problems#getProblemWorkspace" && args[0] === ids.slug) workspace = text;
        const leaked = leaks(text);
        if (leaked.length > 0) problems.push(`${key}(${JSON.stringify(args).slice(0, 80)}): leaked ${leaked.join(", ")}`);
      }
    }
    expect(problems).toEqual([]);
    expect(workspace, "positive control: the workspace query returns the sample input").toContain(C.sampleIn);
  }, 120_000);

  it("the stored polluted keys never reach the submission or run view", async () => {
    const q = await load(path.join(QUERIES_DIR, "submissions.ts"));
    const sub = (await (q.getSubmissionView as (id: string, v: object) => Promise<{ tests: Array<Record<string, unknown>> }>)(ids.submission, viewer()))!;
    expect(Object.keys(sub.tests.find((t) => t.i === 1)!).sort()).toEqual(["i", "kb", "ms", "v"]);
    const run = (await (q.getRunView as (id: string, v: object) => Promise<{ tests: Array<Record<string, unknown>> }>)(ids.run, viewer()))!;
    expect(Object.keys(run.tests.find((t) => t.i === 1)!).sort()).toEqual(["i", "kb", "ms", "v"]);
    expect(JSON.stringify(sub)).toContain(C.sampleIn);
  }, 120_000);

  // ── Pages ──────────────────────────────────────────────────────────────

  /** `<file under src/app>` → its params and searchParams. */
  const PAGE_CALLS: Record<string, () => { params?: Record<string, string>; searchParams?: Record<string, string> }> = {
    "(public)/judge/page.tsx": () => ({}),
    /**
     * Phase 14i, added to this sweep in 14l after the Linux gate caught
     * that it had never been in it. The page is public and signed out,
     * and it renders whatever the deployment has published: a version, a
     * file size and a sha256 per platform. None of that is a canary, but
     * the page also reads a platform setting and the version floor, and a
     * page that reads settings is exactly the kind that grows a field
     * nobody meant to publish. This deployment has the switch off, so
     * what it renders here is the "ask your department" state.
     */
    "(public)/exam-browser/page.tsx": () => ({}),
    // Phase 9f. The public verification page, with a code that matches
    // nothing: the "no record" render is the one a student (or anybody)
    // reaches without a link, and it must carry no canary either.
    "(public)/verify/[code]/page.tsx": () => ({ params: { code: "a".repeat(24) } }),
    "(public)/layout.tsx": () => ({}),
    /**
     * Phase 11a. Both are reached signed out, so the sweep's question for
     * them is narrower than usual and sharper: a token must never come back
     * in the HTML except in the hidden field that carries it, and nothing
     * about an account may appear at all. The token here matches nothing,
     * which is also the render an attacker gets.
     */
    "(public)/change-password/page.tsx": () => ({ searchParams: {} }),
    "(public)/reset-password/page.tsx": () => ({ searchParams: { token: "a".repeat(43) } }),
    "(student)/accessibility/page.tsx": () => ({}),
    "(student)/bookmarks/page.tsx": () => ({}),
    "(student)/dashboard/loading.tsx": () => ({}),
    "(exam)/layout.tsx": () => ({}),
    "(exam)/assessments/[slug]/readiness/page.tsx": () => ({ params: { slug: ids.assessmentSlug }, searchParams: {} }),
    // The single most important leak surface in Phase 6: it renders the
    // candidate's whole paper from a frozen ProblemVersion that carries a
    // canary in every hidden test, checker and reference solution. It starts
    // a sitting as a side effect, which the mocked cookie jar absorbs.
    "(exam)/assessments/[slug]/attempt/page.tsx": () => ({ params: { slug: ids.assessmentSlug } }),
    // Phase 7e. The sitting page is the one that renders a whole paper, and
    // the review is the only student page that may show an answer key — so
    // both are swept, and the sitting's canary is the worked explanation.
    // Phase 8a. Renders the caller's own leave reasons, which is exactly
    // the kind of text that must not be somebody else's.
    "(student)/account/leave/page.tsx": () => ({}),
    /**
     * Phase 11f. S's password is already their own, so this page redirects
     * them home — which is the render every account but a brand-new one
     * gets, and the one worth sweeping: it must not become a way to read
     * anything about the account on the way past.
     */
    "(onboarding)/account/new-password/page.tsx": () => ({}),
    /**
     * Phase 16j. Rendered as S it redirects to `/login`: there is no
     * challenge cookie, and a page that asks for a second factor must not
     * render for somebody who is not half-way through signing in. The
     * sweep records the redirect, which is the answer this page owes a
     * student.
     */
    // `await {}` is `{}`, which is what the page does with it.
    "(onboarding)/second-factor/page.tsx": () => ({ searchParams: {} }),
    /**
     * Phase 16j. Rendered as S it redirects home: a second factor is for
     * ADMIN and SUPER_ADMIN (`SECOND_FACTOR_ROLES`), and a student reaching
     * this URL must learn nothing from it -- not whose account it is, not
     * whether anybody has a factor set up, not whether the deployment can
     * mint one.
     */
    "(onboarding)/account/two-factor/page.tsx": () => ({}),
    // Phase 8e. The route OUT of a restriction, and the page that renders a
    // student's own status history.
    "(student)/account/reactivate/page.tsx": () => ({}),
    // Phase 9c. Renders the caller's own readiness breakdown.
    "(student)/placement/page.tsx": () => ({}),
    "(student)/aptitude/page.tsx": () => ({}),
    "(student)/aptitude/[topic]/page.tsx": () => ({ params: { topic: "percentages" } }),
    "(student)/aptitude/practice/page.tsx": () => ({ searchParams: {} }),
    "(student)/aptitude/quiz/[quizId]/page.tsx": () => ({ params: { quizId: ids.aptitudeQuiz } }),
    "(student)/aptitude/quiz/[quizId]/review/[attemptId]/page.tsx": () => ({
      params: { quizId: ids.aptitudeQuiz, attemptId: ids.aptitudeQuizFinished },
    }),
    "(student)/aptitude/mock/[slug]/page.tsx": () => ({ params: { slug: ids.aptitudePatternSlug } }),
    "(student)/aptitude/mock/attempt/[attemptId]/page.tsx": () => ({ params: { attemptId: ids.mockAttempt } }),
    "(student)/aptitude/mock/attempt/[attemptId]/review/page.tsx": () => ({
      params: { attemptId: ids.mockAttempt },
    }),
    "(student)/assessments/page.tsx": () => ({}),
    // Phase 12y, swept from 13f: what a candidate reads once their marks
    // are released, including each question's test verdicts.
    "(student)/assessments/[slug]/result/page.tsx": () => ({ params: { slug: ids.assessmentSlug } }),
    "(student)/sittings/[attemptId]/page.tsx": () => ({ params: { attemptId: ids.attempt } }),
    "(student)/contests/page.tsx": () => ({}),
    "(student)/contests/[slug]/page.tsx": () => ({ params: { slug: ids.contestSlug } }),
    "(student)/contests/[slug]/analysis/page.tsx": () => ({ params: { slug: ids.contestSlug } }),
    "(student)/contests/[slug]/arena/layout.tsx": () => ({}),
    "(student)/contests/[slug]/arena/page.tsx": () => ({ params: { slug: ids.contestSlug }, searchParams: { p: "A" } }),
    "(student)/contests/[slug]/standings/page.tsx": () => ({ params: { slug: ids.contestSlug } }),
    "(student)/dashboard/page.tsx": () => ({}),
    "(student)/help/page.tsx": () => ({}),
    "(student)/layout.tsx": () => ({}),
    "(student)/leaderboard/loading.tsx": () => ({}),
    "(student)/leaderboard/page.tsx": () => ({ searchParams: { scope: "college", period: "all" } }),
    "(student)/learn/[slug]/page.tsx": () => ({ params: { slug: ids.trackSlug } }),
    "(student)/learn/page.tsx": () => ({}),
    "(student)/notes/[id]/edit/page.tsx": () => ({ params: { id: ids.note } }),
    "(student)/notes/[id]/page.tsx": () => ({ params: { id: ids.note } }),
    "(student)/notes/new/page.tsx": () => ({ searchParams: { problem: ids.slug } }),
    "(student)/notes/page.tsx": () => ({ searchParams: { problem: ids.slug } }),
    "(student)/notifications/page.tsx": () => ({}),
    "(student)/problems/[slug]/not-found.tsx": () => ({}),
    "(student)/problems/[slug]/page.tsx": () => ({ params: { slug: ids.slug } }),
    "(student)/problems/[slug]/submissions/[id]/not-found.tsx": () => ({}),
    "(student)/problems/[slug]/submissions/[id]/page.tsx": () => ({ params: { slug: ids.slug, id: ids.submission } }),
    "(student)/problems/page.tsx": () => ({ searchParams: { q: `Exposure ${tag}` } }),
    "(student)/profile/loading.tsx": () => ({}),
    "(student)/profile/page.tsx": () => ({}),
    "(student)/profile/settings/loading.tsx": () => ({}),
    "(student)/profile/settings/page.tsx": () => ({}),
    "(student)/interviews/page.tsx": () => ({ searchParams: {} }),
    "(student)/mock-interviews/page.tsx": () => ({}),
    "(student)/mock-interviews/[interviewId]/page.tsx": () => ({
      params: { interviewId: `${tag}-no-such-interview` },
    }),
    "(student)/revision/page.tsx": () => ({}),
    "(student)/written/page.tsx": () => ({}),
    "(student)/written/[slug]/page.tsx": () => ({ params: { slug: `${tag}-no-such-question` } }),
    "(student)/sheets/[slug]/page.tsx": () => ({ params: { slug: ids.sheetSlug } }),
    "(student)/sheets/page.tsx": () => ({}),
    // The section layouts a super-admin can switch off (/super/settings/tabs).
    // Nothing is hidden in this fixture, so each renders its children.
    "(student)/account/leave/layout.tsx": () => ({}),
    "(student)/aptitude/layout.tsx": () => ({}),
    "(student)/bookmarks/layout.tsx": () => ({}),
    "(student)/contests/layout.tsx": () => ({}),
    "(student)/interviews/layout.tsx": () => ({}),
    "(student)/leaderboard/layout.tsx": () => ({}),
    "(student)/learn/layout.tsx": () => ({}),
    "(student)/courses/layout.tsx": () => ({}),
    "(student)/courses/page.tsx": () => ({}),
    "(student)/courses/[slug]/page.tsx": () => ({ params: { slug: ids.courseSlug } }),
    // The quiz: its page reads the questions, so it is the one that could carry a key.
    "(student)/courses/[slug]/items/[itemId]/page.tsx": () => ({ params: { slug: ids.courseSlug, itemId: ids.courseQuiz } }),
    "(student)/mock-interviews/layout.tsx": () => ({}),
    "(student)/notes/layout.tsx": () => ({}),
    "(student)/placement/layout.tsx": () => ({}),
    "(student)/problems/layout.tsx": () => ({}),
    "(student)/revision/layout.tsx": () => ({}),
    "(student)/sheets/layout.tsx": () => ({}),
    "(student)/written/layout.tsx": () => ({}),
    "layout.tsx": () => ({}),
    "not-found.tsx": () => ({}),
    "offline/page.tsx": () => ({}),
    "page.tsx": () => ({}),
    "u/[handle]/not-found.tsx": () => ({}),
    "u/[handle]/page.tsx": () => ({ params: { handle: ids.handle } }),
    "u/layout.tsx": () => ({}),
  };
  /** Extra renders of a page for other fixture targets (draft problem, other slugs). */
  const EXTRA_PAGE_CALLS: Array<[string, () => { params?: Record<string, string>; searchParams?: Record<string, string> }]> = [
    ["(student)/problems/[slug]/page.tsx", () => ({ params: { slug: ids.draftSlug } })],
    ["(student)/problems/page.tsx", () => ({ searchParams: {} })],
    ["(student)/notes/page.tsx", () => ({ searchParams: {} })],
    ["(student)/courses/[slug]/items/[itemId]/page.tsx", () => ({ params: { slug: ids.courseSlug, itemId: ids.courseDocument } })],
  ];
  /** Entries not rendered here, with the reason (the static fence still covers them). */
  const PAGE_SKIPS: Record<string, string> = {
    "(student)/learn/error.tsx": "client error boundary (hooks); renders only the error prop",
    "(student)/courses/error.tsx": "client error boundary (hooks); renders only the error prop",
    "(student)/problems/error.tsx": "client error boundary (hooks); renders only the error prop",
    "(student)/sheets/error.tsx": "client error boundary (hooks); renders only the error prop",
    "error.tsx": "client error boundary (hooks); renders only the error prop",
    "global-error.tsx": "client error boundary (hooks); renders only the error prop",
  };
  /** Pages that must render (no redirect or not-found) for S. */
  const MUST_RENDER = [
    "(student)/problems/[slug]/page.tsx",
    "(student)/problems/[slug]/submissions/[id]/page.tsx",
    "(student)/bookmarks/page.tsx",
    "(student)/dashboard/page.tsx",
    "(student)/notes/[id]/page.tsx",
    "(student)/profile/page.tsx",
    "(student)/sheets/[slug]/page.tsx",
    "(student)/learn/[slug]/page.tsx",
    "(student)/courses/page.tsx",
    "(student)/courses/[slug]/page.tsx",
    "(student)/courses/[slug]/items/[itemId]/page.tsx",
    "u/[handle]/page.tsx",
  ];

  it("PAGE_CALLS and PAGE_SKIPS cover every student page, layout and boundary", () => {
    expect(studentEntries.length).toBeGreaterThan(20);
    const listed = [...Object.keys(PAGE_CALLS), ...Object.keys(PAGE_SKIPS)];
    expect(new Set(listed).size).toBe(listed.length);
    expect(listed.sort()).toEqual([...studentEntries].sort());
    for (const skipped of Object.keys(PAGE_SKIPS)) expect(isClientModule(skipped), `${skipped} is skipped as a client boundary`).toBe(true);
  });

  async function renderEntry(rel: string, input: { params?: Record<string, string>; searchParams?: Record<string, string> }) {
    const mod = await load(path.join(APP, rel));
    const props = {
      params: Promise.resolve(input.params ?? {}),
      searchParams: Promise.resolve(input.searchParams ?? {}),
      children: null,
    };
    const thrown: string[] = [];
    let outcome = "rendered";
    let strings: string[] = [];
    try {
      const tree = await (mod.default as (p: object) => unknown)(props);
      strings = await collectStrings(tree, { onThrow: (name, error) => thrown.push(`${name}: ${error instanceof Error ? error.message : String(error)}`) });
    } catch (error) {
      if (error instanceof h.RedirectSentinel) outcome = `redirect ${error.url}`;
      else if (error instanceof h.NotFoundSentinel) outcome = "not-found";
      else throw error;
    }
    if (typeof mod.generateMetadata === "function") {
      try {
        strings.push(JSON.stringify(await (mod.generateMetadata as (p: object) => Promise<unknown>)(props)));
      } catch (error) {
        if (!(error instanceof h.RedirectSentinel) && !(error instanceof h.NotFoundSentinel)) throw error;
      }
    }
    return { outcome, strings, thrown };
  }

  it("every student page and layout, rendered as S, carries no canary; the workspace carries the sample", async () => {
    const problems: string[] = [];
    const outcomes: Record<string, string> = {};
    let workspace = "";
    const calls: Array<[string, () => { params?: Record<string, string>; searchParams?: Record<string, string> }]> = [
      ...Object.entries(PAGE_CALLS),
      ...EXTRA_PAGE_CALLS,
    ];
    for (const [rel, input] of calls) {
      const args = input();
      const { outcome, strings, thrown } = await renderEntry(rel, args);
      const text = record(`page ${rel} ${JSON.stringify(args)}`, strings);
      outcomes[`${rel} ${JSON.stringify(args)}`] = outcome;
      if (rel === "(student)/problems/[slug]/page.tsx" && args.params?.slug === ids.slug) workspace = text;
      for (const t of thrown) problems.push(`${rel}: async component threw ${t}`);
      const leaked = leaks(text);
      if (leaked.length > 0) problems.push(`${rel}: leaked ${leaked.join(", ")}`);
    }
    expect(problems).toEqual([]);
    for (const rel of MUST_RENDER) {
      const key = Object.keys(outcomes).find((k) => k.startsWith(`${rel} `) && !k.includes(ids.draftSlug))!;
      expect(outcomes[key], rel).toBe("rendered");
    }
    expect(outcomes[`page.tsx {}`]).toBe("redirect /dashboard");
    expect(Object.entries(outcomes).find(([k]) => k.includes(ids.draftSlug))?.[1]).toBe("not-found");
    // S is sitting a paper that holds this problem: the workspace refuses it.
    expect(workspace, "the workspace refuses a problem on a paper being sat").toContain("Not available during your paper");
    expect(workspace).not.toContain(C.sampleIn);

    // With the sitting set aside, the same page is the ordinary workspace.
    h.liveSittingOff = true;
    try {
      const rel = "(student)/problems/[slug]/page.tsx";
      const { strings, thrown } = await renderEntry(rel, { params: { slug: ids.slug } });
      const practice = record(`page ${rel} (no sitting)`, strings);
      expect(thrown).toEqual([]);
      expect(leaks(practice)).toEqual([]);
      expect(practice, "positive control: the workspace page renders the sample input").toContain(C.sampleIn);
    } finally {
      h.liveSittingOff = false;
    }
  }, 120_000);

  // ── Server actions ─────────────────────────────────────────────────────

  const ACTIONS_DIR = path.join(SRC, "server/actions");
  const form = (entries: Record<string, string>) => {
    const f = new FormData();
    for (const [k, v] of Object.entries(entries)) f.set(k, v);
    return f;
  };
  /** `<module>#<export>` → fixture calls as S, in order (later calls may use earlier results). */
  const SELF_SERVICE_CALLS: Record<string, Array<() => unknown[]>> = {
    "auth#logout": [() => []],
    /**
     * Phase 9f. A student signs their OWN record, then withdraws a link that
     * is not theirs — so the sweep exercises both the happy path (which
     * builds a payload from their own rows, and must carry no canary) and
     * the "not one of yours" refusal.
     */
    "profile-export#createProfileExport": [() => [{ kind: "PROFILE" }]],
    "profile-export#revokeProfileExport": [() => [{ code: "a".repeat(24) }]],
    // A student appealing their own decision. The fixture flag does not
    // exist, so the action refuses with "not found" — which is the right
    // answer and still exercises the path as S.
    "appeals#submitAppeal": [
      () => [{ flagId: `${tag}-no-such-flag`, reason: "I wrote this myself and the timeline shows it." }],
    ],
    // Phase 8a. Raising a leave for yourself, and calling it off. The
    // cancel fixture names an id that is not the caller's, so the
    // "not one of yours" path is the one exercised as S.
    "account#requestLeaveException": [
      () => [
        {
          kind: "MEDICAL",
          startDate: "2026-10-01",
          endDate: "2026-10-03",
          reason: "Admitted with dengue; discharge summary with the health centre.",
        },
      ],
    ],
    "account#cancelLeaveException": [() => [{ leaveId: `${tag}-no-such-leave` }]],
    // Takes no argument at all: there is no id to tamper with, which is the
    // point of a self-service action.
    "account#selfClearRestriction": [() => []],
    "bookmarks#toggleBookmark": [() => [{ problemId: ids.problem, bookmarked: false }], () => [{ problemId: ids.problem, bookmarked: true }]],
    // December 2026. A real attempt on the fixture quiz, then a save and a
    // submit against an attempt that is not S's: the refusal must not say
    // whose it is.
    "courses#startCourseQuiz": [() => [{ itemId: ids.courseQuiz }]],
    "courses#saveCourseQuizAnswers": [() => [{ attemptId: `${tag}nosuchattempt`, choices: {} }]],
    "courses#submitCourseQuiz": [() => [{ attemptId: `${tag}nosuchattempt`, choices: {} }]],
    "drafts#saveDraft": [() => [{ problemId: ids.problem, language: "py312", source: "print(input())\n", clientUpdatedAt: Date.now() }]],
    /**
     * Phase 12b. The AI helper is off in the fixture (no PlatformSetting row
     * and no key), so both calls refuse before anything is sent — which is
     * the shape this sweep is for: the refusal must carry no canary, and the
     * draft problem must not be distinguishable from the published one by
     * what comes back.
     */
    /**
     * Phase 12d. Seven, and the interesting ones are the refusals: S has
     * not solved the fixture problem, so posting and reading are both
     * closed, and the draft problem is closed twice over. Asking a doubt
     * is NOT gated, so that one exercises the happy path and its output
     * must still carry no canary.
     */
    "discussion#createDiscussionPost": [
      () => [{ problemId: ids.problem, kind: "SOLUTION", bodyMd: "x".repeat(40), submissionId: null }],
      () => [{ problemId: ids.draftProblem, kind: "TIP", bodyMd: "x".repeat(40), submissionId: null }],
    ],
    "discussion#replyToDiscussionPost": [() => [{ parentId: `${tag}-no-such-post`, bodyMd: "Not a real post." }]],
    "discussion#editDiscussionPost": [() => [{ postId: `${tag}-no-such-post`, bodyMd: "x".repeat(40) }]],
    "discussion#askDoubt": [
      () => [{ problemId: ids.problem, title: "Why is my loop wrong?", bodyMd: "I tried two pointers and it fails." }],
      () => [{ problemId: ids.draftProblem, title: "Why is my loop wrong?", bodyMd: "I tried two pointers and it fails." }],
    ],
    "discussion#replyToDoubt": [() => [{ threadId: `${tag}-no-such-thread`, bodyMd: "Not a real thread." }]],
    "discussion#acceptDoubtAnswer": [() => [{ replyId: `${tag}-no-such-reply` }]],
    "discussion#reportContent": [
      () => [{ postId: `${tag}-no-such-post`, doubtId: null, reason: "SPOILER", detail: "Gives it all away." }],
    ],
    /**
     * Phase 12e. A real submission (nothing about it is gated), and a
     * withdrawal of an id that is not theirs.
     */
    /**
     * Phase 12h. Every one against a slot that does not exist: what the
     * sweep is for here is that the refusal carries no canary and says
     * nothing about whose slot it is.
     */
    "mock-interviews#bookMockSlot": [() => [{ interviewId: `${tag}-no-such-slot` }]],
    "mock-interviews#giveUpMockSlot": [() => [{ interviewId: `${tag}-no-such-slot` }]],
    "mock-interviews#cancelMockInterview": [
      () => [{ interviewId: `${tag}-no-such-slot`, reason: "Something came up and I cannot make it." }],
    ],
    /**
     * Phase 12i. A question nobody published, so the refusal is the thing
     * being swept: it must not say whether the question exists, and must
     * carry no canary from the fixture.
     */
    "written#saveWrittenDraft": [() => [{ promptId: `${tag}-no-such-question`, bodyMd: "A draft." }]],
    "written#submitWrittenAnswer": [
      () => [
        {
          promptId: `${tag}-no-such-question`,
          bodyMd:
            "An answer long enough to pass the floor, which is a hundred and twenty characters, so this sentence keeps going for a while.",
        },
      ],
    ],
    "interviews#submitInterviewExperience": [
      () => [
        {
          companyName: "A Company",
          role: "Software Engineer",
          mode: "ON_CAMPUS",
          heldYear: 2026,
          heldMonth: 3,
          rounds: 3,
          longestRoundMinutes: 45,
          outcome: "WAITING",
          roundKinds: ["TECHNICAL"],
          topics: ["GRAPHS"],
          preparation: ["REC_CODE_PRACTICE"],
          problemIds: [ids.problem],
        },
      ],
      // A draft problem must be as unnameable here as it is everywhere.
      () => [
        {
          companyName: "A Company",
          role: "Software Engineer",
          mode: "OFF_CAMPUS",
          heldYear: 2026,
          heldMonth: 4,
          rounds: 1,
          longestRoundMinutes: null,
          outcome: "NO_OFFER",
          roundKinds: ["HR"],
          topics: [],
          preparation: [],
          problemIds: [ids.draftProblem],
        },
      ],
    ],
    "interviews#withdrawInterviewExperience": [() => [{ experienceId: `${tag}-no-such-experience` }]],
    /**
     * Phase 16a. A published problem (the sweep's own fixture) and a DRAFT
     * one: the second is the interesting half, because a report on an
     * unpublished problem must answer "not found" rather than confirming
     * the draft exists.
     */
    "problem-reports#reportProblem": [
      () => [{ problemId: ids.problem, reason: "WRONG_EXPECTED_OUTPUT", detail: "Case 3 looks wrong to me." }],
      () => [{ problemId: ids.draftProblem, reason: "STATEMENT_UNCLEAR", detail: "I cannot see this problem." }],
    ],
    /**
     * Phase 16e. The consent record for a paper that does not exist, which
     * is the path a tampered slug would take.
     */
    "consent#recordProctoringConsent": [() => [{ slug: `${tag}-no-such-assessment` }]],
    "ai-helper#askAiHelper": [
      () => [{ problemId: ids.problem, kind: "MISTAKE" }],
      () => [{ problemId: ids.draftProblem, kind: "APPROACH" }],
    ],
    "help#revealHint": [() => [{ problemId: ids.problem, tier: 1 }], () => [{ problemId: ids.draftProblem, tier: 1 }]],
    "help#viewEditorial": [() => [{ problemId: ids.problem }], () => [{ problemId: ids.draftProblem }]],
    "judge#runCode": [
      () => [{ slug: ids.slug, language: "py312", source: "print(input())\n", customInput: null }],
      () => [{ slug: ids.draftSlug, language: "py312", source: "print(input())\n", customInput: null }],
    ],
    "judge#submitSolution": [
      () => [{ slug: ids.slug, language: "py312", source: "print(input())\n" }],
      () => [{ slug: ids.draftSlug, language: "py312", source: "print(input())\n" }],
    ],
    // Phase 5: a student registers themselves for a contest, and starts
    // their own virtual run. Both are self-service, so both are called as S
    // and must leak no canary. The contest fixture is RUNNING, so
    // registering succeeds; a virtual run of a running contest is refused by
    // the action's own rule, which is still a non-Forbidden answer and so
    // still has to be canary-clean.
    "contests#registerForContest": [() => [{ slug: ids.contestSlug }]],
    "contests#startVirtualContest": [() => [{ slug: ids.contestSlug }]],
    "notes#createNote": [() => [{ title: `Second ${tag}`, contentMd: "Another note.", problemId: ids.problem }]],
    "notes#updateNote": [() => [{ id: ids.note, title: `Note ${tag}`, contentMd: "Edited.", problemId: ids.problem }]],
    "notes#previewNote": [() => [{ contentMd: "# Preview" }]],
    "notes#deleteNote": [() => [{ id: createdNoteIds[0] ?? "missing" }]],
    "notifications#markNotificationRead": [() => [{ id: "missing-notification" }]],
    "notifications#markAllNotificationsRead": [() => []],
    "plans#enrollInPlan": [() => [{ planId: ids.track }]],
    "plans#leavePlan": [() => [{ planId: ids.track }]],
    "plans#changeEnrollment": [() => [null, form({ planId: ids.track, intent: "enroll" })]],
    /**
     * Phase 7: a student practising aptitude and sitting a mock. All seven
     * are self-service, so all seven are called AS S and every answer has to
     * be canary-clean — which for this phase means it must not carry the
     * worked explanation or the answer key.
     *
     * `startMock` really starts a sitting (the pattern is PUBLISHED and its
     * one section draws on the one published question), so `serveMockQuestion`
     * and `saveMockAnswer` run against a real paper rather than being refused
     * before they read anything. A refusal proves nothing here: it never
     * reaches the question.
     */
    "aptitude#startMock": [() => [{ slug: ids.aptitudePatternSlug }]],
    "aptitude#serveMockQuestion": [() => [{ attemptId: ids.mockAttempt, index: 0 }]],
    "aptitude#saveMockAnswer": [
      () => [
        {
          attemptId: ids.mockAttempt,
          questionId: ids.aptitudeQuestion,
          shownIndexes: [0],
          numericValue: null,
          markedForReview: false,
        },
      ],
    ],
    // One section, so advancing is refused for having nowhere to go — still a
    // non-Forbidden answer, and still has to be canary-clean.
    "aptitude#advanceMockSection": [() => [{ attemptId: ids.mockAttempt }]],
    // Finalising returns the student's own result. The explanation is NOT
    // part of it: the review page is the only student path that may select
    // the key, and only once finalizedAt is set.
    "aptitude#finaliseMockAttempt": [() => [{ attemptId: ids.mockAttempt }]],
    // Topic practice commits an answer and THEN returns the working, so this
    // one legitimately carries the explanation. It is the single exception,
    // and it is asserted as a POSITIVE control below rather than exempted.
    "aptitude#answerPractice": [
      () => [
        {
          questionId: ids.aptitudeQuestion,
          selectedIndexes: [0],
          numericValue: null,
          seenAtMs: 0,
          answeredAtMs: 2_000,
        },
      ],
    ],
    "aptitude#getPracticeQuestion": [() => [{ topic: "PERCENTAGES", area: null, difficulty: null, set: "all", skip: [] }]],
    "aptitude#savePracticeQuestion": [() => [{ questionId: ids.aptitudeQuestion, saved: true }]],
    // December 2026: the quiz S is taking. Handing in says only that it was
    // handed in; no answer to any of the four carries the key.
    "aptitude-quiz#startAptitudeQuiz": [() => [{ quizId: ids.aptitudeQuiz, code: null }]],
    "aptitude-quiz#saveAptitudeQuizAnswers": [
      () => [{ attemptId: ids.aptitudeQuizAttempt, responses: { [ids.aptitudeQuizQuestion]: { picks: [0], number: null, marked: false } } }],
    ],
    "aptitude-quiz#reportAptitudeQuizLeave": [() => [{ attemptId: ids.aptitudeQuizAttempt }]],
    "aptitude-quiz#submitAptitudeQuiz": [() => [{ attemptId: ids.aptitudeQuizAttempt, responses: null }]],
    "aptitude#recordPracticeQuestionServed": [() => [{ questionId: ids.aptitudeQuestion }]],
    "profile#saveProfileSettings": [
      () => [null, form({ handle: ids.handle, visibility: "PUBLIC", bio: "", fontSize: "14", tabSize: "4", keymap: "default" })],
    ],
    /**
     * Phase 11b. Self-service by definition — every role changes its own
     * password here — so the question is only what it says back. The
     * fixture gives a current password that is not S's, which is the path
     * worth sweeping: a refusal must not say whether the account has a
     * password, nor echo anything of S's record.
     */
    /**
     * Phase 11f. S holds a password of their own, so the action refuses —
     * and the refusal is the thing to sweep: it must say that the password
     * is already theirs without saying anything else about the account.
     */
    "profile#setMyFirstPassword": [() => [null, form({ next: "a-new-password-1", confirm: "a-new-password-1" })]],
    "profile#changeMyPassword": [
      () => [null, form({ current: "not-my-password", next: "a-new-password-1", confirm: "a-new-password-1" })],
    ],
  };
  const READ_ONLY_UNWRAPPED = new Set(["super-impersonate#endImpersonation"]);

  it("every server-action export, called as S: self-service ones leak no canary, every other one is Forbidden", async () => {
    const { ForbiddenError } = await import("@/lib/errors");
    const FORBIDDEN = new ForbiddenError().message;
    const modules = readdirSync(ACTIONS_DIR).filter((f) => f.endsWith(".ts")).sort();
    const problems: string[] = [];
    const called = new Set<string>();
    for (const file of modules) {
      const name = file.replace(/\.ts$/, "");
      const mod = await load(path.join(ACTIONS_DIR, file));
      for (const [exportName, fn] of Object.entries(mod)) {
        const key = `${name}#${exportName}`;
        if (typeof fn !== "function") {
          problems.push(`${key}: not a function`);
          continue;
        }
        const action = fn as (...args: unknown[]) => Promise<unknown>;
        const fixtures = SELF_SERVICE_CALLS[key];
        if (fixtures) {
          called.add(key);
          for (const args of fixtures) {
            let result: unknown;
            try {
              result = await action(...args());
            } catch (error) {
              if (error instanceof h.RedirectSentinel) result = { redirect: error.url };
              else throw error;
            }
            const text = record(`action ${key}`, result);
            if (key === "notes#createNote") {
              const created = result as { ok: boolean; data?: { id: string } };
              if (created.ok && created.data) createdNoteIds.push(created.data.id);
            }
            const leaked = leaks(text).filter(
              (secret) => !(secret === C.aptExplain && `action ${key}` === EXPLANATION_CARRIER),
            );
            if (leaked.length > 0) problems.push(`${key}: leaked ${leaked.join(", ")}`);
            if (`action ${key}` === EXPLANATION_CARRIER && !text.includes(C.aptExplain)) {
              problems.push(
                `${key}: positive control — a committed practice answer must return the worked explanation, which is the point of the phase`,
              );
            }
          }
          continue;
        }
        // Not self-service: S must be refused before anything runs.
        let result: unknown;
        try {
          result = await action({}, new FormData());
        } catch (error) {
          if (READ_ONLY_UNWRAPPED.has(key) && error instanceof ForbiddenError) continue;
          problems.push(`${key}: threw ${error instanceof Error ? error.message : String(error)}`);
          continue;
        }
        record(`action ${key}`, result);
        const r = result as { ok?: boolean; error?: string };
        if (r?.ok !== false || r.error !== FORBIDDEN) {
          problems.push(`${key}: S was not refused with Forbidden (got ${JSON.stringify(result).slice(0, 120)}); add it to SELF_SERVICE_CALLS if students may call it`);
        }
      }
    }
    expect(problems).toEqual([]);
    expect([...called].sort()).toEqual(Object.keys(SELF_SERVICE_CALLS).sort());
    // The actions really ran against the fixture.
    expect(h.enqueued.some((e) => e.kind === "submission")).toBe(true);
    expect(h.enqueued.some((e) => e.kind === "run")).toBe(true);
  }, 120_000);

  it("detector control: the staff path does return the canaries, and refuses S", async () => {
    const admin = await load(path.join(QUERIES_DIR, "admin-problems.ts"));
    const getAdminProblem = admin.getAdminProblem as (v: object, id: string, rev: number | null) => Promise<unknown>;
    const getDraftTests = admin.getDraftTests as (v: object, id: string, rev: number | null) => Promise<unknown>;
    const staff = { id: ids.user, role: "ADMIN" };
    const seen = leaks(JSON.stringify([await getAdminProblem(staff, ids.problem, 1), await getDraftTests(staff, ids.problem, 1), await getAdminProblem(staff, ids.problem, 2)]));
    expect(seen).toEqual(expect.arrayContaining([C.refSrc, C.hiddenIn, C.hiddenOut, C.draftStmt]));
    await expect(getAdminProblem(viewer(), ids.problem, 1)).rejects.toThrow();
    await expect(getDraftTests(viewer(), ids.problem, 1)).rejects.toThrow();
  }, 120_000);

  it("no output collected anywhere carries a secret canary", () => {
    expect(outputs.length).toBeGreaterThan(80);
    const leaked = outputs.flatMap((o) =>
      leaks(o.text)
        .filter((secret) => !(secret === C.aptExplain && o.where === EXPLANATION_CARRIER))
        .map((s) => `${o.where}: ${s}`),
    );
    expect(leaked).toEqual([]);
    // The carrier really ran, so the exclusion above is not excusing silence.
    expect(
      outputs.some((o) => o.where === EXPLANATION_CARRIER && o.text.includes(C.aptExplain)),
      "positive control: the practice action returned the worked explanation",
    ).toBe(true);
  });

  it("canary self-check: the fixture really holds every secret where only staff and judges may read it", async () => {
    const refs = await db.referenceSolution.findMany({ where: { problemVersionId: ids.live }, select: { source: true } });
    expect(refs.filter((r) => r.source.includes(C.refSrc))).toHaveLength(2);
    const blobs = await db.testBlob.findMany({ where: { sha256: { in: blobShas } }, select: { inline: true, storageKey: true } });
    const inline = blobs.map((b) => b.inline ?? "").join("\n");
    for (const s of [C.hiddenIn, C.hiddenOut, C.checkerSrc]) expect(inline).toContain(s);
    const stored = blobs.find((b) => b.storageKey);
    expect((await h.store.get(stored!.storageKey!)).toString("utf8")).toContain(C.hiddenBig);
    const draft = await db.problemVersion.findUniqueOrThrow({ where: { id: ids.draft }, select: { statementMd: true, frozenAt: true } });
    expect(draft.statementMd).toContain(C.draftStmt);
    expect(draft.frozenAt).toBeNull();
    const live = await db.problemVersion.findUniqueOrThrow({ where: { id: ids.live }, select: { frozenAt: true, compareMode: true } });
    expect(live.frozenAt).not.toBeNull();
    expect(live.compareMode).toBe("CHECKER");
  }, 120_000);
});

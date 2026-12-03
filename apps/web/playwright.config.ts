import { defineConfig } from "@playwright/test";

/**
 * End-to-end suite (apps/web/e2e): the axe accessibility gate, the
 * keyboard-only solving journey, the workspace timings, and the Phase 4
 * RBAC, authoring-journey and /judge specs. See e2e/README.md.
 *
 * The stack is EXTERNAL — there is no `webServer` block. Point the suite at a
 * running REC Code with E2E_BASE_URL (default http://localhost:3000); the
 * seeded accounts must exist (apps/web/scripts/seed.ts) and their passwords
 * come from SEED_STUDENT_PASSWORD / SEED_ADMIN_PASSWORD (environment, or
 * apps/web/.env.local).
 *
 * Browsers: Windows uses the installed Google Chrome (channel "chrome"), so
 * no Playwright browser download is needed there. Linux (CI) uses the
 * bundled Chromium, installed once with:
 *
 *     npx playwright install --with-deps chromium
 *
 * Judge-dependent steps (Run / Submit verdicts) run only with E2E_JUDGE=1 —
 * they need a real judge worker attached to the stack.
 */

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const channel = process.platform === "win32" ? "chrome" : undefined;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  /**
   * A dev server compiles each route on its FIRST request, so these budgets
   * are about the compiler rather than about the product. On a two-core CI
   * runner that first compile is several times slower than on a developer's
   * machine: the first CI run of this suite lost two tests to
   * `page.goto: Timeout 90000ms exceeded` — one of them the RBAC test that
   * walks every `/super` page in a single test, which is a dozen first
   * compiles in a row.
   *
   * Raising them does not weaken anything the suite asserts: axe
   * violations, RBAC redirects and the keyboard journey are what it checks,
   * and how fast a page ARRIVES is asserted against a production build by
   * Lighthouse (`apps/web/lighthouserc.json`) and by the `perf` project.
   * The CI job also warms the routes before this runs, so most of the
   * compiling happens where a failure is a failure to compile rather than a
   * test failure.
   */
  timeout: process.env.CI ? 300_000 : 120_000,
  expect: { timeout: 20_000 },
  retries: 0,
  fullyParallel: false,
  workers: process.env.E2E_WORKERS ? Number(process.env.E2E_WORKERS) : 2,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }], ["github"]]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL,
    ...(channel ? { channel } : {}),
    navigationTimeout: process.env.CI ? 180_000 : 90_000,
    actionTimeout: 20_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // Animations are collapsed so axe measures settled colours, not frames
    // of a fade-in (the product honours prefers-reduced-motion everywhere).
    reducedMotion: "reduce",
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
  },
  // One output directory per project: a run cleans only the directories of
  // the projects it runs, so `--project=perf` and `--project=a11y` can run
  // side by side without deleting each other's traces.
  projects: [
    { name: "a11y", testMatch: /(^|[\\/])a11y\.spec\.ts$/, outputDir: "./test-results/a11y" },
    { name: "keyboard", testMatch: /keyboard-journey\.spec\.ts$/, outputDir: "./test-results/keyboard" },
    // Throttled workspace timings (CPU 4×, 3 Mbps / 150 ms). Budgets are
    // enforced against a production build: see the spec's header.
    { name: "perf", testMatch: /perf-workspace\.spec\.ts$/, outputDir: "./test-results/perf" },
    // Phase 4: RBAC redirects, AdminScope, the /super strip, read-only
    // impersonation and the import route's refusals. No judge needed.
    { name: "rbac", testMatch: /(^|[\\/])rbac\.spec\.ts$/, outputDir: "./test-results/rbac" },
    // Phase 4: the authoring journey (the Phase 4 manual check). Needs a live judge
    // (E2E_JUDGE=1; skipped otherwise). One serial test of up to 20 minutes.
    {
      name: "authoring",
      testMatch: /authoring-journey\.spec\.ts$/,
      outputDir: "./test-results/authoring",
      fullyParallel: false,
      timeout: 20 * 60_000,
    },
    // Phase 4: the public /judge page and the workspace footer link into it.
    { name: "judge", testMatch: /judge-page\.spec\.ts$/, outputDir: "./test-results/judge" },
    /**
     * Phase 10f: the resilience drill — returning a quarantined node to
     * service through /admin/judge, and what a student sees while the judge
     * is gone. NOT in any gate and not run by the suite: it needs a live
     * stack and a human to kill the worker at the right moment. Run it by
     * name, `--project=resilience`.
     */
    {
      name: "resilience",
      testMatch: /judge-resilience\.spec\.ts$/,
      outputDir: "./test-results/resilience",
      fullyParallel: false,
    },
    // Phase 5: authoring a contest, entering it, and the arena's hard block
    // below 768 px. No judge needed — nothing here submits.
    {
      name: "contest",
      testMatch: /contest-journey\.spec\.ts$/,
      outputDir: "./test-results/contest",
      fullyParallel: false,
    },
    /**
     * Phase 12v: the invigilator's desk acting on a live sitting, and the
     * candidate's own page reacting over the heartbeat — the thing no unit
     * test can be. NOT in any gate: it needs a live stack. Run it by name,
     * `--project=invigilate`.
     */
    /**
     * Phase 16a: the defect report, watched end to end. The rules are
     * covered by database and unit tests; this is the wiring — the panel,
     * the dialog, the staff queue and the hold banner. NOT in any gate: it
     * needs a live stack and a seeded database. Run it by name,
     * `--project=defect`.
     */
    {
      name: "defect",
      testMatch: /problem-defect\.spec\.ts$/,
      outputDir: "./test-results/defect",
      fullyParallel: false,
    },
    {
      name: "invigilate",
      testMatch: /invigilate-journey\.spec\.ts$/,
      outputDir: "./test-results/invigilate",
      fullyParallel: false,
    },
    /**
     * Phase 12u: the axe gate over the exam surface — the readiness page,
     * the sitting on both kinds of question, the console and the ended
     * state. `a11y` scans 64 pages and none of them is the screen a
     * candidate cannot leave. NOT in any gate: it needs a live stack. Run
     * it by name, `--project=exam-a11y`.
     */
    {
      name: "exam-a11y",
      testMatch: /exam-a11y\.spec\.ts$/,
      outputDir: "./test-results/exam-a11y",
      fullyParallel: false,
    },
    /**
     * Phase 12t: a candidate sits a mixed paper, from authoring to handed
     * in. The exam surface had no browser test at all, and every defect of
     * 12q-12s lived there. NOT in any gate: it needs a live stack, and the
     * Run step needs a judge. Run it by name, `--project=exam`, with
     * `E2E_JUDGE=1` for Run.
     */
    {
      name: "exam",
      testMatch: /exam-journey\.spec\.ts$/,
      outputDir: "./test-results/exam",
      fullyParallel: false,
    },
    /**
     * Question pools: an ADVISORY paper whose question 1 is a pool of two
     * problems, sat by two candidates one after the other -- the authoring
     * page shows the pool, each candidate reads one problem of it, the two
     * differ, and each staff script names the drawn problem. Needs a second
     * PUBLISHED problem (E2E_POOL_PROBLEM, default handle-maker). No judge.
     * NOT in any gate: it needs a live stack. Run it by name,
     * `--project=pools`.
     */
    {
      name: "pools",
      testMatch: /question-pools-journey\.spec\.ts$/,
      outputDir: "./test-results/pools",
      fullyParallel: false,
    },
    /**
     * Phase 12p: the problem kinds of 12k-12n read in a browser as a
     * student - the debugging counter between keystrokes, the SQL grammar
     * under 768 px, and a SQL question opened from a running contest's
     * arena. NOT in any gate: it needs a live stack. Run it by name,
     * `--project=kinds`.
     */
    {
      name: "kinds",
      testMatch: /problem-kinds\.spec\.ts$/,
      outputDir: "./test-results/kinds",
      fullyParallel: false,
    },
    /**
     * Phase 16m: the one surface the axe sweep never drew (`docs/ROADMAP.md`
     * §3.6) — the student assistant panel, which renders only where the
     * helper is switched ON with a model and a key on the server.
     *
     * Its own project rather than part of `a11y`, because `a11y` is in no
     * gate for needing a live stack and this needs MORE than that: a
     * super-admin to turn a deployment setting on for the duration of one
     * test, and an external model to answer. Run it by name,
     * `--project=assistant-a11y`, with `E2E_AI=1`.
     *
     * (It would not join `a11y` by accident either: that project's
     * testMatch anchors on a path separator, so `assistant-a11y.spec.ts`
     * does not match it.)
     */
    {
      name: "assistant-a11y",
      testMatch: /assistant-a11y\.spec\.ts$/,
      outputDir: "./test-results/assistant-a11y",
      fullyParallel: false,
    },
  ],
});

import { expect, test, type Page } from "@playwright/test";
import { ACCOUNTS, type AccountKey } from "./support/accounts";
import { contextAs } from "./support/session";
import { openPage } from "./support/page";
import { authorPaper, goToQuestion, SEEDED_PROBLEM_SLUG, walkReadinessChecks } from "./support/exam-paper";

/**
 * Question pools, sat in a browser: one question number, several problems,
 * one per candidate.
 *
 * The draw is covered against a real database by
 * `test/exam-start-pools.db.test.ts` (random from the attempt seed, never
 * the predecessor's problem, and the lock that makes "predecessor" one
 * thing). This is the wiring around it: the authoring page pooling a
 * problem at a number that is already taken and saying so, two candidates
 * starting one after the other and each READING a different problem of the
 * pool on their own screen, and the staff script naming the problem each
 * one was actually given.
 *
 *   RECADMIN01               authors an ADVISORY paper whose question 1 is
 *                            a pool of two (two-sum + the pool problem),
 *                            opens it, and reads both scripts;
 *   2116231001002, then
 *   2116231001004 (STUDENT)  start it one after the other and hand it in.
 *
 * The pool's second problem must be PUBLISHED: `E2E_POOL_PROBLEM`, default
 * `handle-maker`, which the dev stack publishes with
 * `scripts/validate-and-publish.ts handle-maker --approve` (two-sum is the
 * only problem the seed publishes without a judge).
 *
 * No judge needed: nothing here runs or submits code. NOT in any gate (it
 * needs a live stack). Run it by name, `--project=pools`. Each run authors
 * its own paper (`e2e-exam-pool<runId>`) and leaves it behind, handed in.
 */

const runId = `pool${Math.random().toString(36).slice(2, 8)}`;
const POOL_PROBLEM = process.env.E2E_POOL_PROBLEM ?? "handle-maker";
/** Started in this order: the second is the first one's successor. */
const CANDIDATES: readonly AccountKey[] = ["journey", "authoring"];

/** "REC-0001 Two Sum" → "Two Sum": the candidate's heading has no display code. */
const titleOf = (linkText: string) => linkText.trim().replace(/^\S+\s+/, "");

/**
 * Hand the paper in. The first press RETRIES until the confirmation shows,
 * for the reason `goToQuestion` retries: a press that lands before React
 * has attached to the server-rendered bar does nothing, and nothing else
 * would press it again.
 */
async function handIn(candidate: Page): Promise<void> {
  const confirm = candidate.getByRole("button", { name: "Yes, submit" });
  await expect(async () => {
    if (!(await confirm.isVisible())) await candidate.getByRole("button", { name: "Submit test" }).click();
    await expect(confirm).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await candidate.getByLabel("Type SUBMIT TEST").fill("SUBMIT TEST");
  await confirm.click();
  await expect(candidate.getByText(/Handed in\. Your answers are saved/)).toBeVisible({ timeout: 120_000 });
}

test.describe.configure({ mode: "serial" });

test.describe("question pools journey", () => {
  test("a pooled question: the authoring page shows the pool, two candidates in a row draw different problems", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(12 * 60_000);
    testInfo.annotations.push({ type: "runId", description: runId });

    // ── 1. RECADMIN01 authors the paper: question 1 is a pool of two ──
    const staffContext = await contextAs(browser, "admin");
    const admin = await staffContext.newPage();
    const paper = await authorPaper(admin, { runId, poolProblems: [POOL_PROBLEM] });
    testInfo.annotations.push({ type: "paper", description: `/admin/assessments/${paper.id}` });

    // ── 2. The authoring page shows the pool, under its one number ──
    await openPage(admin, `/admin/assessments/${paper.id}`);
    const questions = admin.locator("table").filter({ has: admin.getByRole("link", { name: /Two Sum/ }) }).first();
    await expect(questions.getByText("Pool of 2", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(admin.getByText(/A question with more than one problem is a pool/)).toBeVisible();
    const pooledLinks = [
      questions.locator(`a[href="/problems/${SEEDED_PROBLEM_SLUG}"]`),
      questions.locator(`a[href="/problems/${POOL_PROBLEM}"]`),
    ];
    const labels: string[] = [];
    for (const link of pooledLinks) {
      await expect(link, "both problems are listed under question 1").toHaveCount(1);
      labels.push((await link.innerText()).trim());
    }
    // The pool problem is the "or" row under question 1, not a question of its own.
    const orRow = questions.locator("tr").filter({ has: admin.locator(`a[href="/problems/${POOL_PROBLEM}"]`) });
    await expect(orRow.locator("td").first()).toHaveText("or");
    const titles = labels.map(titleOf);
    expect(new Set(titles).size, "the two pooled problems have different titles").toBe(2);
    await staffContext.close();

    // ── 3. Two candidates start one after the other; each reads one problem of the pool ──
    const drawn: string[] = [];
    for (const key of CANDIDATES) {
      const context = await contextAs(browser, key, { permissions: ["clipboard-read", "clipboard-write"] });
      const candidate = await context.newPage();
      try {
        await openPage(candidate, `/assessments/${paper.slug}/readiness`);
        await expect(candidate.getByRole("heading", { name: "Before you start", level: 1 })).toBeVisible({ timeout: 60_000 });
        await expect(candidate.getByText(/2 questions/).first()).toBeVisible();
        await walkReadinessChecks(candidate);
        await candidate.getByRole("button", { name: "Start the assessment" }).click();
        await expect(candidate).toHaveURL(new RegExp(`/assessments/${paper.slug}/attempt$`), { timeout: 120_000 });

        await goToQuestion(candidate, 1, 2);
        const heading = candidate.getByRole("region", { name: "Question 1 of 2" }).getByRole("heading", { level: 1 });
        await expect(heading).toHaveText(/^1\. /, { timeout: 60_000 });
        const title = (await heading.innerText()).trim().replace(/^1\.\s*/, "");
        expect(titles, `${ACCOUNTS[key].identifier} was given a problem of the pool`).toContain(title);
        // One problem per candidate: the other one is not on their paper.
        const other = titles.find((t) => t !== title)!;
        await expect(candidate.getByText(other, { exact: true })).toHaveCount(0);
        drawn.push(title);
        testInfo.annotations.push({ type: `drawn by ${ACCOUNTS[key].identifier}`, description: title });

        await handIn(candidate);
      } finally {
        await context.close();
      }
    }

    // ── 4. Consecutive candidates never share a pooled problem ──
    expect(drawn[1], "the second candidate did not get the problem the first one got").not.toBe(drawn[0]);

    // ── 5. The staff script names the problem each candidate was given ──
    const reviewContext = await contextAs(browser, "admin");
    const reviewer = await reviewContext.newPage();
    try {
      for (const [index, key] of CANDIDATES.entries()) {
        await openPage(reviewer, `/admin/assessments/${paper.id}/results`);
        const row = reviewer.locator("tr").filter({ has: reviewer.getByRole("rowheader", { name: ACCOUNTS[key].identifier }) });
        await expect(row, `${ACCOUNTS[key].identifier} has one sitting`).toHaveCount(1, { timeout: 60_000 });
        await row.getByRole("link", { name: "Read it" }).click();
        await expect(reviewer).toHaveURL(/\/results\/[^/]+\/script$/, { timeout: 60_000 });
        const label = labels[titles.indexOf(drawn[index]!)]!;
        await expect(reviewer.getByText(`Question 1 · ${label}`, { exact: true })).toBeVisible({ timeout: 60_000 });
      }
    } finally {
      await reviewContext.close();
    }
  });
});

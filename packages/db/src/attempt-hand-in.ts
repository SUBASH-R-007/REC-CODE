import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import {
  ANSWER_LANGUAGE_KEY,
  SQL_LANGUAGE_KEY,
  acceptsLanguage,
  countEditedLines,
  normalisePaperLanguages,
  parseAttemptLayout,
  questionLanguages,
  reconstructTimeline,
  type AttemptLayout,
} from "@recx/shared";
import { appendAuditEntries } from "./audit";
import type { Db, DbTx } from "./index";

/**
 * Hand in the code of a sitting that ended without its candidate pressing
 * "Submit test" (trial-run fix, December 2026).
 *
 * A sitting closes in four ways. The candidate's own hand-in
 * (`submitAttempt` in apps/web) creates one `Submission` per answered
 * question and the judge marks them. The other three -- the deadline
 * (`autoSubmitExpired`, from the scheduler's sweep and the web guard's lazy
 * check), the focus-loss limit, and an invigilator's termination -- only
 * moved the status. Nothing created a Submission, so nothing was judged,
 * and a candidate whose clock ran out was marked blank on every program
 * however much of it they had written. The results page could not tell
 * that apart from a blank paper.
 *
 * This runs from the scheduler's attempt sweep and finds those sittings:
 * AUTO_SUBMITTED, EXPIRED or TERMINATED, with no Submission and no
 * `AttemptHandIn` row yet. For each, it takes the candidate's newest code
 * per question -- `AttemptAnswer`, which every save overwrites and nothing
 * caps, or, for a sitting from before that table, the last version of the
 * snapshot timeline whose hash verifies -- and creates the Submissions the
 * button would have, QUEUED and PENDING, for the reconciler to dispatch.
 *
 * The rules `submitAttempt` applies are applied here too, so an automatic
 * hand-in can never be judged on terms the candidate's own could not:
 * the frozen version from the layout, the question's accepted languages,
 * a debugging question's edit budget (an over-budget answer is left
 * unjudged rather than refused, because there is no longer a candidate to
 * tell), and a toolchain that is still installed. A question never edited
 * has no answer and stays blank, as it would.
 *
 * Safe with two scheduler instances: the `AttemptHandIn` row is inserted
 * first, in the same transaction as the Submissions, with ON CONFLICT DO
 * NOTHING, so only one instance ever hands a sitting in.
 */

export const AUTO_HAND_IN_STATUSES = ["AUTO_SUBMITTED", "EXPIRED", "TERMINATED"] as const;

/**
 * How far back a sitting is still handed in. Far enough to cover the
 * trial-run sittings from before this existed (their code is rebuilt from
 * snapshots), and no further than the 30 days the scheduler keeps a
 * sitting's newest code.
 */
export const AUTO_HAND_IN_LOOKBACK_DAYS = 30;

export interface AutoHandIn {
  readonly attemptId: string;
  readonly userId: string;
  readonly status: string;
  readonly source: "ANSWERS" | "SNAPSHOTS" | "NONE";
  readonly submissionIds: readonly string[];
  /** Questions with code that could not be judged, and why. */
  readonly skipped: ReadonlyArray<{ readonly questionId: string; readonly reason: string }>;
}

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** The sittings waiting to be handed in, oldest first. */
export async function attemptsAwaitingHandIn(
  db: Pick<Db, "$queryRaw">,
  options: { readonly limit: number; readonly lookbackDays?: number },
): Promise<string[]> {
  const limit = Math.max(0, Math.floor(options.limit));
  if (limit === 0) return [];
  const days = options.lookbackDays ?? AUTO_HAND_IN_LOOKBACK_DAYS;
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT a."id"
      FROM "AssessmentAttempt" a
     WHERE a."status"::text IN (${Prisma.join([...AUTO_HAND_IN_STATUSES])})
       AND COALESCE(a."submittedAt", a."updatedAt") >= (now() AT TIME ZONE 'UTC') - make_interval(days => ${days}::int)
       AND NOT EXISTS (SELECT 1 FROM "AttemptHandIn" h WHERE h."attemptId" = a."id")
       AND NOT EXISTS (SELECT 1 FROM "Submission" s WHERE s."assessmentAttemptId" = a."id")
     ORDER BY COALESCE(a."submittedAt", a."updatedAt") ASC
     LIMIT ${limit}::int`;
  return rows.map((row) => row.id);
}

interface Answer {
  readonly language: string;
  readonly source: string;
}

/** The newest code per question: the answer rows, else the verified end of each timeline. */
async function newestCode(
  tx: DbTx,
  attemptId: string,
  questionIds: readonly string[],
): Promise<{ readonly answers: Map<string, Answer>; readonly source: "ANSWERS" | "SNAPSHOTS" | "NONE" }> {
  const answers = new Map<string, Answer>();
  const rows = await tx.attemptAnswer.findMany({
    where: { attemptId },
    select: { questionId: true, language: true, source: true },
  });
  for (const row of rows) answers.set(row.questionId, { language: row.language, source: row.source });
  let fromSnapshots = false;

  for (const questionId of questionIds) {
    if (answers.has(questionId)) continue;
    const timeline = await tx.attemptSnapshot.findMany({
      where: { attemptId, questionId },
      orderBy: [{ atMs: "asc" }, { createdAt: "asc" }],
      select: { content: true, isDiff: true, contentHash: true, language: true },
    });
    if (timeline.length === 0) continue;
    try {
      const versions = reconstructTimeline(timeline);
      const text = versions[versions.length - 1];
      const last = timeline[timeline.length - 1]!;
      // A reconstruction that does not hash to what was stored is not the
      // candidate's code, and judging it would mark something they never
      // wrote. Left blank, and logged by the caller's skip list.
      if (text !== undefined && sha256(text) === last.contentHash) {
        answers.set(questionId, { language: last.language, source: text });
        fromSnapshots = true;
      }
    } catch {
      // An unreadable timeline: nothing honest to judge.
    }
  }
  const source = answers.size === 0 ? "NONE" : rows.length > 0 ? "ANSWERS" : fromSnapshots ? "SNAPSHOTS" : "NONE";
  return { answers, source };
}

function acceptedFor(layout: AttemptLayout, question: AttemptLayout["questions"][number]): string[] | null {
  if (question.kind === "ANSWER") return [ANSWER_LANGUAGE_KEY];
  if (question.kind === "SQL") return [SQL_LANGUAGE_KEY];
  const paper = normalisePaperLanguages(layout.languages);
  if (paper.length > 0) return questionLanguages({ question: question.languages, paper });
  // A layout from before accepted languages were frozen into it named one
  // language, or none. With one, that is the rule; with none, any toolchain
  // that is installed is as close to the sitting's terms as can be known.
  if (layout.language !== undefined) return questionLanguages({ question: question.languages, paper: [layout.language] });
  return null;
}

/**
 * Hand in one sitting. Returns null when another instance got there first,
 * or the sitting is not one this hands in.
 */
export async function handInAttempt(db: Db, attemptId: string): Promise<AutoHandIn | null> {
  return db.$transaction(
    async (tx) => {
      const claimed = await tx.$executeRaw`
        INSERT INTO "AttemptHandIn" ("attemptId", "source", "submissions", "createdAt")
        VALUES (${attemptId}, 'NONE', 0, now())
        ON CONFLICT ("attemptId") DO NOTHING`;
      if (claimed !== 1) return null;

      const attempt = await tx.assessmentAttempt.findUnique({
        where: { id: attemptId },
        select: { id: true, userId: true, status: true, layout: true },
      });
      if (!attempt || !(AUTO_HAND_IN_STATUSES as readonly string[]).includes(attempt.status)) return null;
      // The candidate's own hand-in may have created its rows between the
      // scan and the claim; theirs is the one that counts.
      const already = await tx.submission.count({ where: { assessmentAttemptId: attemptId } });
      if (already > 0) return null;

      let layout: AttemptLayout;
      try {
        layout = parseAttemptLayout(attempt.layout);
      } catch {
        return {
          attemptId,
          userId: attempt.userId,
          status: attempt.status,
          source: "NONE" as const,
          submissionIds: [],
          skipped: [{ questionId: "*", reason: "layout unreadable" }],
        };
      }

      const { answers, source } = await newestCode(
        tx,
        attemptId,
        layout.questions.map((q) => q.questionId),
      );
      const submissionIds: string[] = [];
      const skipped: Array<{ questionId: string; reason: string }> = [];
      const configs = new Map<string, string | null>();

      for (const question of layout.questions) {
        const answer = answers.get(question.questionId);
        if (!answer || answer.source.trim() === "") continue;

        const accepted = acceptedFor(layout, question);
        if (accepted !== null && !acceptsLanguage(accepted, answer.language)) {
          skipped.push({ questionId: question.questionId, reason: `language ${answer.language} not accepted` });
          continue;
        }

        if (typeof question.editBudget === "number") {
          const starter = await tx.starterCode.findFirst({
            where: { problemVersionId: question.problemVersionId, language: answer.language },
            select: { code: true },
          });
          if (starter && countEditedLines(starter.code, answer.source) > question.editBudget) {
            skipped.push({ questionId: question.questionId, reason: "over the edit budget" });
            continue;
          }
        }

        const version = await tx.problemVersion.findUnique({
          where: { id: question.problemVersionId },
          select: { problemId: true, _count: { select: { testCases: true } } },
        });
        if (!version || version._count.testCases === 0) {
          skipped.push({ questionId: question.questionId, reason: "no tests" });
          continue;
        }

        if (!configs.has(answer.language)) {
          const config = await tx.languageConfig.findFirst({
            where: { key: answer.language, enabled: true, isCurrent: true },
            select: { id: true },
          });
          configs.set(answer.language, config?.id ?? null);
        }
        const configId = configs.get(answer.language);
        if (!configId) {
          skipped.push({ questionId: question.questionId, reason: `language ${answer.language} not installed` });
          continue;
        }

        const row = await tx.submission.create({
          data: {
            userId: attempt.userId,
            problemId: version.problemId,
            problemVersionId: question.problemVersionId,
            languageConfigId: configId,
            language: answer.language,
            origin: "ASSESSMENT",
            lane: "ASSESSMENT",
            status: "QUEUED",
            judgeState: "PENDING",
            totalCases: version._count.testCases,
            sourceSha256: sha256(answer.source),
            sourceBytes: Buffer.byteLength(answer.source, "utf8"),
            assessmentAttemptId: attemptId,
            source: { create: { source: answer.source } },
          },
          select: { id: true },
        });
        submissionIds.push(row.id);
      }

      await tx.attemptHandIn.update({
        where: { attemptId },
        data: { source, submissions: submissionIds.length },
      });

      return { attemptId, userId: attempt.userId, status: attempt.status, source, submissionIds, skipped };
    },
    { timeout: 60_000 },
  );
}

/**
 * The sweep's pass: hand in up to `limit` sittings, audit each, and report.
 * One sitting failing does not stop the others.
 */
export async function handInFinishedAttempts(
  db: Db,
  options: { readonly limit: number; readonly lookbackDays?: number; readonly dryRun?: boolean },
): Promise<{ readonly handedIn: AutoHandIn[]; readonly failed: number; readonly waiting: number }> {
  const ids = await attemptsAwaitingHandIn(db, options);
  if (options.dryRun === true) return { handedIn: [], failed: 0, waiting: ids.length };
  const handedIn: AutoHandIn[] = [];
  let failed = 0;
  for (const id of ids) {
    try {
      const done = await handInAttempt(db, id);
      if (done) handedIn.push(done);
    } catch (error) {
      failed++;
      console.error(`[hand-in] attempt ${id}: could not hand in`, error);
    }
  }
  if (handedIn.length > 0) {
    await appendAuditEntries(
      db,
      handedIn.map((row) => ({
        actorId: null,
        action: "assessment.attempt.handed_in_automatically",
        entityType: "AssessmentAttempt",
        entityId: row.attemptId,
        targetUserId: row.userId,
        metadata: {
          by: "scheduler",
          status: row.status,
          source: row.source,
          submissions: row.submissionIds.length,
          ...(row.skipped.length > 0 ? { skipped: row.skipped } : {}),
        },
      })),
    );
  }
  return { handedIn, failed, waiting: ids.length };
}

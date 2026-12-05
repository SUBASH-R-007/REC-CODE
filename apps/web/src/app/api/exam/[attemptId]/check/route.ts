import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";
import {
  LANGUAGE_CATALOG,
  LANGUAGE_NOT_ACCEPTED_MESSAGE,
  LIMITS,
  SNAPSHOT_MAX_BYTES,
  SQL_LANGUAGE_KEY,
  acceptsLanguage,
} from "@recx/shared";
import { requireActionUser } from "@/lib/auth/guards";
import { SESSION_COOKIE, hashSessionToken } from "@/lib/auth/session-token";
import { db } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { MAX_JSON_BYTES, readJsonBody } from "@/lib/http/body";
import { endAttemptSession, guardAttempt } from "@/lib/exam/attempt";
import { languagesOfQuestion } from "@/lib/exam/language";
import { attemptLayoutOf } from "@/lib/exam/layout";
import { writeSnapshot } from "@/lib/exam/snapshots";
import { enqueueJudge } from "@/lib/judge/queue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/exam/[attemptId]/check — "Submit code": judge one answer
 * against EVERY test, hidden ones included, without handing the paper in.
 *
 * Run (the route beside this one) answers "does it pass the examples I can
 * see?". A candidate had no way to ask the question that decides their
 * mark — "does it pass the ones I can't?" — until the paper was over. This
 * asks it mid-sitting.
 *
 * **It is a check, not an answer.** The row is an ordinary `Submission` on
 * the ASSESSMENT lane, so it is judged exactly as the final hand-in will
 * be, against the version the attempt froze. But it is written with NO
 * `assessmentAttemptId`, and that is the line that keeps marking where it
 * was: every reader of a sitting's marks (results, the candidate's own
 * result, rejudges, the script a reviewer reads) selects submissions BY
 * that column, and the final hand-in (`submitAttempt`) still creates the
 * marked submission from whatever is in the editor then. A candidate who
 * checks and then changes their code is marked on the code they hand in;
 * one who checks and never submits is auto-submitted from their last
 * snapshot, exactly as before. Origin ASSESSMENT also keeps it out of
 * practice progress, XP and the practice budget (`finalize.ts`).
 *
 * What the candidate learns is what the practice Submit shows: a verdict,
 * how many tests passed, and per-test verdicts — never a hidden test's
 * input, expected output or judge message (`compactTestResults` strips
 * them for every non-sample case). It is budgeted harder than Run
 * (`LIMITS.examCheck`), because each check is every test on the priority
 * lane and each says something about tests the candidate cannot see.
 *
 * The result reads back through the owner-scoped `/api/submissions/[id]`,
 * the same path and panel the practice workspace uses.
 */

const noStore = { "cache-control": "no-store" } as const;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: noStore });
}

const LANGUAGE_IDS = Object.keys(LANGUAGE_CATALOG) as [string, ...string[]];

const bodySchema = z
  .object({
    questionId: z.string().min(1).max(64),
    language: z.enum(LANGUAGE_IDS),
    source: z.string().max(SNAPSHOT_MAX_BYTES),
    /** Milliseconds since the sitting began, for the snapshot's timeline. */
    atMs: z.number().int().min(0),
  })
  .strict();

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

async function currentSessionId(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await db.session.findUnique({
    where: { tokenHash: hashSessionToken(token) },
    select: { id: true },
  });
  return session?.id ?? null;
}

export async function POST(request: Request, context: { params: Promise<{ attemptId: string }> }) {
  const { attemptId } = await context.params;

  let user;
  try {
    user = await requireActionUser();
  } catch (error) {
    if (error instanceof AppError) return json({ error: error.message }, error.status);
    throw error;
  }

  // It carries the candidate's source, so the cap is Run's: the limit on
  // the source itself, with room for the JSON around it (lib/http/body.ts).
  const read = await readJsonBody(request, SNAPSHOT_MAX_BYTES + MAX_JSON_BYTES);
  if (!read.ok) return json({ error: read.status === 413 ? "Submission too large." : "Malformed submission." }, read.status);
  const body = bodySchema.safeParse(read.value);
  if (!body.success) return json({ error: "Malformed submission." }, 400);

  const sessionId = await currentSessionId();
  const guard = await guardAttempt({ request, attemptId, userId: user.id, sessionId });
  if (!guard.ok) {
    await endAttemptSession(attemptId, guard.reason);
    // 409 like every other sitting route: no live sitting to check against,
    // and the client should stop rather than retry.
    return json({ error: guard.message, revokeReason: guard.reason }, 409);
  }

  // The question and its VERSION from the attempt's frozen layout, never
  // from the request: a check is judged against what the candidate is
  // reading, as the final hand-in will be.
  const layout = attemptLayoutOf(guard.attempt);
  const question = layout.questions.find((q) => q.questionId === body.data.questionId);
  if (!question) return json({ error: "That question is not part of this assessment." }, 404);
  /**
   * An output-only question is refused, as Run refuses it: its submission
   * IS the answer, so "check it against the hidden tests" would be "tell me
   * whether my answer is right" — the mark itself, before the paper is in.
   */
  if (question.kind === "ANSWER") {
    return json({ error: "There is nothing to check on this question: hand in the answer itself." }, 409);
  }

  // The language must be one this question accepts — the same rule, from
  // the same place, as Run and the final hand-in.
  const accepted =
    question.kind === "SQL" ? [SQL_LANGUAGE_KEY] : await languagesOfQuestion(layout, question.questionId);
  if (!acceptsLanguage(accepted, body.data.language)) {
    return json({ error: LANGUAGE_NOT_ACCEPTED_MESSAGE }, 400);
  }
  const language = body.data.language;
  if (body.data.source.trim() === "") return json({ error: "Write some code first." }, 400);

  const version = await db.problemVersion.findUnique({
    where: { id: question.problemVersionId },
    select: { id: true, problemId: true, _count: { select: { testCases: true } } },
  });
  if (!version) return json({ error: "That question is not available." }, 404);
  if (version._count.testCases === 0) return json({ error: "This question has no tests to check against." }, 409);

  const config = await db.languageConfig.findFirst({
    where: { key: language, enabled: true, isCurrent: true },
    select: { id: true },
  });
  if (!config) return json({ error: "That language is not available right now." }, 409);

  /**
   * The budget, counted from the rows: this candidate's checks since the
   * sitting began. A check is an ASSESSMENT-origin submission that belongs
   * to no attempt -- the final hand-in's rows always name one -- so these
   * counts can never include a marked answer.
   */
  const since = guard.attempt.startedAt;
  const checks = { userId: user.id, origin: "ASSESSMENT" as const, assessmentAttemptId: null, createdAt: { gte: since } };
  const [inFlight, used] = await Promise.all([
    db.submission.count({ where: { ...checks, status: { in: ["QUEUED", "JUDGING"] } } }),
    db.submission.count({ where: { ...checks, problemVersionId: version.id } }),
  ]);
  if (inFlight >= LIMITS.examCheck.inFlightPerAttempt) {
    return json({ error: "Your last submission is still being judged. Wait for it to finish." }, 429);
  }
  if (used >= LIMITS.examCheck.perQuestion) {
    return json(
      {
        error: `You have checked this question against the hidden tests ${LIMITS.examCheck.perQuestion} times, which is the limit. Your code is saved and will be marked when you hand in the paper.`,
      },
      429,
    );
  }

  // Snapshot first, as Run does: the reviewer's timeline shows what was in
  // the editor when it was checked, and the work is stored before the
  // judge is involved. `RUN`, not `SUBMIT`: SUBMIT marks the hand-in.
  await writeSnapshot(guard, {
    questionId: question.questionId,
    language,
    source: body.data.source,
    trigger: "RUN",
    revision: "CHECK",
    atMs: body.data.atMs,
  });

  const row = await db.submission.create({
    data: {
      userId: user.id,
      problemId: version.problemId,
      // The PINNED version, as the final hand-in uses.
      problemVersionId: version.id,
      languageConfigId: config.id,
      language,
      origin: "ASSESSMENT",
      lane: "ASSESSMENT",
      status: "QUEUED",
      judgeState: "PENDING",
      totalCases: version._count.testCases,
      sourceSha256: sha256(body.data.source),
      sourceBytes: Buffer.byteLength(body.data.source, "utf8"),
      // Deliberately none: see the header. This is what keeps a check out
      // of every mark.
      assessmentAttemptId: null,
      /**
       * But it does belong to this sitting, and saying so is what lets
       * staff watch checks land while the paper is being sat, and lets
       * the marking recognise a hand-in byte-identical to a program that
       * already passed here (`settleHandIn`). Never read as a mark.
       */
      checkAttemptId: guard.attempt.id,
      source: { create: { source: body.data.source } },
    },
    select: { id: true },
  });

  // Postgres is truth, Redis is transport: committed, then enqueued; the
  // reconciler picks it up if Redis is down.
  const queued = await enqueueJudge("submission", row.id, "ASSESSMENT");
  if (queued) {
    await db.submission.updateMany({
      where: { id: row.id, judgeState: "PENDING" },
      data: { judgeState: "DISPATCHED" },
    });
  }

  return json({ submissionId: row.id });
}

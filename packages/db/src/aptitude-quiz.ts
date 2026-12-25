import { campusDayDate, type AnswerKey } from "@recx/shared";
import {
  APTITUDE_QUIZ_GRACE_MS,
  attemptOver,
  markPaper,
  parsePaper,
  parseStoredAnswers,
  type AptitudeQuizEnding,
  type StoredQuizAnswer,
} from "@recx/shared/aptitude-quiz";
import type { Db } from "./index";

/**
 * Marking and closing an aptitude quiz attempt (December 2026), in one place
 * because it has two callers, as a full mock does (mock.ts): the web app when
 * a student hands in, and the scheduler when an attempt's time has run out
 * or staff closed the quiz.
 *
 * Closing is a deadline, never a penalty: it marks the answers that were
 * saved. Nothing here writes an integrity flag, and no XP is paid.
 */

export interface ClosedQuizAttempt {
  /** False when the attempt had already been closed; its marks stand. */
  readonly closed: boolean;
}

export async function closeAptitudeQuizAttempt(
  db: Db,
  args: {
    readonly attemptId: string;
    readonly ending: AptitudeQuizEnding;
    /** When the attempt ended: now for a hand-in, the deadline for one that ran out. */
    readonly at: Date;
    /** The final answers of a hand-in; left out, the saved ones are marked. */
    readonly answers?: Readonly<Record<string, StoredQuizAnswer>>;
  },
): Promise<ClosedQuizAttempt | null> {
  const owner = await db.aptitudeQuizAttempt.findUnique({ where: { id: args.attemptId }, select: { userId: true } });
  if (!owner) return null;

  return db.$transaction(async (tx) => {
    // The per-user lock every writer of ActivityDay takes, then the row, so a
    // hand-in and the sweep arriving together mark the attempt once.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"user:" + owner.userId}))`;
    const attempt = await tx.aptitudeQuizAttempt.findUniqueOrThrow({
      where: { id: args.attemptId },
      select: {
        id: true,
        userId: true,
        submittedAt: true,
        layout: true,
        answers: true,
        quiz: { select: { marksPerCorrect: true, negativeMarkFraction: true } },
      },
    });
    if (attempt.submittedAt !== null) return { closed: false };

    const paper = parsePaper(attempt.layout);
    const answers = args.answers ?? parseStoredAnswers(attempt.answers);
    const questions = await tx.aptitudeQuestion.findMany({
      where: { id: { in: paper.map((e) => e.q) } },
      select: { id: true, kind: true, topic: true, correctOptionIndexes: true, numericAnswer: true, numericTolerance: true },
    });
    const keys = new Map<string, AnswerKey>(
      questions.map((q) => [
        q.id,
        {
          kind: q.kind,
          correctOptionIndexes: q.correctOptionIndexes,
          numericAnswer: q.numericAnswer?.toString() ?? null,
          numericTolerance: q.numericTolerance?.toString() ?? null,
        },
      ]),
    );
    const marks = markPaper(paper, keys, answers, attempt.quiz);

    const moved = await tx.aptitudeQuizAttempt.updateMany({
      where: { id: attempt.id, submittedAt: null },
      data: {
        submittedAt: args.at,
        ending: args.ending,
        answers: answers as never,
        score: marks.score,
        maxScore: marks.maxScore,
        percent: marks.percent,
        correctCount: marks.correct,
        wrongCount: marks.wrong,
        unansweredCount: marks.unanswered,
      },
    });
    if (moved.count !== 1) return { closed: false };

    // The student's own accuracy by topic, as practice and mocks keep it: an
    // answered question counts, a blank does not.
    const byTopic = new Map<(typeof questions)[number]["topic"], { attempted: number; correct: number }>();
    for (const q of questions) {
      const state = marks.states[q.id];
      if (state !== "CORRECT" && state !== "WRONG") continue;
      const row = byTopic.get(q.topic) ?? { attempted: 0, correct: 0 };
      row.attempted += 1;
      if (state === "CORRECT") row.correct += 1;
      byTopic.set(q.topic, row);
    }
    for (const [topic, row] of byTopic) {
      await tx.aptitudeUserTopicStat.upsert({
        where: { userId_topic: { userId: attempt.userId, topic } },
        create: { userId: attempt.userId, topic, ...row, lastAttemptedAt: args.at },
        update: { attempted: { increment: row.attempted }, correct: { increment: row.correct }, lastAttemptedAt: args.at },
      });
    }

    // Sitting a quiz is a day's work, whatever the marks.
    const answered = marks.correct + marks.wrong;
    if (answered > 0) {
      const date = campusDayDate(args.at);
      await tx.activityDay.upsert({
        where: { userId_date: { userId: attempt.userId, date } },
        create: { userId: attempt.userId, date, aptitudeAnswers: answered },
        update: { aptitudeAnswers: { increment: answered } },
      });
      await tx.user.updateMany({
        where: { id: attempt.userId, OR: [{ lastActiveAt: null }, { lastActiveAt: { lt: args.at } }] },
        data: { lastActiveAt: args.at },
      });
    }
    return { closed: true };
  });
}

/** Close every attempt whose time is up, or whose quiz staff closed. Returns how many this call closed. */
export async function closeDueAptitudeQuizAttempts(db: Db, args: { readonly now: Date; readonly limit: number }): Promise<number> {
  const late = new Date(args.now.getTime() - APTITUDE_QUIZ_GRACE_MS);
  const due = await db.aptitudeQuizAttempt.findMany({
    where: {
      submittedAt: null,
      OR: [{ deadlineAt: { lte: late } }, { quiz: { closesAt: { lte: late } } }, { quiz: { status: "CLOSED" } }],
    },
    orderBy: { startedAt: "asc" },
    take: args.limit,
    select: { id: true, deadlineAt: true, quiz: { select: { status: true, opensAt: true, closesAt: true, closedAt: true } } },
  });
  let closed = 0;
  for (const attempt of due) {
    const over = attemptOver(attempt, attempt.quiz, args.now);
    if (!over) continue;
    const result = await closeAptitudeQuizAttempt(db, { attemptId: attempt.id, ending: over.ending, at: over.at });
    if (result?.closed) closed += 1;
  }
  return closed;
}

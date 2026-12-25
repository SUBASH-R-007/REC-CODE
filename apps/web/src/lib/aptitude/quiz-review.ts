import "server-only";
import type { AnswerState } from "@recx/shared";
import { answersWait, markPaper, parsePaper, parseStoredAnswers } from "@recx/shared/aptitude-quiz";
import { db } from "@/lib/db";
import { APTITUDE_ANSWER_SELECT, APTITUDE_PASSAGE_SELECT } from "@/server/queries/aptitude-select";

/**
 * A finished quiz attempt with its answers and worked explanations (December
 * 2026): the only student-side read of a quiz's key.
 *
 * The gate is asked before the key is read: the attempt is this student's
 * and handed in, the quiz shows its answers by now, and they have no further
 * attempt it would help with.
 */

export interface ReviewedQuestion {
  readonly id: string;
  readonly stem: string;
  readonly passage: { readonly title: string; readonly body: string } | null;
  readonly numericUnit: string | null;
  readonly numericAnswer: string | null;
  readonly numberGiven: number | null;
  readonly options: ReadonlyArray<{ readonly text: string; readonly correct: boolean; readonly chosen: boolean }>;
  readonly state: AnswerState;
  readonly explanation: string;
}

export type QuizReview =
  | { readonly shown: true; readonly quizId: string; readonly title: string; readonly number: number; readonly questions: readonly ReviewedQuestion[] }
  | { readonly shown: false; readonly quizId: string; readonly title: string; readonly why: string };

export async function quizReviewFor(userId: string, attemptId: string, now: Date): Promise<QuizReview | null> {
  const attempt = await db.aptitudeQuizAttempt.findFirst({
    where: { id: attemptId, userId, submittedAt: { not: null } },
    select: {
      attemptNumber: true,
      layout: true,
      answers: true,
      quiz: {
        select: {
          id: true,
          title: true,
          status: true,
          opensAt: true,
          closesAt: true,
          closedAt: true,
          maxAttempts: true,
          showAnswers: true,
          marksPerCorrect: true,
          negativeMarkFraction: true,
          attempts: { where: { userId }, select: { submittedAt: true } },
        },
      },
    },
  });
  if (!attempt) return null;
  const { quiz } = attempt;
  const why = answersWait(quiz, quiz.attempts, now);
  if (why !== null) return { shown: false, quizId: quiz.id, title: quiz.title, why };

  const paper = parsePaper(attempt.layout);
  const answers = parseStoredAnswers(attempt.answers);
  const rows = await db.aptitudeQuestion.findMany({
    where: { id: { in: paper.map((e) => e.q) } },
    select: { ...APTITUDE_ANSWER_SELECT, passage: { select: APTITUDE_PASSAGE_SELECT } },
  });
  const byId = new Map(rows.map((q) => [q.id, q]));
  const keys = new Map(
    rows.map((q) => [
      q.id,
      {
        kind: q.kind,
        correctOptionIndexes: q.correctOptionIndexes,
        numericAnswer: q.numericAnswer?.toString() ?? null,
        numericTolerance: q.numericTolerance?.toString() ?? null,
      },
    ]),
  );
  const { states } = markPaper(paper, keys, answers, quiz);
  return {
    shown: true,
    quizId: quiz.id,
    title: quiz.title,
    number: attempt.attemptNumber,
    questions: paper.flatMap((entry) => {
      const q = byId.get(entry.q);
      if (!q) return [];
      const a = answers[q.id];
      return [
        {
          id: q.id,
          stem: q.stem,
          passage: q.passage ? { title: q.passage.title, body: q.passage.body } : null,
          numericUnit: q.numericUnit,
          numericAnswer: q.numericAnswer?.toString() ?? null,
          numberGiven: a?.n ?? null,
          options: entry.o.map((i) => ({
            text: q.options[i] ?? "",
            correct: q.correctOptionIndexes.includes(i),
            chosen: a?.s.includes(i) ?? false,
          })),
          state: states[q.id] ?? "UNANSWERED",
          explanation: q.explanation,
        },
      ];
    }),
  };
}

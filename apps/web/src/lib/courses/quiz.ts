import "server-only";
import { randomInt } from "node:crypto";
import type { Prisma } from "@recx/db";
import {
  COURSE_LIMITS,
  QUIZ_SUBMIT_GRACE_MS,
  markQuiz,
  parseQuizLayout,
  quizLayout,
  storedAnswers,
  type QuizLayoutEntry,
} from "@recx/shared/courses";
import { z } from "zod";
import { db } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { isCourseStaff, itemForViewer, type Viewer } from "@/lib/courses/student";

/**
 * Course quizzes, the student's side (December 2026).
 *
 * An attempt fixes its layout when it starts (question and option order,
 * shuffled if the quiz says so) and, for a timed quiz, its deadline. The
 * student's choices are saved as they go, in STORED option indexes mapped
 * through that layout, so a closed tab loses nothing; the submit marks them
 * against the current key. An attempt whose time ran out is closed with what
 * was saved by then -- on its own next read, never left open.
 *
 * The key never leaves the server before it may: this module is the only
 * student-side code that reads `correctIndexes` (tests/repo/course-quiz-key
 * .test.ts), and it copies the key into a view only when the quiz reveals
 * answers -- after every attempt of a practice quiz, and after the LAST
 * allowed attempt of a graded one, so the key is never a head start on the
 * next try.
 *
 * Staff previewing a course see the quiz but cannot start an attempt.
 */

export const QUIZ_MESSAGES = Object.freeze({
  noQuestions: "This quiz has no questions yet.",
  noAttemptsLeft: "You have used every attempt for this quiz.",
  locked: "Finish the earlier topics of this course first.",
  preview: "Staff preview: attempts are for enrolled students.",
  closed: "That attempt is already submitted.",
});

const random = () => randomInt(0, 2 ** 32) / 2 ** 32;

/** An attempt whose deadline (plus the grace for a late submit) has passed. */
function expired(attempt: { deadlineAt: Date | null }, now: Date): boolean {
  return attempt.deadlineAt !== null && now.getTime() > attempt.deadlineAt.getTime() + QUIZ_SUBMIT_GRACE_MS;
}

function answersOf(value: Prisma.JsonValue | null): Record<string, number[]> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const out: Record<string, number[]> = {};
  for (const [id, picks] of Object.entries(value)) {
    if (Array.isArray(picks) && picks.every((p) => Number.isInteger(p))) out[id] = picks as number[];
  }
  return out;
}

/** Mark and close one attempt with the answers given. Returns false when someone else closed it first. */
async function close(attemptId: string, quizId: string, layout: QuizLayoutEntry[], answers: Record<string, number[]>, now: Date) {
  const questions = await db.courseQuizQuestion.findMany({
    where: { quizId },
    select: { id: true, options: true, correctIndexes: true, points: true },
  });
  const marking = markQuiz(questions, layout, answers);
  const updated = await db.courseQuizAttempt.updateMany({
    where: { id: attemptId, submittedAt: null },
    data: { submittedAt: now, answers, score: marking.score, maxScore: marking.maxScore },
  });
  return updated.count === 1;
}

/** Close every attempt of this student on this quiz whose time ran out (with what they saved). */
async function closeExpired(userId: string, quizId: string, now: Date): Promise<void> {
  const open = await db.courseQuizAttempt.findMany({
    where: { userId, quizId, submittedAt: null, deadlineAt: { not: null } },
    select: { id: true, deadlineAt: true, layout: true, answers: true },
  });
  for (const a of open) {
    if (!expired(a, now)) continue;
    await close(a.id, quizId, parseQuizLayout(a.layout) ?? [], answersOf(a.answers), now);
  }
}

/** The quiz item, checked for this student: theirs, released, not locked. */
async function quizItem(viewer: Viewer, itemId: string, now: Date) {
  const found = await itemForViewer(viewer, itemId, now);
  if (!found || found.item.kind !== "QUIZ" || !found.item.quiz) throw new NotFoundError("That quiz is not available.");
  if (found.preview) throw new ForbiddenError(QUIZ_MESSAGES.preview);
  if (found.locked) throw new ForbiddenError(QUIZ_MESSAGES.locked);
  return { ...found, quiz: found.item.quiz };
}

/** Start an attempt, or return the one already running. */
export async function startAttempt(viewer: Viewer, itemId: string, now = new Date()): Promise<{ attemptId: string }> {
  const { course, quiz } = await quizItem(viewer, itemId, now);
  await closeExpired(viewer.id, quiz.id, now);

  const running = await db.courseQuizAttempt.findFirst({
    where: { userId: viewer.id, quizId: quiz.id, submittedAt: null },
    orderBy: { startedAt: "desc" },
    select: { id: true },
  });
  if (running) return { attemptId: running.id };

  const questions = await db.courseQuizQuestion.findMany({
    where: { quizId: quiz.id },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, options: true },
  });
  if (questions.length === 0) throw new ValidationError(QUIZ_MESSAGES.noQuestions);
  const settings = await db.courseQuiz.findUniqueOrThrow({ where: { id: quiz.id }, select: { shuffle: true } });

  // Serialised per student and quiz, so a double click cannot start two
  // attempts or slip past the attempt limit.
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`course-quiz:${quiz.id}:${viewer.id}`}))`;
    const again = await tx.courseQuizAttempt.findFirst({
      where: { userId: viewer.id, quizId: quiz.id, submittedAt: null },
      select: { id: true },
    });
    if (again) return { attemptId: again.id };
    if (quiz.mode === "GRADED" && quiz.maxAttempts !== null) {
      const used = await tx.courseQuizAttempt.count({ where: { userId: viewer.id, quizId: quiz.id } });
      if (used >= quiz.maxAttempts) throw new ConflictError(QUIZ_MESSAGES.noAttemptsLeft);
    }
    const layout = quizLayout(questions, settings.shuffle, random);
    const created = await tx.courseQuizAttempt.create({
      data: {
        quizId: quiz.id,
        userId: viewer.id,
        courseId: course.id,
        startedAt: now,
        deadlineAt: quiz.timeLimitMinutes ? new Date(now.getTime() + quiz.timeLimitMinutes * 60_000) : null,
        layout: layout as unknown as Prisma.InputJsonValue,
        answers: {},
      },
      select: { id: true },
    });
    return { attemptId: created.id };
  });
}

/** Choices as the page sends them: question id → display positions. */
export const quizChoicesSchema = z
  .record(z.string().min(1).max(64), z.array(z.number().int().min(0).max(COURSE_LIMITS.optionsMax - 1)).max(COURSE_LIMITS.optionsMax))
  .refine((r) => Object.keys(r).length <= COURSE_LIMITS.questionsPerQuiz, "Too many answers.");

async function ownOpenAttempt(viewer: Viewer, attemptId: string) {
  const attempt = await db.courseQuizAttempt.findFirst({
    where: { id: attemptId, userId: viewer.id },
    select: { id: true, quizId: true, layout: true, answers: true, deadlineAt: true, submittedAt: true, quiz: { select: { itemId: true } } },
  });
  if (!attempt) throw new NotFoundError("That attempt was not found.");
  return attempt;
}

/** Save the choices so far. Refused once the attempt is submitted or out of time. */
export async function saveAnswers(
  viewer: Viewer,
  attemptId: string,
  choices: Record<string, number[]>,
  now = new Date(),
): Promise<{ saved: boolean }> {
  const attempt = await ownOpenAttempt(viewer, attemptId);
  if (attempt.submittedAt) throw new ConflictError(QUIZ_MESSAGES.closed);
  if (expired(attempt, now)) {
    await closeExpired(viewer.id, attempt.quizId, now);
    throw new ConflictError("Time is up for this attempt. It was submitted with what you had saved.");
  }
  // Still theirs to answer: the course, topic and lock are checked again.
  await quizItem(viewer, attempt.quiz.itemId, now);
  const layout = parseQuizLayout(attempt.layout) ?? [];
  const stored = storedAnswers(layout, choices);
  const updated = await db.courseQuizAttempt.updateMany({
    where: { id: attempt.id, submittedAt: null },
    data: { answers: stored },
  });
  return { saved: updated.count === 1 };
}

/** Submit: mark against the current key and close. Late (past the grace) closes with what was saved instead. */
export async function submitAttempt(
  viewer: Viewer,
  attemptId: string,
  choices: Record<string, number[]>,
  now = new Date(),
): Promise<{ score: number; maxScore: number }> {
  const attempt = await ownOpenAttempt(viewer, attemptId);
  if (attempt.submittedAt) throw new ConflictError(QUIZ_MESSAGES.closed);
  const layout = parseQuizLayout(attempt.layout) ?? [];
  if (expired(attempt, now)) {
    await close(attempt.id, attempt.quizId, layout, answersOf(attempt.answers), now);
  } else {
    await quizItem(viewer, attempt.quiz.itemId, now);
    const closed = await close(attempt.id, attempt.quizId, layout, storedAnswers(layout, choices), now);
    if (!closed) throw new ConflictError(QUIZ_MESSAGES.closed);
  }
  const done = await db.courseQuizAttempt.findUniqueOrThrow({ where: { id: attempt.id }, select: { score: true, maxScore: true } });
  return { score: done.score ?? 0, maxScore: done.maxScore ?? 0 };
}

export interface QuizQuestionView {
  readonly id: string;
  readonly stem: string;
  readonly points: number;
  /** Options in this attempt's display order. */
  readonly options: readonly string[];
  /** More than one option is correct ("choose all that apply"). Telling, but fair: the student must know how to answer. */
  readonly multiple: boolean;
  /** Display positions the student chose. */
  readonly chosen: readonly number[];
  /** Only when the key may be shown. */
  readonly reveal: { readonly correct: readonly number[]; readonly explanation: string; readonly right: boolean } | null;
}

export interface QuizAttemptView {
  readonly id: string;
  readonly startedAt: Date;
  readonly deadlineAt: Date | null;
  readonly submittedAt: Date | null;
  readonly score: number | null;
  readonly maxScore: number | null;
  readonly questions: readonly QuizQuestionView[];
}

export interface QuizState {
  readonly mode: "GRADED" | "PRACTICE";
  readonly maxAttempts: number | null;
  readonly attemptsUsed: number;
  readonly attemptsLeft: number | null;
  readonly timeLimitMinutes: number | null;
  readonly passPercent: number;
  readonly revealAnswers: boolean;
  readonly running: QuizAttemptView | null;
  /** An attempt out of time and never submitted, waiting to be closed. */
  readonly overdueId: string | null;
  /** Submitted attempts, newest first, without their questions. */
  readonly history: ReadonlyArray<{ id: string; submittedAt: Date; score: number; maxScore: number }>;
  /** The latest submitted attempt with its questions, if any. */
  readonly last: QuizAttemptView | null;
}

/** Everything the quiz page shows this student. A read: it writes nothing. */
export async function quizState(viewer: Viewer, quizId: string, now = new Date()): Promise<QuizState> {
  const quiz = await db.courseQuiz.findUniqueOrThrow({
    where: { id: quizId },
    select: { mode: true, maxAttempts: true, timeLimitMinutes: true, passPercent: true, revealAnswers: true },
  });
  const attempts = isCourseStaff(viewer.role)
    ? []
    : await db.courseQuizAttempt.findMany({
        where: { userId: viewer.id, quizId },
        orderBy: { startedAt: "desc" },
        select: { id: true, startedAt: true, deadlineAt: true, submittedAt: true, score: true, maxScore: true, layout: true, answers: true },
      });
  const used = attempts.length;
  const attemptsLeft = quiz.mode === "GRADED" && quiz.maxAttempts !== null ? Math.max(0, quiz.maxAttempts - used) : null;
  const runningRow = attempts.find((a) => a.submittedAt === null && !expired(a, now)) ?? null;
  // An attempt whose time ran out but was never submitted (the tab closed):
  // the page offers to finish it, which closes it with what was saved. Not
  // closed here -- a page read writes nothing.
  const overdue = attempts.find((a) => a.submittedAt === null && expired(a, now)) ?? null;
  const lastRow = attempts.find((a) => a.submittedAt !== null) ?? null;
  const reveal =
    quiz.revealAnswers && (quiz.mode === "PRACTICE" || (attemptsLeft === 0 && runningRow === null && overdue === null));

  // One read of the questions the two attempts showed. The key is read here
  // because the page must say "choose all that apply", and is copied into
  // the view only when it may be revealed (viewOf below).
  const needed = [runningRow, lastRow].filter((a): a is NonNullable<typeof a> => a !== null);
  const ids = new Set(needed.flatMap((a) => (parseQuizLayout(a.layout) ?? []).map((e) => e.q)));
  const questions =
    ids.size === 0
      ? []
      : await db.courseQuizQuestion.findMany({
          where: { quizId, id: { in: [...ids] } },
          select: { id: true, stem: true, options: true, points: true, correctIndexes: true, explanation: true },
        });
  const byId = new Map(questions.map((q) => [q.id, q]));

  const viewOf = (a: NonNullable<typeof runningRow>, showKey: boolean): QuizAttemptView => {
    const layout = parseQuizLayout(a.layout) ?? [];
    const saved = answersOf(a.answers);
    const qs: QuizQuestionView[] = [];
    for (const entry of layout) {
      const q = byId.get(entry.q);
      if (!q) continue;
      const pos = (stored: number) => entry.o.indexOf(stored);
      const chosen = (saved[entry.q] ?? []).map(pos).filter((p) => p >= 0);
      const key = showKey ? q.correctIndexes : null;
      qs.push({
        id: q.id,
        stem: q.stem,
        points: q.points,
        options: entry.o.map((i) => q.options[i] ?? ""),
        multiple: q.correctIndexes.length > 1,
        chosen,
        reveal: key
          ? {
              correct: key.map(pos).filter((p) => p >= 0),
              explanation: q.explanation,
              right:
                (saved[entry.q] ?? []).length === key.length && key.every((k) => (saved[entry.q] ?? []).includes(k)),
            }
          : null,
      });
    }
    return {
      id: a.id,
      startedAt: a.startedAt,
      deadlineAt: a.deadlineAt,
      submittedAt: a.submittedAt,
      score: a.score,
      maxScore: a.maxScore,
      questions: qs,
    };
  };

  return {
    mode: quiz.mode,
    maxAttempts: quiz.maxAttempts,
    attemptsUsed: used,
    attemptsLeft,
    timeLimitMinutes: quiz.timeLimitMinutes,
    passPercent: quiz.passPercent,
    revealAnswers: quiz.revealAnswers,
    running: runningRow ? viewOf(runningRow, false) : null,
    overdueId: overdue?.id ?? null,
    history: attempts
      .filter((a) => a.submittedAt !== null)
      .map((a) => ({ id: a.id, submittedAt: a.submittedAt as Date, score: a.score ?? 0, maxScore: a.maxScore ?? 0 })),
    last: lastRow ? viewOf(lastRow, reveal) : null,
  };
}

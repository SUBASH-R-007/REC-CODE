import "server-only";
import { randomInt } from "node:crypto";
import type { Prisma, Role } from "@recx/db";
import { closeAptitudeQuizAttempt } from "@recx/db/aptitude-quiz";
import { accommodatedDurationSec } from "@recx/shared";
import {
  answersWait,
  attemptEndsAt,
  attemptOver,
  layoutPaper,
  leftTooOften,
  mayShow,
  parsePaper,
  parseStoredAnswers,
  quizPhase,
  storeResponses,
  type AptitudeQuizEnding,
  type AptitudeQuizReveal,
  type QuizResponse,
} from "@recx/shared/aptitude-quiz";
import { db } from "@/lib/db";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/lib/errors";
import { hitRateLimit } from "@/lib/rate-limit";
import { quizzesForStudentWhere } from "@/lib/exam/audience";
import { extraTimeFor, leavingIsExcused } from "@/lib/aptitude/accommodation";
import { chooseQuestions, quizSize, quizSources } from "@/lib/aptitude/quiz-paper";
import { APTITUDE_PASSAGE_SELECT, APTITUDE_PUBLIC_SELECT } from "@/server/queries/aptitude-select";

/**
 * Aptitude quizzes, the student's side (December 2026).
 *
 * An attempt fixes its paper and its own deadline when it starts. Choices are
 * saved as they are made, in the question's own option order, so a closed
 * laptop loses nothing; the hand-in, the clock and the scheduler all mark
 * through packages/db/src/aptitude-quiz.ts.
 *
 * This module never reads the answer key. What a finished attempt may show
 * of it is quiz-review.ts's business.
 *
 * Restricted mode is the page asking for full screen, as on a practice
 * problem. What reaches the server is that the student left, which is
 * counted, and which hands the attempt in only when staff set a limit and
 * the student was told it before starting. No flag, no integrity score
 * (docs/PROCTORING.md section 6).
 */

export interface Student {
  readonly id: string;
  readonly role: Role;
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
}

export const QUIZ_NOT_FOUND = "That quiz is not available to you.";
const FINISHED = "That attempt has already been handed in.";

const random = () => randomInt(0, 2 ** 32) / 2 ** 32;

const QUIZ_SELECT = {
  id: true,
  title: true,
  instructions: true,
  status: true,
  opensAt: true,
  closesAt: true,
  closedAt: true,
  timeLimitMinutes: true,
  maxAttempts: true,
  passPercent: true,
  marksPerCorrect: true,
  negativeMarkFraction: true,
  shuffleQuestions: true,
  shuffleOptions: true,
  showMarks: true,
  showAnswers: true,
  restricted: true,
  maxLeaves: true,
} as const;

/** Published for this student, or one they have already taken. */
function visibleTo(student: Student): Prisma.AptitudeQuizWhereInput {
  return {
    status: { not: "DRAFT" },
    OR: [quizzesForStudentWhere(student), { attempts: { some: { userId: student.id } } }],
  };
}

export interface QuizCard {
  readonly id: string;
  readonly title: string;
  readonly phase: "upcoming" | "open" | "over";
  readonly opensAt: Date | null;
  readonly closesAt: Date | null;
  readonly questions: number;
  readonly timeLimitMinutes: number | null;
  readonly restricted: boolean;
  readonly running: boolean;
  /** Null = unlimited. */
  readonly attemptsLeft: number | null;
  readonly attemptsUsed: number;
  /** The best finished attempt, when its marks may be shown. */
  readonly bestPercent: number | null;
}

/** The hub's quizzes: open or coming up for this student, and the ones they have taken. */
export async function quizCardsFor(student: Student, now: Date): Promise<QuizCard[]> {
  if (student.role !== "STUDENT") return [];
  const quizzes = await db.aptitudeQuiz.findMany({
    where: visibleTo(student),
    orderBy: [{ opensAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: 100,
    select: {
      ...QUIZ_SELECT,
      draws: { select: { count: true } },
      _count: { select: { questions: { where: { question: { status: "PUBLISHED" } } } } },
      attempts: { where: { userId: student.id }, select: { submittedAt: true, percent: true } },
    },
  });
  return quizzes.flatMap((quiz) => {
    const phase = quizPhase(quiz, now);
    // Over and never taken: there is nothing here for the student to do or read.
    if (phase === "draft" || (phase === "over" && quiz.attempts.length === 0)) return [];
    const done = quiz.attempts.filter((a) => a.submittedAt !== null);
    return [
      {
        id: quiz.id,
        title: quiz.title,
        phase,
        opensAt: quiz.opensAt,
        closesAt: quiz.closesAt,
        questions: quiz._count.questions + quiz.draws.reduce((sum, d) => sum + d.count, 0),
        timeLimitMinutes: quiz.timeLimitMinutes,
        restricted: quiz.restricted,
        running: done.length < quiz.attempts.length,
        attemptsUsed: quiz.attempts.length,
        attemptsLeft: quiz.maxAttempts === null ? null : Math.max(0, quiz.maxAttempts - quiz.attempts.length),
        bestPercent: done.length > 0 && mayShow(quiz.showMarks, quiz, now) ? Math.max(...done.map((a) => a.percent ?? 0)) : null,
      },
    ];
  });
}

export interface RunningQuestion {
  readonly id: string;
  readonly kind: "SINGLE_CHOICE" | "MULTI_CHOICE" | "NUMERIC_ENTRY" | "PASSAGE_GROUPED";
  readonly stem: string;
  /** In this attempt's order. */
  readonly options: readonly string[];
  readonly numericUnit: string | null;
  readonly passage: { readonly title: string; readonly body: string } | null;
  readonly response: QuizResponse;
}

export interface FinishedAttempt {
  readonly id: string;
  readonly number: number;
  readonly submittedAt: Date;
  readonly ending: AptitudeQuizEnding;
  /** Null until marks may be shown. */
  readonly marks: { readonly score: number; readonly maxScore: number; readonly percent: number; readonly correct: number; readonly wrong: number; readonly unanswered: number } | null;
}

export interface QuizPage {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  readonly phase: "upcoming" | "open" | "over";
  readonly opensAt: Date | null;
  readonly closesAt: Date | null;
  readonly questions: number;
  readonly timeLimitMinutes: number | null;
  readonly extraTime: boolean;
  readonly maxAttempts: number | null;
  readonly attemptsLeft: number | null;
  readonly passPercent: number;
  readonly marksPerCorrect: number;
  readonly negativeMarks: number;
  readonly showMarks: AptitudeQuizReveal;
  readonly showAnswers: AptitudeQuizReveal;
  /** Why finished attempts do not show the worked answers yet; null when they do. */
  readonly answersWait: string | null;
  readonly restricted: boolean;
  readonly maxLeaves: number | null;
  readonly needsCode: boolean;
  /** The bank can no longer fill the paper (questions retired since it was published). */
  readonly unready: boolean;
  readonly running: {
    readonly id: string;
    readonly endsAt: Date | null;
    readonly leaves: number;
    /** Its time is up and it is waiting to be marked. */
    readonly timeUp: boolean;
    readonly questions: readonly RunningQuestion[];
  } | null;
  readonly finished: readonly FinishedAttempt[];
}

/** Everything the quiz page shows this student. A read: it writes nothing. */
export async function quizPageFor(student: Student, quizId: string, now: Date): Promise<QuizPage | null> {
  if (student.role !== "STUDENT") return null;
  const quiz = await db.aptitudeQuiz.findFirst({
    where: { id: quizId, ...visibleTo(student) },
    select: {
      ...QUIZ_SELECT,
      accessCode: true,
      attempts: {
        where: { userId: student.id },
        orderBy: { attemptNumber: "desc" },
        select: {
          id: true,
          attemptNumber: true,
          deadlineAt: true,
          layout: true,
          answers: true,
          leaves: true,
          submittedAt: true,
          ending: true,
          score: true,
          maxScore: true,
          percent: true,
          correctCount: true,
          wrongCount: true,
          unansweredCount: true,
        },
      },
    },
  });
  if (!quiz) return null;
  const phase = quizPhase(quiz, now);
  if (phase === "draft") return null;

  const open = quiz.attempts.find((a) => a.submittedAt === null) ?? null;
  const timeUp = open !== null && attemptOver(open, quiz, now, 0) !== null;
  const [sources, extra, excused] = await Promise.all([
    quizSources(db, quiz.id),
    extraTimeFor(student.id, now),
    leavingIsExcused(student.id, now),
  ]);
  const showMarks = mayShow(quiz.showMarks, quiz, now);
  const attemptsLeft = quiz.maxAttempts === null ? null : Math.max(0, quiz.maxAttempts - quiz.attempts.length);

  return {
    id: quiz.id,
    title: quiz.title,
    instructions: quiz.instructions,
    phase,
    opensAt: quiz.opensAt,
    closesAt: quiz.closesAt,
    questions: quizSize(sources),
    timeLimitMinutes: quiz.timeLimitMinutes === null ? null : Math.floor(accommodatedDurationSec(quiz.timeLimitMinutes * 60, extra.extra) / 60),
    extraTime: quiz.timeLimitMinutes !== null && (extra.extra.extraTimePercent > 0 || extra.extra.extraTimeMinutes > 0),
    maxAttempts: quiz.maxAttempts,
    attemptsLeft,
    passPercent: quiz.passPercent,
    marksPerCorrect: quiz.marksPerCorrect,
    negativeMarks: Math.round(quiz.marksPerCorrect * quiz.negativeMarkFraction * 1_000) / 1_000,
    showMarks: quiz.showMarks,
    showAnswers: quiz.showAnswers,
    answersWait: answersWait(quiz, quiz.attempts, now),
    restricted: quiz.restricted,
    maxLeaves: excused ? null : quiz.maxLeaves,
    needsCode: quiz.accessCode !== null,
    unready: phase === "open" && open === null && chooseQuestions(sources, () => 0) === null,
    running: open
      ? {
          id: open.id,
          endsAt: attemptEndsAt(open, quiz),
          leaves: open.leaves,
          timeUp,
          // Once the time is up the paper is not served again.
          questions: timeUp ? [] : await runningQuestions(open.layout, open.answers),
        }
      : null,
    finished: quiz.attempts
      .filter((a) => a.submittedAt !== null)
      .map((a) => ({
        id: a.id,
        number: a.attemptNumber,
        submittedAt: a.submittedAt as Date,
        ending: a.ending ?? "STUDENT",
        marks: showMarks
          ? {
              score: a.score ?? 0,
              maxScore: a.maxScore ?? 0,
              percent: a.percent ?? 0,
              correct: a.correctCount,
              wrong: a.wrongCount,
              unanswered: a.unansweredCount,
            }
          : null,
      })),
  };
}

async function runningQuestions(layout: Prisma.JsonValue, answers: Prisma.JsonValue): Promise<RunningQuestion[]> {
  const paper = parsePaper(layout);
  const saved = parseStoredAnswers(answers);
  const rows = await db.aptitudeQuestion.findMany({
    where: { id: { in: paper.map((e) => e.q) } },
    select: { ...APTITUDE_PUBLIC_SELECT, passage: { select: APTITUDE_PASSAGE_SELECT } },
  });
  const byId = new Map(rows.map((q) => [q.id, q]));
  return paper.flatMap((entry) => {
    const q = byId.get(entry.q);
    if (!q) return [];
    const a = saved[q.id];
    return [
      {
        id: q.id,
        kind: q.kind,
        stem: q.stem,
        options: entry.o.map((i) => q.options[i] ?? ""),
        numericUnit: q.numericUnit,
        passage: q.passage ? { title: q.passage.title, body: q.passage.body } : null,
        response: {
          picks: (a?.s ?? []).map((i) => entry.o.indexOf(i)).filter((i) => i >= 0),
          number: a?.n ?? null,
          marked: a?.m === true,
        },
      },
    ];
  });
}

/** Start an attempt, or return the one already running. */
export async function startQuizAttempt(student: Student, quizId: string, code: string | null, now: Date): Promise<{ attemptId: string }> {
  if (student.role !== "STUDENT") throw new ForbiddenError("Quizzes are taken by students. Staff can read the questions on the quiz's own page.");
  const quiz = await db.aptitudeQuiz.findFirst({
    where: { id: quizId, status: { not: "DRAFT" }, ...quizzesForStudentWhere(student) },
    select: { ...QUIZ_SELECT, accessCode: true },
  });
  if (!quiz) throw new NotFoundError(QUIZ_NOT_FOUND);

  const running = await db.aptitudeQuizAttempt.findFirst({
    where: { quizId: quiz.id, userId: student.id, submittedAt: null },
    select: { id: true, deadlineAt: true },
  });
  if (running) {
    const over = attemptOver(running, quiz, now, 0);
    if (!over) return { attemptId: running.id };
    await closeAptitudeQuizAttempt(db, { attemptId: running.id, ...over });
  }

  const phase = quizPhase(quiz, now);
  if (phase === "upcoming") throw new ConflictError("This quiz has not opened yet.");
  if (phase !== "open") throw new ConflictError("This quiz is closed.");

  if (quiz.accessCode !== null && code?.trim().toUpperCase() !== quiz.accessCode) {
    // Counted only when wrong, so a class typing the right code is never slowed.
    const hit = await hitRateLimit(`aptitude-quiz-code:${quiz.id}:${student.id}`, { limit: 10, windowMs: 5 * 60_000 });
    if (!hit.allowed) throw new ConflictError("Too many wrong codes. Wait a few minutes, and ask for the code.");
    throw new ValidationError(code?.trim() ? "That code is not right. Ask the staff member running the quiz." : "Type the code for this quiz.");
  }

  const extra = await extraTimeFor(student.id, now);
  return db.$transaction(async (tx) => {
    // One student, one quiz, one at a time: a double click cannot start two
    // attempts or slip past the limit.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`aptitude-quiz:${quiz.id}:${student.id}`}))`;
    const mine = await tx.aptitudeQuizAttempt.findMany({
      where: { quizId: quiz.id, userId: student.id },
      select: { id: true, attemptNumber: true, submittedAt: true },
    });
    const again = mine.find((a) => a.submittedAt === null);
    if (again) return { attemptId: again.id };
    if (quiz.maxAttempts !== null && mine.length >= quiz.maxAttempts) throw new ConflictError("You have used every attempt for this quiz.");

    const questions = chooseQuestions(await quizSources(tx, quiz.id), random);
    if (!questions || questions.length === 0) {
      throw new ConflictError("This quiz cannot be prepared: some of its questions have been withdrawn. Tell the staff member running it.");
    }
    const created = await tx.aptitudeQuizAttempt.create({
      data: {
        quizId: quiz.id,
        userId: student.id,
        attemptNumber: Math.max(0, ...mine.map((a) => a.attemptNumber)) + 1,
        startedAt: now,
        deadlineAt:
          quiz.timeLimitMinutes === null ? null : new Date(now.getTime() + accommodatedDurationSec(quiz.timeLimitMinutes * 60, extra.extra) * 1_000),
        layout: layoutPaper(questions, quiz, random) as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });
    return { attemptId: created.id };
  });
}

async function ownAttempt(student: Student, attemptId: string) {
  const attempt = await db.aptitudeQuizAttempt.findFirst({
    where: { id: attemptId, userId: student.id },
    select: { id: true, quizId: true, deadlineAt: true, submittedAt: true, layout: true, quiz: { select: QUIZ_SELECT } },
  });
  if (!attempt) throw new NotFoundError("That attempt was not found.");
  return attempt;
}

export type SaveOutcome = { readonly state: "saved"; readonly endsAt: string | null } | { readonly state: "finished" };

/**
 * Save the answers so far; with none, only ask where the attempt stands. The
 * reply carries the end time, so staff moving the closing time reaches a
 * page that is already open. An attempt that is over is closed with what it had.
 */
export async function saveQuizResponses(
  student: Student,
  attemptId: string,
  responses: Readonly<Record<string, QuizResponse>> | null,
  now: Date,
): Promise<SaveOutcome> {
  const attempt = await ownAttempt(student, attemptId);
  if (attempt.submittedAt) return { state: "finished" };
  const over = attemptOver(attempt, attempt.quiz, now);
  if (over) {
    await closeAptitudeQuizAttempt(db, { attemptId: attempt.id, ...over });
    return { state: "finished" };
  }
  const still: SaveOutcome = { state: "saved", endsAt: attemptEndsAt(attempt, attempt.quiz)?.toISOString() ?? null };
  if (responses === null) return still;
  const saved = await db.aptitudeQuizAttempt.updateMany({
    where: { id: attempt.id, submittedAt: null },
    data: { answers: storeResponses(parsePaper(attempt.layout), responses) as unknown as Prisma.InputJsonValue },
  });
  return saved.count === 1 ? still : { state: "finished" };
}

/** Hand in. After the time is up (and its grace), what was saved is marked instead. */
export async function submitQuizAttempt(
  student: Student,
  attemptId: string,
  responses: Readonly<Record<string, QuizResponse>> | null,
  now: Date,
): Promise<{ quizId: string }> {
  const attempt = await ownAttempt(student, attemptId);
  if (attempt.submittedAt) throw new ConflictError(FINISHED);
  const over = attemptOver(attempt, attempt.quiz, now);
  // At zero the page hands in by itself: that is the clock's doing, not the student's.
  const atZero = attemptOver(attempt, attempt.quiz, now, 0);
  await closeAptitudeQuizAttempt(db, {
    attemptId: attempt.id,
    ending: atZero?.ending ?? "STUDENT",
    at: atZero?.at ?? now,
    ...(over || responses === null ? {} : { answers: storeResponses(parsePaper(attempt.layout), responses) }),
  });
  return { quizId: attempt.quizId };
}

/** The student left full screen or the window while in restricted mode. */
export async function recordQuizLeave(student: Student, attemptId: string, now: Date): Promise<{ leaves: number; finished: boolean }> {
  const attempt = await ownAttempt(student, attemptId);
  if (attempt.submittedAt) return { leaves: 0, finished: true };
  if (!attempt.quiz.restricted || (await leavingIsExcused(student.id, now))) return { leaves: 0, finished: false };
  const rows = await db.aptitudeQuizAttempt.updateManyAndReturn({
    where: { id: attempt.id, submittedAt: null },
    data: { leaves: { increment: 1 } },
    select: { leaves: true },
  });
  const leaves = rows[0]?.leaves;
  if (leaves === undefined) return { leaves: 0, finished: true };
  if (!leftTooOften(attempt.quiz, leaves)) return { leaves, finished: false };
  await closeAptitudeQuizAttempt(db, { attemptId: attempt.id, ending: "LEFT_WINDOW", at: now });
  return { leaves, finished: true };
}

import "server-only";
import type { AnswerKey } from "@recx/shared";
import {
  attemptEndsAt,
  attemptOver,
  markPaper,
  parsePaper,
  parseStoredAnswers,
  quizPhase,
  type AptitudeQuizEnding,
} from "@recx/shared/aptitude-quiz";
import { db } from "@/lib/db";
import { ACTIVE_STUDENT_STATUSES, scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { invitedStudentsWhere } from "@/lib/exam/audience";
import { APTITUDE_ANSWER_SELECT, APTITUDE_PASSAGE_SELECT } from "@/server/queries/aptitude-select";

/**
 * Who took an aptitude quiz and how they did (December 2026). Scoped like
 * every staff read of students: an ADMIN sees their own departments and
 * batches, and the averages are of those students only.
 */

/** Attempts one read takes at most; both the page and the CSV say so when it bites. */
const ATTEMPTS_MAX = 10_000;
export const NOT_STARTED_SHOWN = 500;

const STUDENT = { id: true, collegeId: true, firstName: true, lastName: true, departmentCode: true, batchYear: true, section: true } as const;

export interface QuizStudent {
  readonly userId: string;
  readonly collegeId: string;
  readonly name: string;
  readonly departmentCode: string | null;
  readonly batchYear: number | null;
  readonly section: string | null;
}

export interface QuizStudentResult extends QuizStudent {
  readonly attempts: number;
  readonly leaves: number;
  /** Null while the only attempt is still running. */
  readonly best: {
    readonly attemptId: string;
    readonly percent: number;
    readonly score: number;
    readonly maxScore: number;
    readonly correct: number;
    readonly wrong: number;
    readonly blank: number;
    readonly ending: AptitudeQuizEnding;
    readonly startedAt: Date;
    readonly submittedAt: Date;
  } | null;
  readonly running: { readonly attemptId: string; readonly endsAt: Date | null; readonly timeUp: boolean } | null;
}

const toStudent = (u: { id: string; collegeId: string; firstName: string; lastName: string; departmentCode: string | null; batchYear: number | null; section: string | null }): QuizStudent => ({
  userId: u.id,
  collegeId: u.collegeId,
  name: `${u.firstName} ${u.lastName}`.trim(),
  departmentCode: u.departmentCode,
  batchYear: u.batchYear,
  section: u.section,
});

const toKey = (q: {
  kind: AnswerKey["kind"];
  correctOptionIndexes: number[];
  numericAnswer: { toString(): string } | null;
  numericTolerance: { toString(): string } | null;
}): AnswerKey => ({
  kind: q.kind,
  correctOptionIndexes: q.correctOptionIndexes,
  numericAnswer: q.numericAnswer?.toString() ?? null,
  numericTolerance: q.numericTolerance?.toString() ?? null,
});

export async function aptitudeQuizResults(scope: StudentScope, quizId: string, now: Date, notStartedMax = NOT_STARTED_SHOWN) {
  const quiz = await db.aptitudeQuiz.findUnique({ where: { id: quizId }, include: { audience: true } });
  if (!quiz) return null;

  const absent = {
    AND: [
      { status: { in: [...ACTIVE_STUDENT_STATUSES] } },
      invitedStudentsWhere({ legacy: { batchYear: null, departmentCode: null, section: null }, rows: quiz.audience }),
      { aptitudeQuizAttempts: { none: { quizId } } },
    ],
  };
  const [attempts, missingCount, missing] = await Promise.all([
    db.aptitudeQuizAttempt.findMany({
      where: { quizId, user: scopedStudentWhere(scope) },
      orderBy: [{ user: { collegeId: "asc" } }, { attemptNumber: "asc" }],
      take: ATTEMPTS_MAX,
      include: { user: { select: STUDENT } },
    }),
    db.user.count({ where: scopedStudentWhere(scope, absent) }),
    db.user.findMany({ where: scopedStudentWhere(scope, absent), orderBy: { collegeId: "asc" }, take: notStartedMax, select: STUDENT }),
  ]);

  const byStudent = new Map<string, typeof attempts>();
  for (const a of attempts) byStudent.set(a.userId, [...(byStudent.get(a.userId) ?? []), a]);
  const students = [...byStudent.values()].map((mine): QuizStudentResult => {
    const done = mine.filter((a) => a.submittedAt !== null);
    const top = done.reduce<(typeof done)[number] | null>((best, a) => (best === null || (a.percent ?? 0) > (best.percent ?? 0) ? a : best), null);
    const open = mine.find((a) => a.submittedAt === null);
    return {
      ...toStudent(mine[0]!.user),
      attempts: mine.length,
      leaves: mine.reduce((sum, a) => sum + a.leaves, 0),
      best: top
        ? {
            attemptId: top.id,
            percent: top.percent ?? 0,
            score: top.score ?? 0,
            maxScore: top.maxScore ?? 0,
            correct: top.correctCount,
            wrong: top.wrongCount,
            blank: top.unansweredCount,
            ending: top.ending ?? "STUDENT",
            startedAt: top.startedAt,
            submittedAt: top.submittedAt as Date,
          }
        : null,
      running: open ? { attemptId: open.id, endsAt: attemptEndsAt(open, quiz), timeUp: attemptOver(open, quiz, now, 0) !== null } : null,
    };
  });

  // How each question went, over every finished attempt in scope.
  const finished = attempts.filter((a) => a.submittedAt !== null);
  const tally = new Map<string, { shown: number; correct: number; wrong: number }>();
  const papers = finished.map((a) => ({ paper: parsePaper(a.layout), answers: parseStoredAnswers(a.answers) }));
  const ids = [...new Set(papers.flatMap((p) => p.paper.map((e) => e.q)))];
  const questions = ids.length === 0 ? [] : await db.aptitudeQuestion.findMany({ where: { id: { in: ids } }, select: APTITUDE_ANSWER_SELECT });
  const keys = new Map(questions.map((q) => [q.id, toKey(q)]));
  for (const { paper, answers } of papers) {
    const { states } = markPaper(paper, keys, answers, quiz);
    for (const [id, state] of Object.entries(states)) {
      const t = tally.get(id) ?? { shown: 0, correct: 0, wrong: 0 };
      t.shown += 1;
      if (state === "CORRECT") t.correct += 1;
      if (state === "WRONG") t.wrong += 1;
      tally.set(id, t);
    }
  }

  const scored = students.flatMap((s) => (s.best ? [s.best.percent] : []));
  return {
    quiz: { ...quiz, phase: quizPhase(quiz, now) },
    students,
    truncated: attempts.length === ATTEMPTS_MAX,
    notStarted: { total: missingCount, shown: missing.map(toStudent) },
    summary: {
      finished: scored.length,
      running: students.filter((s) => s.running !== null).length,
      average: scored.length === 0 ? null : Math.round((scored.reduce((a, b) => a + b, 0) / scored.length) * 10) / 10,
      passed: scored.filter((p) => p >= quiz.passPercent).length,
    },
    questions: questions
      .map((q) => {
        const t = tally.get(q.id) ?? { shown: 0, correct: 0, wrong: 0 };
        return {
          id: q.id,
          code: q.displayCode,
          topic: q.topic,
          difficulty: q.difficulty,
          stem: q.stem.length > 140 ? `${q.stem.slice(0, 137)}...` : q.stem,
          ...t,
          blank: t.shown - t.correct - t.wrong,
          rightPercent: t.shown === 0 ? 0 : Math.round((t.correct / t.shown) * 1000) / 10,
        };
      })
      .sort((a, b) => a.rightPercent - b.rightPercent || a.code.localeCompare(b.code)),
  };
}

export type AptitudeQuizResults = NonNullable<Awaited<ReturnType<typeof aptitudeQuizResults>>>;

/** One finished attempt as the student sat it, with the key: for staff who can see that student. */
export async function aptitudeQuizAttemptForStaff(scope: StudentScope, quizId: string, attemptId: string) {
  const attempt = await db.aptitudeQuizAttempt.findFirst({
    where: { id: attemptId, quizId, submittedAt: { not: null }, user: scopedStudentWhere(scope) },
    include: { quiz: true, user: { select: STUDENT } },
  });
  if (!attempt) return null;
  const paper = parsePaper(attempt.layout);
  const answers = parseStoredAnswers(attempt.answers);
  const rows = await db.aptitudeQuestion.findMany({
    where: { id: { in: paper.map((e) => e.q) } },
    select: { ...APTITUDE_ANSWER_SELECT, passage: { select: APTITUDE_PASSAGE_SELECT } },
  });
  const byId = new Map(rows.map((q) => [q.id, q]));
  const { states } = markPaper(paper, new Map(rows.map((q) => [q.id, toKey(q)])), answers, attempt.quiz);
  return {
    quizTitle: attempt.quiz.title,
    student: toStudent(attempt.user),
    number: attempt.attemptNumber,
    ending: (attempt.ending ?? "STUDENT") as AptitudeQuizEnding,
    leaves: attempt.leaves,
    startedAt: attempt.startedAt,
    submittedAt: attempt.submittedAt as Date,
    score: attempt.score ?? 0,
    maxScore: attempt.maxScore ?? 0,
    percent: attempt.percent ?? 0,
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
          options: entry.o.map((i) => ({ text: q.options[i] ?? "", correct: q.correctOptionIndexes.includes(i), chosen: a?.s.includes(i) ?? false })),
          state: states[q.id] ?? ("UNANSWERED" as const),
          explanation: q.explanation,
        },
      ];
    }),
  };
}

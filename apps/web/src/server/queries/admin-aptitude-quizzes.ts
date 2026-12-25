import "server-only";
import { APTITUDE_TOPIC_LABEL } from "@recx/shared";
import { quizPhase } from "@recx/shared/aptitude-quiz";
import { db } from "@/lib/db";
import { describeDraw, quizProblems, quizSize, quizSources } from "@/lib/aptitude/quiz-paper";
import { describeAudience, resolveAudience } from "@/lib/exam/audience";

/** Staff reads of the quizzes themselves (December 2026); who took them is admin-aptitude-quiz-results.ts. */

const NO_LEGACY = { batchYear: null, departmentCode: null, section: null } as const;

export async function listAptitudeQuizzes(now = new Date()) {
  const quizzes = await db.aptitudeQuiz.findMany({
    orderBy: [{ createdAt: "desc" }],
    take: 200,
    select: {
      id: true,
      title: true,
      status: true,
      opensAt: true,
      closesAt: true,
      closedAt: true,
      timeLimitMinutes: true,
      restricted: true,
      accessCode: true,
      draws: { select: { count: true } },
      audience: { select: { cohortId: true, batchYear: true, departmentCode: true, section: true, cohort: { select: { name: true } } } },
      _count: { select: { questions: true, attempts: true } },
    },
  });
  return quizzes.map(({ draws, audience, accessCode, ...quiz }) => ({
    ...quiz,
    phase: quizPhase(quiz, now),
    hasCode: accessCode !== null,
    questions: quiz._count.questions + draws.reduce((sum, d) => sum + d.count, 0),
    attempts: quiz._count.attempts,
    audience: audienceLines(audience),
  }));
}

type AudienceRows = ReadonlyArray<{
  cohortId: string | null;
  batchYear: number | null;
  departmentCode: string | null;
  section: string | null;
  cohort: { name: string } | null;
}>;

function audienceLines(rows: AudienceRows): string[] {
  const names = new Map(rows.flatMap((r) => (r.cohortId && r.cohort ? [[r.cohortId, r.cohort.name] as const] : [])));
  return describeAudience(resolveAudience({ legacy: NO_LEGACY, rows }), names);
}

/** One quiz with everything its own page edits, and why it could not be published today. */
export async function getAptitudeQuiz(id: string, now = new Date()) {
  const quiz = await db.aptitudeQuiz.findUnique({
    where: { id },
    include: {
      questions: {
        orderBy: [{ position: "asc" }, { id: "asc" }],
        select: {
          questionId: true,
          question: { select: { displayCode: true, topic: true, difficulty: true, status: true, stem: true, quizOnly: true } },
        },
      },
      draws: { orderBy: [{ position: "asc" }, { id: "asc" }] },
      audience: { include: { cohort: { select: { name: true } } } },
      _count: { select: { attempts: true } },
    },
  });
  if (!quiz) return null;
  const sources = await quizSources(db, quiz.id);
  const pools = new Map(sources.draws.map((d) => [d.key, d.pool.length]));
  const audience = resolveAudience({ legacy: NO_LEGACY, rows: quiz.audience });
  return {
    ...quiz,
    phase: quizPhase(quiz, now),
    attempts: quiz._count.attempts,
    size: quizSize(sources),
    problems: quizProblems(sources, quiz._count.attempts > 0),
    questions: quiz.questions.map(({ questionId, question }) => ({
      id: questionId,
      code: question.displayCode,
      topic: APTITUDE_TOPIC_LABEL[question.topic],
      difficulty: question.difficulty,
      status: question.status,
      quizOnly: question.quizOnly,
      stem: question.stem.length > 160 ? `${question.stem.slice(0, 157)}...` : question.stem,
    })),
    draws: quiz.draws.map((d) => ({ id: d.id, label: describeDraw(d), pool: pools.get(d.id) ?? 0 })),
    audience,
    audienceLines: audienceLines(quiz.audience),
  };
}

/** Quizzes whose questions can still change, for "Add to a quiz" on the bank. */
export async function editableAptitudeQuizOptions(): Promise<Array<{ value: string; label: string }>> {
  const quizzes = await db.aptitudeQuiz.findMany({
    where: { attempts: { none: {} }, status: { not: "CLOSED" } },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, title: true, status: true },
  });
  return quizzes.map((q) => ({ value: q.id, label: q.status === "DRAFT" ? q.title : `${q.title} (published)` }));
}

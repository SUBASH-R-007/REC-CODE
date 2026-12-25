import "server-only";
import type { Db, DbTx } from "@recx/db";
import { APTITUDE_AREA_LABEL, APTITUDE_TOPIC_LABEL, type AptitudeArea, type AptitudeTopic } from "@recx/shared";
import type { DrawPool, PaperQuestion } from "@recx/shared/aptitude-quiz";
import { APTITUDE_QUIZ_LIMITS, drawShortfalls, pickDraws } from "@recx/shared/aptitude-quiz";
import { APTITUDE_POOL_SELECT } from "@/server/queries/aptitude-select";

/**
 * What a quiz asks (December 2026): its named questions, in order, and the
 * pools its random draws choose from. Read by a student starting an attempt
 * and by staff before they publish, so "the bank cannot fill this" is the
 * same sentence in both places. Carries no stem and no key.
 */

type Client = Db | DbTx;

export interface QuizSources {
  /** Named questions still published, in the quiz's order. */
  readonly named: readonly PaperQuestion[];
  /** Named questions that are not published (a draft, or since retired): never shown to a student. */
  readonly unavailable: number;
  readonly draws: readonly DrawPool[];
  /** Each draw in words, by its key. */
  readonly labels: ReadonlyMap<string, string>;
  readonly byId: ReadonlyMap<string, PaperQuestion>;
}

export async function quizSources(client: Client, quizId: string): Promise<QuizSources> {
  const [rows, draws] = await Promise.all([
    client.aptitudeQuizQuestion.findMany({
      where: { quizId },
      orderBy: [{ position: "asc" }, { id: "asc" }],
      select: { questionId: true, question: { select: { ...APTITUDE_POOL_SELECT, status: true } } },
    }),
    client.aptitudeQuizDraw.findMany({ where: { quizId }, orderBy: [{ position: "asc" }, { id: "asc" }] }),
  ]);
  const paperQuestion = (q: { id: string; options: string[]; passageId: string | null }): PaperQuestion => ({
    id: q.id,
    optionCount: q.options.length,
    passageId: q.passageId,
  });
  const byId = new Map<string, PaperQuestion>();
  const named = rows.filter((r) => r.question.status === "PUBLISHED").map((r) => paperQuestion(r.question));
  for (const q of named) byId.set(q.id, q);

  const pools: DrawPool[] = [];
  for (const draw of draws) {
    const pool = await client.aptitudeQuestion.findMany({
      where: {
        status: "PUBLISHED",
        ...(draw.area ? { area: draw.area } : {}),
        ...(draw.topic ? { topic: draw.topic } : {}),
        ...(draw.difficulty ? { difficulty: draw.difficulty } : {}),
        ...(draw.quizOnlyPool ? { quizOnly: true } : {}),
      },
      select: APTITUDE_POOL_SELECT,
    });
    for (const q of pool) byId.set(q.id, paperQuestion(q));
    pools.push({ key: draw.id, count: draw.count, pool: pool.map((q) => q.id) });
  }
  return {
    named,
    unavailable: rows.length - named.length,
    draws: pools,
    labels: new Map(draws.map((d) => [d.id, describeDraw(d)])),
    byId,
  };
}

export const quizSize = (s: QuizSources): number => s.named.length + s.draws.reduce((sum, d) => sum + d.count, 0);

export const quizShortfalls = (s: QuizSources) => drawShortfalls(s.draws, new Set(s.named.map((q) => q.id)));

/** "5 hard Percentages questions". */
export function describeDraw(d: {
  readonly area: AptitudeArea | null;
  readonly topic: AptitudeTopic | null;
  readonly difficulty: string | null;
  readonly quizOnlyPool: boolean;
  readonly count: number;
}): string {
  const what = d.topic ? APTITUDE_TOPIC_LABEL[d.topic] : d.area ? APTITUDE_AREA_LABEL[d.area] : "any topic";
  const level = d.difficulty ? `${d.difficulty.toLowerCase()} ` : "";
  return `${d.count} ${level}question${d.count === 1 ? "" : "s"} from ${what}${d.quizOnlyPool ? ", kept for quizzes" : ""}`;
}

/**
 * Why this quiz cannot be given to students as it stands; empty when it can.
 * Once `taken`, a question retired since then is simply left out of new
 * attempts: its list can no longer change, so it must not block reopening.
 */
export function quizProblems(s: QuizSources, taken = false): string[] {
  const size = quizSize(s) + (taken ? 0 : s.unavailable);
  return [
    ...(size === 0 ? ["It has no questions yet."] : []),
    ...(size > APTITUDE_QUIZ_LIMITS.questionsMax ? [`It has ${size} questions; the most is ${APTITUDE_QUIZ_LIMITS.questionsMax}.`] : []),
    ...(s.unavailable > 0 && !taken
      ? [`${s.unavailable} of its chosen questions ${s.unavailable === 1 ? "is" : "are"} not published. Publish or remove ${s.unavailable === 1 ? "it" : "them"}.`]
      : []),
    ...quizShortfalls(s).map(
      (d) => `The bank can only be sure of ${d.sure} for "${s.labels.get(d.key) ?? "a random draw"}". Publish more, or draw fewer.`,
    ),
  ];
}

/** The questions of one attempt, before they are laid out; null when the bank cannot fill it. */
export function chooseQuestions(s: QuizSources, random: () => number): PaperQuestion[] | null {
  const drawn = pickDraws(s.draws, new Set(s.named.map((q) => q.id)), random);
  if (!drawn) return null;
  return [...s.named, ...drawn.map((id) => s.byId.get(id)).filter((q): q is PaperQuestion => q !== undefined)];
}

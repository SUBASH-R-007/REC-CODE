import "server-only";
import { cache } from "react";
import type { Prisma } from "@recx/db";
import type { AptitudeArea, AptitudeTopic } from "@recx/shared";
import { parsePaper } from "@recx/shared/aptitude-quiz";
import { db } from "@/lib/db";

/**
 * Which bank questions a student may practise (December 2026), in one place:
 * the hub's counts, the next question and the answer all ask here.
 *
 *   - published, and not kept for quizzes;
 *   - in a topic staff have not hidden from practice;
 *   - not on a quiz this student is taking right now, because practice shows
 *     the answer and the working.
 */

export interface TopicRules {
  readonly hidden: ReadonlySet<AptitudeTopic>;
  readonly restricted: ReadonlySet<AptitudeTopic>;
}

export const topicRules = cache(async (): Promise<TopicRules> => {
  const rows = await db.aptitudeTopicSetting.findMany({ select: { topic: true, hidden: true, restricted: true } });
  return {
    hidden: new Set(rows.filter((r) => r.hidden).map((r) => r.topic)),
    restricted: new Set(rows.filter((r) => r.restricted).map((r) => r.topic)),
  };
});

/** The questions on this student's running quiz attempts. */
export async function liveQuizQuestionIds(userId: string): Promise<string[]> {
  const running = await db.aptitudeQuizAttempt.findMany({ where: { userId, submittedAt: null }, select: { layout: true } });
  return running.flatMap((a) => parsePaper(a.layout).map((e) => e.q));
}

export async function practisableWhere(
  userId: string,
  only: { readonly topic?: AptitudeTopic; readonly area?: AptitudeArea; readonly difficulty?: "EASY" | "MEDIUM" | "HARD" } = {},
): Promise<Prisma.AptitudeQuestionWhereInput> {
  const [rules, live] = await Promise.all([topicRules(), liveQuizQuestionIds(userId)]);
  return {
    status: "PUBLISHED",
    quizOnly: false,
    AND: [
      { topic: { notIn: [...rules.hidden] } },
      ...(only.topic ? [{ topic: only.topic }] : []),
      ...(only.area ? [{ area: only.area }] : []),
      ...(only.difficulty ? [{ difficulty: only.difficulty }] : []),
    ],
    ...(live.length > 0 ? { id: { notIn: live } } : {}),
  };
}

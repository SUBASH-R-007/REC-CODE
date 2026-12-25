"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { quizResponsesSchema } from "@recx/shared/aptitude-quiz";
import { requireActionUser } from "@/lib/auth/guards";
import { runAction, type ActionResult } from "@/lib/errors";
import { assertStudentSection } from "@/lib/student-tabs";
import { recordQuizLeave, saveQuizResponses, startQuizAttempt, submitQuizAttempt, type SaveOutcome } from "@/lib/aptitude/quiz";

/**
 * A student taking an aptitude quiz (December 2026). Each action guards
 * again and works on the caller's own attempt only; lib/aptitude/quiz.ts has
 * the rules. No score comes back from a hand-in: the page reads it, when the
 * quiz shows it.
 */

const id = z.string().min(1).max(64);

const startSchema = z.object({ quizId: id, code: z.string().max(40).nullable() }).strict();

export async function startAptitudeQuiz(input: z.input<typeof startSchema>): Promise<ActionResult<{ attemptId: string }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "aptitude");
    const data = startSchema.parse(input);
    const started = await startQuizAttempt(user, data.quizId, data.code, new Date());
    revalidatePath(`/aptitude/quiz/${data.quizId}`);
    return started;
  }, "startAptitudeQuiz");
}

/** `responses: null` only asks whether the attempt is still running, and until when. */
const saveSchema = z.object({ attemptId: id, responses: quizResponsesSchema.nullable() }).strict();

export async function saveAptitudeQuizAnswers(input: z.input<typeof saveSchema>): Promise<ActionResult<SaveOutcome>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "aptitude");
    const data = saveSchema.parse(input);
    return saveQuizResponses(user, data.attemptId, data.responses, new Date());
  }, "saveAptitudeQuizAnswers");
}

export async function submitAptitudeQuiz(input: z.input<typeof saveSchema>): Promise<ActionResult<{ quizId: string }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "aptitude");
    const data = saveSchema.parse(input);
    const done = await submitQuizAttempt(user, data.attemptId, data.responses, new Date());
    revalidatePath(`/aptitude/quiz/${done.quizId}`);
    revalidatePath("/aptitude");
    return done;
  }, "submitAptitudeQuiz");
}

const leaveSchema = z.object({ attemptId: id }).strict();

export async function reportAptitudeQuizLeave(
  input: z.input<typeof leaveSchema>,
): Promise<ActionResult<{ leaves: number; finished: boolean }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "aptitude");
    return recordQuizLeave(user, leaveSchema.parse(input).attemptId, new Date());
  }, "reportAptitudeQuizLeave");
}

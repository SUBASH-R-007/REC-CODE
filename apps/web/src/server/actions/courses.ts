"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireActionUser } from "@/lib/auth/guards";
import { quizChoicesSchema, saveAnswers, startAttempt, submitAttempt } from "@/lib/courses/quiz";
import { runAction, type ActionResult } from "@/lib/errors";
import { assertStudentSection } from "@/lib/student-tabs";

/**
 * Course quizzes, the student's actions (December 2026). Each checks the
 * session and the Courses tab, then hands to lib/courses/quiz.ts, which
 * checks the rest: the student's own enrolment in a published course, a
 * released and unlocked topic, the attempt limit and the clock.
 */

const idSchema = z.string().trim().min(1).max(64);

const startSchema = z.object({ itemId: idSchema }).strict();

export async function startCourseQuiz(input: z.input<typeof startSchema>): Promise<ActionResult<{ attemptId: string }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    const data = startSchema.parse(input);
    const out = await startAttempt(user, data.itemId);
    revalidatePath("/courses", "layout");
    return out;
  }, "startCourseQuiz");
}

const answersSchema = z.object({ attemptId: idSchema, choices: quizChoicesSchema }).strict();

export async function saveCourseQuizAnswers(input: z.input<typeof answersSchema>): Promise<ActionResult<{ saved: boolean }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    const data = answersSchema.parse(input);
    return saveAnswers(user, data.attemptId, data.choices);
  }, "saveCourseQuizAnswers");
}

export async function submitCourseQuiz(input: z.input<typeof answersSchema>): Promise<ActionResult<{ score: number; maxScore: number }>> {
  return runAction(async () => {
    const user = await requireActionUser();
    await assertStudentSection(user, "courses");
    const data = answersSchema.parse(input);
    const out = await submitAttempt(user, data.attemptId, data.choices);
    revalidatePath("/courses", "layout");
    return out;
  }, "submitCourseQuiz");
}

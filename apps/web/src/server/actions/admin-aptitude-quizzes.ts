"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { APTITUDE_TOPICS } from "@recx/shared";
import { APTITUDE_QUIZ_LIMITS, aptitudeQuizDrawSchema, aptitudeQuizSettingsSchema } from "@recx/shared/aptitude-quiz";
import { Prisma, type DbTx } from "@recx/db";
import { quizProblems, quizSources, describeDraw } from "@/lib/aptitude/quiz-paper";
import type { BulkFailure, BulkOutcome } from "@/lib/admin/bulk";
import { bulkIdsSchema } from "@/lib/admin/bulk-rows";
import { audit } from "@/lib/audit";
import { requireActionRole } from "@/lib/auth/guards";
import { requireAdminScopeAction, requireScopedStudent, scopedStudentWhere } from "@/lib/auth/scope";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { classTargetSchema } from "@/lib/exam/audience-input";

/**
 * Conducting aptitude quizzes, and what practice offers (December 2026).
 *
 * A quiz can be changed freely until a student starts it. From then on its
 * questions and its marking are fixed, because everybody's marks must mean
 * the same thing; its times, audience, code, restricted mode and what it
 * shows afterwards stay open to change. A published quiz always has a paper
 * the bank can fill: a change that would break that is refused.
 *
 * Every write is audited.
 */

const STAFF = ["ADMIN", "SUPER_ADMIN"] as const;
const idSchema = z.string().trim().min(1).max(64);
const quizIdSchema = z.object({ quizId: idSchema }).strict();

async function record(actorId: string, action: string, quizId: string, metadata: Record<string, string | number | boolean | string[]>) {
  await audit({ actorId, action, entityType: "AptitudeQuiz", entityId: quizId, metadata });
}

function revalidateQuiz(quizId: string) {
  revalidatePath("/admin/aptitude/quizzes");
  revalidatePath(`/admin/aptitude/quizzes/${quizId}`);
  revalidatePath("/aptitude");
  revalidatePath(`/aptitude/quiz/${quizId}`);
}

/** The quiz, locked for the rest of the transaction. */
async function lockQuiz(tx: DbTx, quizId: string) {
  await tx.$queryRaw`SELECT "id" FROM "AptitudeQuiz" WHERE "id" = ${quizId} FOR UPDATE`;
  const quiz = await tx.aptitudeQuiz.findUnique({ where: { id: quizId }, include: { _count: { select: { attempts: true } } } });
  if (!quiz) throw new NotFoundError("That quiz was not found.");
  return quiz;
}

type LockedQuiz = Awaited<ReturnType<typeof lockQuiz>>;

function assertQuestionsOpen(quiz: LockedQuiz) {
  if (quiz._count.attempts > 0) {
    throw new ConflictError("Students have already started this quiz, so its questions cannot change. Duplicate it to make a new version.");
  }
}

/** A quiz students can see must be one they can start. */
async function assertStillReady(tx: DbTx, quiz: LockedQuiz) {
  if (quiz.status !== "PUBLISHED") return;
  const problems = quizProblems(await quizSources(tx, quiz.id));
  if (problems.length > 0) throw new ConflictError(`This quiz is published, so it has to stay ready. ${problems[0]} Or take it back to draft first.`);
}

// ── The quiz itself ─────────────────────────────────────────────────────

const createSchema = z.object({ title: z.string().trim().min(3, "Give the quiz a title of at least 3 characters.").max(APTITUDE_QUIZ_LIMITS.titleMax) }).strict();

export async function createAptitudeQuiz(input: z.input<typeof createSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = createSchema.parse(input);
    const quiz = await db.aptitudeQuiz.create({ data: { title: data.title, createdById: actor.id }, select: { id: true } });
    await record(actor.id, "aptitude.quiz.created", quiz.id, { title: data.title });
    revalidateQuiz(quiz.id);
    return quiz;
  }, "createAptitudeQuiz");
}

const settingsSchema = z.object({ quizId: idSchema, settings: aptitudeQuizSettingsSchema }).strict();

export async function updateAptitudeQuiz(input: z.input<typeof settingsSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const { quizId, settings } = settingsSchema.parse(input);
    const { negativePercent, ...rest } = settings;
    const next = { ...rest, negativeMarkFraction: negativePercent / 100 };
    const changed = await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, quizId);
      const marking = next.marksPerCorrect !== quiz.marksPerCorrect || Math.abs(next.negativeMarkFraction - quiz.negativeMarkFraction) > 1e-9;
      if (marking && quiz._count.attempts > 0) {
        throw new ConflictError("Students have already started this quiz, so its marks cannot change. Everything else can.");
      }
      const keys = Object.keys(next) as Array<keyof typeof next>;
      const different = keys.filter((k) => {
        const [a, b] = [quiz[k], next[k]];
        return a instanceof Date && b instanceof Date ? a.getTime() !== b.getTime() : a !== b;
      });
      if (different.length > 0) await tx.aptitudeQuiz.update({ where: { id: quizId }, data: next });
      return different;
    });
    // The code itself stays out of the log; that it changed does not.
    if (changed.length > 0) await record(actor.id, "aptitude.quiz.settings_changed", quizId, { title: next.title, changed });
    revalidateQuiz(quizId);
    return { id: quizId };
  }, "updateAptitudeQuiz");
}

const statusSchema = z.object({ quizId: idSchema, status: z.enum(["DRAFT", "PUBLISHED", "CLOSED"]) }).strict();

/** Publish, close (which ends every attempt still running), reopen, or take back to draft. */
export async function setAptitudeQuizStatus(input: z.input<typeof statusSchema>): Promise<ActionResult<{ status: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = statusSchema.parse(input);
    const now = new Date();
    const before = await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      if (quiz.status === data.status) return quiz;
      if (data.status === "PUBLISHED") {
        const problems = quizProblems(await quizSources(tx, quiz.id), quiz._count.attempts > 0);
        if (problems.length > 0) throw new ValidationError(`This quiz is not ready. ${problems.join(" ")}`);
        if (quiz.closesAt && quiz.closesAt <= now) throw new ValidationError("Its closing time has passed. Set a later one in the settings first.");
      }
      if (data.status === "DRAFT" && quiz._count.attempts > 0) {
        throw new ConflictError("Students have already started this quiz, so it cannot go back to draft. Close it instead.");
      }
      if (data.status === "CLOSED" && quiz.status === "DRAFT") throw new ConflictError("A draft is not open to anybody, so there is nothing to close.");
      await tx.aptitudeQuiz.update({ where: { id: quiz.id }, data: { status: data.status, closedAt: data.status === "CLOSED" ? now : null } });
      return quiz;
    });
    if (before.status !== data.status) {
      const verb = data.status === "CLOSED" ? "closed" : data.status === "DRAFT" ? "unpublished" : before.status === "CLOSED" ? "reopened" : "published";
      await record(actor.id, `aptitude.quiz.${verb}`, data.quizId, { title: before.title, attempts: before._count.attempts });
    }
    revalidateQuiz(data.quizId);
    return { status: data.status };
  }, "setAptitudeQuizStatus");
}

export async function deleteAptitudeQuiz(input: z.input<typeof quizIdSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const { quizId } = quizIdSchema.parse(input);
    const title = await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, quizId);
      if (quiz._count.attempts > 0) throw new ConflictError("Students have attempts at this quiz, so it is kept. Close it instead.");
      await tx.aptitudeQuiz.delete({ where: { id: quiz.id } });
      return quiz.title;
    });
    await record(actor.id, "aptitude.quiz.deleted", quizId, { title });
    revalidateQuiz(quizId);
    return { deleted: true as const };
  }, "deleteAptitudeQuiz");
}

/** A new draft with the same settings, questions, draws and audience; no times and no attempts. */
export async function duplicateAptitudeQuiz(input: z.input<typeof quizIdSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const { quizId } = quizIdSchema.parse(input);
    const source = await db.aptitudeQuiz.findUnique({
      where: { id: quizId },
      include: { questions: true, draws: true, audience: true },
    });
    if (!source) throw new NotFoundError("That quiz was not found.");
    const suffix = " (copy)";
    const copy = await db.aptitudeQuiz.create({
      data: {
        title: `${source.title.slice(0, APTITUDE_QUIZ_LIMITS.titleMax - suffix.length)}${suffix}`,
        instructions: source.instructions,
        timeLimitMinutes: source.timeLimitMinutes,
        maxAttempts: source.maxAttempts,
        passPercent: source.passPercent,
        marksPerCorrect: source.marksPerCorrect,
        negativeMarkFraction: source.negativeMarkFraction,
        shuffleQuestions: source.shuffleQuestions,
        shuffleOptions: source.shuffleOptions,
        showMarks: source.showMarks,
        showAnswers: source.showAnswers,
        restricted: source.restricted,
        maxLeaves: source.maxLeaves,
        createdById: actor.id,
        questions: { create: source.questions.map((q) => ({ questionId: q.questionId, position: q.position })) },
        draws: {
          create: source.draws.map((d) => ({
            area: d.area,
            topic: d.topic,
            difficulty: d.difficulty,
            quizOnlyPool: d.quizOnlyPool,
            count: d.count,
            position: d.position,
          })),
        },
        audience: {
          create: source.audience.map((a) => ({
            cohortId: a.cohortId,
            batchYear: a.batchYear,
            departmentCode: a.departmentCode,
            section: a.section,
          })),
        },
      },
      select: { id: true },
    });
    await record(actor.id, "aptitude.quiz.duplicated", copy.id, { from: quizId, title: source.title });
    revalidateQuiz(copy.id);
    return copy;
  }, "duplicateAptitudeQuiz");
}

const audienceSchema = z
  .object({
    quizId: idSchema,
    everyone: z.boolean(),
    cohortIds: z.array(idSchema).max(APTITUDE_QUIZ_LIMITS.audienceMax),
    classes: z.array(classTargetSchema).max(APTITUDE_QUIZ_LIMITS.audienceMax),
  })
  .strict()
  .refine((v) => v.everyone || v.cohortIds.length + v.classes.length > 0, "Choose at least one cohort or class, or set it for everyone.");

/** Who may take it: everybody, or any mix of cohorts and classes. Reaches students who start from now on. */
export async function setAptitudeQuizAudience(input: z.input<typeof audienceSchema>): Promise<ActionResult<{ targets: number }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = audienceSchema.parse(input);
    const cohortIds = data.everyone ? [] : [...new Set(data.cohortIds)];
    const key = (c: { batchYear: number | null; departmentCode: string | null; section: string | null }) =>
      `${c.batchYear ?? ""}|${c.departmentCode ?? ""}|${c.section ?? ""}`;
    const classes = data.everyone ? [] : [...new Map(data.classes.map((c) => [key(c), c] as const)).values()];
    await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      await tx.aptitudeQuizAudience.deleteMany({ where: { quizId: quiz.id } });
      try {
        await tx.aptitudeQuizAudience.createMany({
          data: [...cohortIds.map((cohortId) => ({ quizId: quiz.id, cohortId })), ...classes.map((c) => ({ quizId: quiz.id, ...c }))],
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") {
          throw new NotFoundError("One of those cohorts no longer exists. Reload the page.");
        }
        throw error;
      }
    });
    const targets = cohortIds.length + classes.length;
    await record(actor.id, "aptitude.quiz.audience_changed", data.quizId, {
      everyone: data.everyone,
      cohorts: cohortIds.length,
      classes: classes.map(key),
    });
    revalidateQuiz(data.quizId);
    return { targets };
  }, "setAptitudeQuizAudience");
}

// ── What it asks ────────────────────────────────────────────────────────

const addSchema = z.object({ quizId: idSchema, questionIds: bulkIdsSchema }).strict();

/** Add ticked bank questions, after the ones already there. */
export async function addQuestionsToAptitudeQuiz(input: z.input<typeof addSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = addSchema.parse(input);
    const outcome = await addQuestions(data.quizId, { id: { in: data.questionIds } }, data.questionIds, (q) => q.id);
    if (outcome.done > 0) await record(actor.id, "aptitude.quiz.questions_added", data.quizId, { added: outcome.done });
    revalidateQuiz(data.quizId);
    return outcome;
  }, "addQuestionsToAptitudeQuiz");
}

const codesSchema = z.object({ quizId: idSchema, codes: z.string().trim().min(1, "Type at least one question code.").max(4_000) }).strict();

/** Add questions by their codes, separated by spaces, commas or new lines. */
export async function addQuestionCodesToAptitudeQuiz(input: z.input<typeof codesSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = codesSchema.parse(input);
    const codes = [...new Set(data.codes.toUpperCase().split(/[\s,;]+/).filter(Boolean))];
    if (codes.length > APTITUDE_QUIZ_LIMITS.questionsMax) throw new ValidationError(`At most ${APTITUDE_QUIZ_LIMITS.questionsMax} codes at a time.`);
    const outcome = await addQuestions(data.quizId, { displayCode: { in: codes } }, codes, (q) => q.displayCode);
    if (outcome.done > 0) await record(actor.id, "aptitude.quiz.questions_added", data.quizId, { added: outcome.done });
    revalidateQuiz(data.quizId);
    return outcome;
  }, "addQuestionCodesToAptitudeQuiz");
}

async function addQuestions(
  quizId: string,
  where: Prisma.AptitudeQuestionWhereInput,
  asked: readonly string[],
  keyOf: (q: { id: string; displayCode: string }) => string,
): Promise<BulkOutcome> {
  return db.$transaction(async (tx) => {
    const quiz = await lockQuiz(tx, quizId);
    assertQuestionsOpen(quiz);
    const [found, present] = await Promise.all([
      tx.aptitudeQuestion.findMany({ where, select: { id: true, displayCode: true, status: true } }),
      tx.aptitudeQuizQuestion.findMany({ where: { quizId }, select: { questionId: true, position: true } }),
    ]);
    const byKey = new Map(found.map((q) => [keyOf(q), q]));
    const already = new Set(present.map((p) => p.questionId));
    let position = Math.max(-1, ...present.map((p) => p.position));
    const room = APTITUDE_QUIZ_LIMITS.questionsMax - present.length;
    const add: Array<{ quizId: string; questionId: string; position: number }> = [];
    const failed: BulkFailure[] = [];
    for (const key of asked) {
      const q = byKey.get(key);
      const refuse = !q
        ? "No question has that code."
        : already.has(q.id)
          ? "Already in this quiz."
          : q.status === "RETIRED"
            ? "Retired, so it is never shown again."
            : quiz.status === "PUBLISHED" && q.status !== "PUBLISHED"
              ? "Not published yet, and this quiz is."
              : add.length >= room
                ? `A quiz has at most ${APTITUDE_QUIZ_LIMITS.questionsMax} questions.`
                : null;
      if (!q || refuse) {
        failed.push({ id: key, message: refuse ?? "Not found." });
        continue;
      }
      position += 1;
      add.push({ quizId, questionId: q.id, position });
      already.add(q.id);
    }
    if (add.length > 0) {
      await tx.aptitudeQuizQuestion.createMany({ data: add });
      await assertStillReady(tx, quiz);
    }
    return { done: add.length, failed };
  });
}

const oneSchema = z.object({ quizId: idSchema, questionId: idSchema }).strict();

export async function removeQuestionFromAptitudeQuiz(input: z.input<typeof oneSchema>): Promise<ActionResult<{ removed: true }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = oneSchema.parse(input);
    await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      assertQuestionsOpen(quiz);
      await tx.aptitudeQuizQuestion.deleteMany({ where: { quizId: quiz.id, questionId: data.questionId } });
      await assertStillReady(tx, quiz);
    });
    await record(actor.id, "aptitude.quiz.question_removed", data.quizId, { questionId: data.questionId });
    revalidateQuiz(data.quizId);
    return { removed: true as const };
  }, "removeQuestionFromAptitudeQuiz");
}

const moveSchema = z.object({ quizId: idSchema, questionId: idSchema, by: z.union([z.literal(-1), z.literal(1)]) }).strict();

/** Move one question up or down; only matters when the quiz does not shuffle them. */
export async function moveAptitudeQuizQuestion(input: z.input<typeof moveSchema>): Promise<ActionResult<{ moved: boolean }>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = moveSchema.parse(input);
    const moved = await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      assertQuestionsOpen(quiz);
      const rows = await tx.aptitudeQuizQuestion.findMany({ where: { quizId: quiz.id }, orderBy: [{ position: "asc" }, { id: "asc" }], select: { id: true, questionId: true } });
      const from = rows.findIndex((r) => r.questionId === data.questionId);
      const to = from + data.by;
      if (from < 0 || to < 0 || to >= rows.length) return false;
      const order = [...rows];
      [order[from], order[to]] = [order[to]!, order[from]!];
      for (const [position, row] of order.entries()) await tx.aptitudeQuizQuestion.update({ where: { id: row.id }, data: { position } });
      return true;
    });
    revalidateQuiz(data.quizId);
    return { moved };
  }, "moveAptitudeQuizQuestion");
}

const drawSchema = z.object({ quizId: idSchema, draw: aptitudeQuizDrawSchema }).strict();

/** Add "five hard percentages questions", chosen afresh for each attempt. */
export async function addAptitudeQuizDraw(input: z.input<typeof drawSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = drawSchema.parse(input);
    const id = await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      assertQuestionsOpen(quiz);
      const draws = await tx.aptitudeQuizDraw.findMany({ where: { quizId: quiz.id }, select: { position: true } });
      if (draws.length >= APTITUDE_QUIZ_LIMITS.drawsMax) throw new ConflictError(`A quiz has at most ${APTITUDE_QUIZ_LIMITS.drawsMax} random draws.`);
      const created = await tx.aptitudeQuizDraw.create({
        data: { quizId: quiz.id, ...data.draw, position: Math.max(-1, ...draws.map((d) => d.position)) + 1 },
        select: { id: true },
      });
      await assertStillReady(tx, quiz);
      return created.id;
    });
    await record(actor.id, "aptitude.quiz.draw_added", data.quizId, { draw: describeDraw(data.draw) });
    revalidateQuiz(data.quizId);
    return { id };
  }, "addAptitudeQuizDraw");
}

const removeDrawSchema = z.object({ quizId: idSchema, drawId: idSchema }).strict();

export async function removeAptitudeQuizDraw(input: z.input<typeof removeDrawSchema>): Promise<ActionResult<{ removed: true }>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = removeDrawSchema.parse(input);
    await db.$transaction(async (tx) => {
      const quiz = await lockQuiz(tx, data.quizId);
      assertQuestionsOpen(quiz);
      await tx.aptitudeQuizDraw.deleteMany({ where: { id: data.drawId, quizId: quiz.id } });
      await assertStillReady(tx, quiz);
    });
    await record(actor.id, "aptitude.quiz.draw_removed", data.quizId, { drawId: data.drawId });
    revalidateQuiz(data.quizId);
    return { removed: true as const };
  }, "removeAptitudeQuizDraw");
}

// ── Students' attempts ──────────────────────────────────────────────────

const resetSchema = z.object({ quizId: idSchema, userId: idSchema, reason: z.string().trim().min(5, "Say why in a few words.").max(500) }).strict();

/** Remove one student's attempts so they can take the quiz again. Their marks go with them; the log keeps what they were. */
export async function resetAptitudeQuizAttempts(input: z.input<typeof resetSchema>): Promise<ActionResult<{ removed: number }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const data = resetSchema.parse(input);
    const student = await requireScopedStudent(scope, data.userId);
    const attempts = await db.$transaction(async (tx) => {
      await lockQuiz(tx, data.quizId);
      const rows = await tx.aptitudeQuizAttempt.findMany({
        where: { quizId: data.quizId, user: scopedStudentWhere(scope, { id: student.scopedId }) },
        select: { attemptNumber: true, percent: true, ending: true },
      });
      if (rows.length === 0) throw new ConflictError("This student has no attempts at that quiz.");
      await tx.aptitudeQuizAttempt.deleteMany({ where: { quizId: data.quizId, user: scopedStudentWhere(scope, { id: student.scopedId }) } });
      return rows;
    });
    await audit({
      actorId: user.id,
      action: "aptitude.quiz.attempts_reset",
      entityType: "AptitudeQuiz",
      entityId: data.quizId,
      targetUserId: student.scopedId,
      sensitivity: "SENSITIVE",
      metadata: {
        reason: data.reason,
        attempts: attempts.map((a) => `${a.attemptNumber}: ${a.percent === null ? "running" : `${a.percent}% (${a.ending})`}`),
      },
    });
    revalidatePath(`/admin/aptitude/quizzes/${data.quizId}/results`);
    revalidateQuiz(data.quizId);
    return { removed: attempts.length };
  }, "resetAptitudeQuizAttempts");
}

// ── What practice offers ────────────────────────────────────────────────

const quizOnlySchema = z.object({ questionIds: bulkIdsSchema, quizOnly: z.boolean() }).strict();

/** Keep questions for quizzes (out of practice and the full mocks), or put them back. */
export async function setAptitudeQuestionsQuizOnly(input: z.input<typeof quizOnlySchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = quizOnlySchema.parse(input);
    const found = await db.aptitudeQuestion.findMany({ where: { id: { in: data.questionIds } }, select: { id: true, displayCode: true, quizOnly: true } });
    const ids = new Set(found.map((q) => q.id));
    const change = found.filter((q) => q.quizOnly !== data.quizOnly);
    if (change.length > 0) {
      await db.aptitudeQuestion.updateMany({ where: { id: { in: change.map((q) => q.id) } }, data: { quizOnly: data.quizOnly } });
      await audit({
        actorId: actor.id,
        action: data.quizOnly ? "aptitude.question.kept_for_quizzes" : "aptitude.question.returned_to_practice",
        entityType: "AptitudeQuestion",
        entityId: change[0]!.id,
        metadata: { questions: change.map((q) => q.displayCode) },
      });
    }
    revalidatePath("/admin/aptitude");
    revalidatePath("/aptitude");
    return {
      done: found.length,
      failed: data.questionIds.filter((id) => !ids.has(id)).map((id) => ({ id, message: "That question was not found." })),
    };
  }, "setAptitudeQuestionsQuizOnly");
}

const topicSchema = z
  .object({
    topics: z.array(z.enum(APTITUDE_TOPICS)).min(1, "Tick at least one topic.").max(APTITUDE_TOPICS.length),
    hidden: z.boolean().optional(),
    restricted: z.boolean().optional(),
  })
  .strict()
  .refine((v) => v.hidden !== undefined || v.restricted !== undefined, "Nothing to change.");

/** Hide topics from practice, or ask for restricted mode while practising them. */
export async function setAptitudeTopicRules(input: z.input<typeof topicSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const actor = await requireActionRole(...STAFF);
    const data = topicSchema.parse(input);
    const topics = [...new Set(data.topics)];
    const set = {
      ...(data.hidden === undefined ? {} : { hidden: data.hidden }),
      ...(data.restricted === undefined ? {} : { restricted: data.restricted }),
    };
    await db.$transaction(
      topics.map((topic) =>
        db.aptitudeTopicSetting.upsert({
          where: { topic },
          create: { topic, ...set, updatedById: actor.id },
          update: { ...set, updatedById: actor.id },
        }),
      ),
    );
    await audit({
      actorId: actor.id,
      action: "aptitude.topic.rules_changed",
      entityType: "AptitudeTopicSetting",
      entityId: topics[0]!,
      metadata: { topics, ...set },
    });
    revalidatePath("/admin/aptitude/topics");
    revalidatePath("/aptitude");
    return { done: topics.length, failed: [] };
  }, "setAptitudeTopicRules");
}

"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma, type DbTx } from "@recx/db";
import { COURSE_LIMITS } from "@recx/shared/courses";
import type { BulkOutcome } from "@/lib/admin/bulk";
import { bulkIdsSchema, forEachRow } from "@/lib/admin/bulk-rows";
import {
  assertCourseNotEmpty,
  lockCourse,
  lockItem,
  nextItemPosition,
  record,
  renumberItems,
  revalidateCourse,
  slugFor,
  touch,
} from "@/lib/admin/course-edit";
import { audit } from "@/lib/audit";
import { requireActionRole } from "@/lib/auth/guards";
import { requireAdminScopeAction, requireScopedStudent, scopedStudentWhere } from "@/lib/auth/scope";
import { copyMaterialFiles, removeMaterialFiles } from "@/lib/courses/storage";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";
import { addCourseProblem, deleteCourseItem, setCourseStatus, unenrollStudentFromCourse } from "@/server/actions/admin-courses";

/**
 * More control over a course (December 2026). ADMIN or SUPER_ADMIN; every
 * action guards first, validates with zod and is audited (entityType
 * "Course"), like its siblings in admin-courses.ts:
 *
 *   setCourseItemHidden        course.item.hidden / course.item.shown
 *   setCourseItemRequired      course.item.updated
 *   moveCourseItemToTopic      course.item.moved
 *   bulkChangeCourseItems      the above, or deleteCourseItem, per ticked item
 *   addCourseProblems          addCourseProblem per code
 *   duplicateCourse            course.created            (a draft, nobody enrolled)
 *   copyCourseTopic            course.topic.added        (hidden, into any course)
 *   bulkSetCourseStatus        setCourseStatus per ticked course
 *   bulkUnenrollFromCourse     unenrollStudentFromCourse per ticked student
 *   setCourseItemDone          course.item.marked_done / course.item.mark_removed (scoped)
 *   bulkMarkCourseItemDone     the same, per ticked student
 *   resetCourseQuizAttempts    course.quiz.attempts_reset (scoped, SENSITIVE)
 */

const STAFF = ["ADMIN", "SUPER_ADMIN"] as const;
const idSchema = z.string().trim().min(1).max(64);

// ── Items ───────────────────────────────────────────────────────────────

const itemHiddenSchema = z.object({ itemId: idSchema, hidden: z.boolean() }).strict();

/** Hide one item from students, or show it again. Progress on it is kept. */
export async function setCourseItemHidden(input: z.input<typeof itemHiddenSchema>): Promise<ActionResult<{ hidden: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = itemHiddenSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      const changed = await tx.courseItem.updateMany({
        where: { id: item.id, hidden: !data.hidden },
        data: { hidden: data.hidden },
      });
      if (changed.count > 0) {
        if (data.hidden) await assertCourseNotEmpty(tx, course);
        await touch(tx, course.id, user.id);
      }
      return { course, item, changed: changed.count > 0 };
    });
    if (out.changed) {
      await record(user.id, data.hidden ? "course.item.hidden" : "course.item.shown", out.course.id, {
        slug: out.course.slug,
        itemId: out.item.id,
        title: out.item.title,
      });
    }
    revalidateCourse(out.course);
    return { hidden: data.hidden };
  }, "setCourseItemHidden");
}

const itemRequiredSchema = z.object({ itemId: idSchema, required: z.boolean() }).strict();

export async function setCourseItemRequired(input: z.input<typeof itemRequiredSchema>): Promise<ActionResult<{ required: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = itemRequiredSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      const changed = await tx.courseItem.updateMany({
        where: { id: item.id, required: !data.required },
        data: { required: data.required },
      });
      if (changed.count > 0) await touch(tx, course.id, user.id);
      return { course, item, changed: changed.count > 0 };
    });
    if (out.changed) {
      await record(user.id, "course.item.updated", out.course.id, {
        slug: out.course.slug,
        itemId: out.item.id,
        title: out.item.title,
        required: data.required,
      });
    }
    revalidateCourse(out.course);
    return { required: data.required };
  }, "setCourseItemRequired");
}

const moveToTopicSchema = z.object({ itemId: idSchema, topicId: idSchema }).strict();

/** Move an item to the end of another topic of the same course. Progress on it moves with it. */
export async function moveCourseItemToTopic(input: z.input<typeof moveToTopicSchema>): Promise<ActionResult<{ moved: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = moveToTopicSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      const topic = await tx.courseTopic.findFirst({ where: { id: data.topicId, courseId: course.id }, select: { id: true, title: true } });
      if (!topic) throw new NotFoundError("That topic is not in this course.");
      if (topic.id === item.topicId) return { course, item, topic, moved: false };
      await tx.courseItem.update({
        where: { id: item.id },
        data: { topicId: topic.id, position: await nextItemPosition(tx, topic.id) },
      });
      await renumberItems(tx, item.topicId);
      await assertCourseNotEmpty(tx, course);
      await touch(tx, course.id, user.id);
      return { course, item, topic, moved: true };
    });
    if (out.moved) {
      await record(user.id, "course.item.moved", out.course.id, {
        slug: out.course.slug,
        itemId: out.item.id,
        title: out.item.title,
        toTopic: out.topic.title,
      });
    }
    revalidateCourse(out.course);
    return { moved: out.moved };
  }, "moveCourseItemToTopic");
}

const bulkItemsSchema = z
  .object({
    itemIds: bulkIdsSchema,
    change: z.enum(["show", "hide", "required", "optional", "move", "delete"]),
    /** move only. */
    topicId: idSchema.optional(),
  })
  .strict();

export async function bulkChangeCourseItems(input: z.input<typeof bulkItemsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = bulkItemsSchema.parse(input);
    const { change, topicId } = data;
    if (change === "move" && !topicId) throw new ValidationError("Choose the topic to move them to.");
    return forEachRow(data.itemIds, (itemId): Promise<ActionResult<unknown>> => {
      switch (change) {
        case "show":
        case "hide":
          return setCourseItemHidden({ itemId, hidden: change === "hide" });
        case "required":
        case "optional":
          return setCourseItemRequired({ itemId, required: change === "required" });
        case "move":
          return moveCourseItemToTopic({ itemId, topicId: topicId ?? "" });
        case "delete":
          return deleteCourseItem({ itemId });
      }
    });
  }, "bulkChangeCourseItems");
}

/** Most problem codes one paste may name. */
const CODES_MAX = 50;
const addProblemsSchema = z.object({ topicId: idSchema, codes: z.string().max(4_000), required: z.boolean() }).strict();

/** Add several coding problems by code, in the order given. Each one that cannot be added says why; the rest go in. */
export async function addCourseProblems(
  input: z.input<typeof addProblemsSchema>,
): Promise<ActionResult<{ added: number; failed: ReadonlyArray<{ code: string; message: string }> }>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = addProblemsSchema.parse(input);
    const codes = [...new Set(data.codes.split(/[\s,;]+/).filter(Boolean).map((c) => c.toUpperCase()))];
    if (codes.length === 0) throw new ValidationError("Give at least one problem code, e.g. REC-0001.");
    if (codes.length > CODES_MAX) throw new ValidationError(`Add at most ${CODES_MAX} problems at a time.`);
    const out = await forEachRow(codes, (displayCode) =>
      addCourseProblem({ topicId: data.topicId, displayCode, required: data.required }),
    );
    return { added: out.done, failed: out.failed.map((f) => ({ code: f.id, message: f.message })) };
  }, "addCourseProblems");
}

// ── Copies ──────────────────────────────────────────────────────────────

const COPY_TOPIC_SELECT = {
  title: true,
  summary: true,
  hidden: true,
  releaseAt: true,
  items: {
    orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
    select: {
      kind: true,
      title: true,
      required: true,
      hidden: true,
      problemId: true,
      material: {
        select: {
          id: true,
          kind: true,
          fileName: true,
          mimeType: true,
          bytes: true,
          sha256: true,
          state: true,
          pageCount: true,
          durationSeconds: true,
          minSeconds: true,
          convertedAt: true,
        },
      },
      quiz: {
        select: {
          mode: true,
          maxAttempts: true,
          timeLimitMinutes: true,
          passPercent: true,
          revealAnswers: true,
          shuffle: true,
          questions: {
            orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
            select: { stem: true, options: true, correctIndexes: true, points: true, explanation: true },
          },
        },
      },
    },
  },
} satisfies Prisma.CourseTopicSelect;

type CopyTopic = Prisma.CourseTopicGetPayload<{ select: typeof COPY_TOPIC_SELECT }>;

/**
 * Copy every material's files first, then write the rows: a copy is never a
 * row without its file. If anything fails, the copied files are removed.
 */
async function withCopiedFiles<T>(topics: readonly CopyTopic[], write: (newIds: ReadonlyMap<string, string>) => Promise<T>): Promise<T> {
  const newIds = new Map<string, string>();
  try {
    for (const item of topics.flatMap((t) => t.items)) {
      if (!item.material) continue;
      const id = `c${randomBytes(12).toString("hex")}`;
      newIds.set(item.material.id, id);
      try {
        await copyMaterialFiles(item.material.id, id, item.material.state === "READY" ? "everything" : "source");
      } catch (error) {
        console.error("[courses] could not copy a material:", error instanceof Error ? error.message : error);
        throw new ValidationError(`The file of “${item.title}” could not be copied. Remove or upload that item again, then retry.`);
      }
    }
    return await write(newIds);
  } catch (error) {
    for (const id of newIds.values()) await removeMaterialFiles(id);
    throw error;
  }
}

/** Write one topic's copy at a position. Returns the codes of problems left out because the course has them already. */
async function writeTopicCopy(
  tx: DbTx,
  courseId: string,
  topic: CopyTopic,
  position: number,
  hidden: boolean,
  taken: ReadonlySet<string>,
  newIds: ReadonlyMap<string, string>,
): Promise<{ topicId: string; skipped: number }> {
  const created = await tx.courseTopic.create({
    data: { courseId, position, title: topic.title, summary: topic.summary, hidden, releaseAt: topic.releaseAt },
    select: { id: true },
  });
  const items = topic.items.filter((i) => i.problemId === null || !taken.has(i.problemId));
  for (const [at, item] of items.entries()) {
    const m = item.material;
    const ready = m?.state === "READY";
    await tx.courseItem.create({
      data: {
        courseId,
        topicId: created.id,
        position: at,
        kind: item.kind,
        title: item.title,
        required: item.required,
        hidden: item.hidden,
        problemId: item.problemId,
        ...(m
          ? {
              material: {
                create: {
                  id: newIds.get(m.id)!,
                  kind: m.kind,
                  fileName: m.fileName,
                  mimeType: m.mimeType,
                  bytes: m.bytes,
                  sha256: m.sha256,
                  // One not converted yet, or that failed, is converted afresh.
                  state: ready ? ("READY" as const) : ("PENDING" as const),
                  pageCount: ready ? m.pageCount : null,
                  convertedAt: ready ? m.convertedAt : null,
                  durationSeconds: m.durationSeconds,
                  minSeconds: m.minSeconds,
                },
              },
            }
          : {}),
        ...(item.quiz
          ? {
              quiz: {
                create: {
                  mode: item.quiz.mode,
                  maxAttempts: item.quiz.maxAttempts,
                  timeLimitMinutes: item.quiz.timeLimitMinutes,
                  passPercent: item.quiz.passPercent,
                  revealAnswers: item.quiz.revealAnswers,
                  shuffle: item.quiz.shuffle,
                  questions: { create: item.quiz.questions.map((q, i) => ({ ...q, position: i })) },
                },
              },
            }
          : {}),
      },
    });
  }
  return { topicId: created.id, skipped: topic.items.length - items.length };
}

const COPY_TX = { timeout: 60_000, maxWait: 10_000 } as const;

const duplicateSchema = z
  .object({
    courseId: idSchema,
    title: z
      .string()
      .trim()
      .min(3, "The title needs at least 3 characters.")
      .max(COURSE_LIMITS.titleMax, `Keep the title under ${COURSE_LIMITS.titleMax} characters.`),
  })
  .strict();

/** Copy a whole course -- topics, files, quizzes and problems -- into a new draft with nobody enrolled. */
export async function duplicateCourse(input: z.input<typeof duplicateSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = duplicateSchema.parse(input);
    const source = await db.course.findUnique({
      where: { id: data.courseId },
      select: {
        slug: true,
        description: true,
        sequential: true,
        quizWeight: true,
        gradesEnabled: true,
        topics: { orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: COPY_TOPIC_SELECT },
      },
    });
    if (!source) throw new NotFoundError("That course was not found.");
    const created = await withCopiedFiles(source.topics, (newIds) =>
      db.$transaction(async (tx) => {
        const course = await tx.course.create({
          data: {
            title: data.title,
            description: source.description,
            sequential: source.sequential,
            quizWeight: source.quizWeight,
            // Not whether they are published: the copy's students are shown theirs separately.
            gradesEnabled: source.gradesEnabled,
            slug: slugFor(data.title),
            createdById: user.id,
            updatedById: user.id,
          },
          select: { id: true, slug: true },
        });
        for (const [i, topic] of source.topics.entries()) {
          await writeTopicCopy(tx, course.id, topic, i, topic.hidden, new Set(), newIds);
        }
        return course;
      }, COPY_TX),
    );
    await record(user.id, "course.created", created.id, { slug: created.slug, title: data.title, copiedFrom: source.slug });
    revalidateCourse(created);
    return { id: created.id };
  }, "duplicateCourse");
}

const copyTopicSchema = z.object({ topicId: idSchema, courseId: idSchema }).strict();

/**
 * Copy a topic to the end of a course (its own, or another). The copy starts
 * hidden, so students of a published course see it only once an admin shows
 * it. A problem the course already has is left out: a course holds each once.
 */
export async function copyCourseTopic(
  input: z.input<typeof copyTopicSchema>,
): Promise<ActionResult<{ courseId: string; topicId: string; skippedProblems: number }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = copyTopicSchema.parse(input);
    const topic = await db.courseTopic.findUnique({ where: { id: data.topicId }, select: COPY_TOPIC_SELECT });
    if (!topic) throw new NotFoundError("That topic was not found.");
    const out = await withCopiedFiles([topic], (newIds) =>
      db.$transaction(async (tx) => {
        const course = await lockCourse(tx, data.courseId);
        const count = await tx.courseTopic.count({ where: { courseId: course.id } });
        if (count >= COURSE_LIMITS.topicsPerCourse) {
          throw new ValidationError(`A course holds at most ${COURSE_LIMITS.topicsPerCourse} topics.`);
        }
        const has = await tx.courseItem.findMany({ where: { courseId: course.id, problemId: { not: null } }, select: { problemId: true } });
        const taken = new Set(has.flatMap((i) => (i.problemId ? [i.problemId] : [])));
        const copy = await writeTopicCopy(tx, course.id, topic, count, true, taken, newIds);
        await touch(tx, course.id, user.id);
        return { course, ...copy };
      }, COPY_TX),
    );
    await record(user.id, "course.topic.added", out.course.id, {
      slug: out.course.slug,
      topicId: out.topicId,
      title: topic.title,
      copiedFrom: data.topicId,
      skippedProblems: out.skipped,
    });
    revalidateCourse(out.course);
    return { courseId: out.course.id, topicId: out.topicId, skippedProblems: out.skipped };
  }, "copyCourseTopic");
}

// ── Courses ─────────────────────────────────────────────────────────────

const bulkStatusSchema = z.object({ courseIds: bulkIdsSchema, status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]) }).strict();

export async function bulkSetCourseStatus(input: z.input<typeof bulkStatusSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = bulkStatusSchema.parse(input);
    return forEachRow(data.courseIds, (courseId) => setCourseStatus({ courseId, status: data.status }));
  }, "bulkSetCourseStatus");
}

// ── Students ────────────────────────────────────────────────────────────

const bulkUnenrollSchema = z.object({ courseId: idSchema, userIds: bulkIdsSchema }).strict();

export async function bulkUnenrollFromCourse(input: z.input<typeof bulkUnenrollSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = bulkUnenrollSchema.parse(input);
    return forEachRow(data.userIds, (userId) => unenrollStudentFromCourse({ courseId: data.courseId, userId }));
  }, "bulkUnenrollFromCourse");
}

const itemDoneSchema = z.object({ itemId: idSchema, userId: idSchema, done: z.boolean() }).strict();

/**
 * Mark an item done for one in-scope enrolled student, or take that mark
 * back. It counts toward completion (and opening the next topic), never
 * toward the score. Only a staff mark can be taken back: what the student
 * finished themselves stays finished.
 */
export async function setCourseItemDone(input: z.input<typeof itemDoneSchema>): Promise<ActionResult<{ done: boolean }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const data = itemDoneSchema.parse(input);
    const student = await requireScopedStudent(scope, data.userId);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      const enrolled = await tx.courseEnrollment.findFirst({
        where: { courseId: course.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
        select: { courseId: true },
      });
      if (!enrolled) throw new NotFoundError("That student is not enrolled in this course.");
      const before = await tx.courseItemProgress.findFirst({
        where: { itemId: item.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
        select: { completedAt: true, markedById: true },
      });
      const isDone = before?.completedAt != null;
      if (data.done === isDone) return { course, item, changed: false };
      if (!data.done && before?.markedById === null) {
        throw new ConflictError("The student finished this themselves, so there is no staff mark to take back.");
      }
      const mark = data.done ? { completedAt: new Date(), markedById: user.id } : { completedAt: null, markedById: null };
      await tx.courseItemProgress.upsert({
        where: { userId_itemId: { userId: student.scopedId, itemId: item.id } },
        create: { userId: student.scopedId, itemId: item.id, courseId: course.id, ...mark },
        update: mark,
      });
      return { course, item, changed: true };
    });
    if (out.changed) {
      await audit({
        actorId: user.id,
        action: data.done ? "course.item.marked_done" : "course.item.mark_removed",
        entityType: "Course",
        entityId: out.course.id,
        targetUserId: student.scopedId,
        sensitivity: "SENSITIVE",
        metadata: { slug: out.course.slug, itemId: out.item.id, title: out.item.title },
        ipHash: await requestIpHash(),
      });
    }
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/students`);
    return { done: data.done };
  }, "setCourseItemDone");
}

const bulkDoneSchema = z.object({ itemId: idSchema, userIds: bulkIdsSchema, done: z.boolean() }).strict();

export async function bulkMarkCourseItemDone(input: z.input<typeof bulkDoneSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = bulkDoneSchema.parse(input);
    return forEachRow(data.userIds, (userId) => setCourseItemDone({ itemId: data.itemId, userId, done: data.done }));
  }, "bulkMarkCourseItemDone");
}

const resetSchema = z.object({ itemId: idSchema, userId: idSchema }).strict();

/** Delete one in-scope student's attempts at a quiz, so they can take it again from the start. The audit row keeps the marks. */
export async function resetCourseQuizAttempts(input: z.input<typeof resetSchema>): Promise<ActionResult<{ removed: number }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const data = resetSchema.parse(input);
    const student = await requireScopedStudent(scope, data.userId);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (!item.quiz) throw new ValidationError("That item is not a quiz.");
      const attempts = await tx.courseQuizAttempt.findMany({
        where: { quizId: item.quiz.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
        select: { score: true, maxScore: true, submittedAt: true },
      });
      if (attempts.length === 0) throw new ConflictError("This student has no attempts at that quiz.");
      await tx.courseQuizAttempt.deleteMany({
        where: { quizId: item.quiz.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
      });
      return { course, item, attempts };
    });
    await audit({
      actorId: user.id,
      action: "course.quiz.attempts_reset",
      entityType: "Course",
      entityId: out.course.id,
      targetUserId: student.scopedId,
      sensitivity: "SENSITIVE",
      metadata: {
        slug: out.course.slug,
        itemId: out.item.id,
        title: out.item.title,
        removed: out.attempts.length,
        marks: out.attempts.map((a) => (a.submittedAt ? `${a.score ?? 0}/${a.maxScore ?? 0}` : "not submitted")),
      },
      ipHash: await requestIpHash(),
    });
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/students`);
    return { removed: out.attempts.length };
  }, "resetCourseQuizAttempts");
}

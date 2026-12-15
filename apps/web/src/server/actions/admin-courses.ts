"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { Prisma, type DbTx } from "@recx/db";
import { COURSE_LIMITS, parseQuizLayout } from "@recx/shared/courses";
import { audit } from "@/lib/audit";
import { requireActionRole } from "@/lib/auth/guards";
import {
  listScopedStudents,
  requireAdminScopeAction,
  requireScopedStudent,
  scopedStudentSql,
  scopedStudentWhere,
} from "@/lib/auth/scope";
import { removeMaterialFiles } from "@/lib/courses/storage";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError, runAction, type ActionResult } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";
import { MAX_MEMBERS_PER_ADD, parseMemberIdentifiers } from "@/lib/admin/named-cohorts";

/**
 * Courses, the admin side (December 2026). ADMIN or SUPER_ADMIN; every
 * action guards first, validates with zod and is audited (entityType
 * "Course", NORMAL):
 *
 *   createCourse               course.created
 *   updateCourse               course.updated
 *   setCourseStatus            course.published / course.unpublished / course.archived
 *   deleteCourse               course.deleted            (a draft nobody is enrolled in)
 *   addCourseTopic             course.topic.added
 *   updateCourseTopic          course.topic.updated      (title, summary, release date)
 *   setCourseTopicHidden       course.topic.hidden / course.topic.shown
 *   moveCourseTopic            course.topic.moved
 *   deleteCourseTopic          course.topic.deleted      (its items and their progress go with it)
 *   addCourseProblem           course.item.added         (a published problem, public or course-only)
 *   addCourseQuiz              course.item.added
 *   updateCourseItem           course.item.updated       (title, required)
 *   updateCourseQuiz           course.quiz.updated
 *   updateCourseMaterial       course.material.updated   (minimum time)
 *   retryCourseMaterial        course.material.retried   (a document the converter could not read)
 *   moveCourseItem             course.item.moved
 *   deleteCourseItem           course.item.deleted
 *   addCourseQuizQuestion      course.quiz.question.added
 *   updateCourseQuizQuestion   course.quiz.question.updated
 *   deleteCourseQuizQuestion   course.quiz.question.deleted
 *   moveCourseQuizQuestion     course.quiz.question.moved
 *   enrollStudentsInCourse     course.students.enrolled  (scoped: list, class or cohort, added once)
 *   unenrollStudentFromCourse  course.student.unenrolled (scoped)
 *
 * A material is uploaded through its own route (app/api/admin/courses/
 * materials), because a server action's body is capped at 1 MB.
 *
 * Only an admin enrols a student; nothing on the student side can. A class or
 * a cohort is added once, as it is now: a student who joins it later is not
 * enrolled (the same snapshot a staff-enrolled sheet takes).
 */

const STAFF = ["ADMIN", "SUPER_ADMIN"] as const;

const idSchema = z.string().trim().min(1).max(64);
const titleSchema = z
  .string()
  .trim()
  .min(3, "The title needs at least 3 characters.")
  .max(COURSE_LIMITS.titleMax, `Keep the title under ${COURSE_LIMITS.titleMax} characters.`);
const descriptionSchema = z
  .string()
  .trim()
  .max(COURSE_LIMITS.descriptionMax, `Keep the description under ${COURSE_LIMITS.descriptionMax.toLocaleString("en-IN")} characters.`);
const topicTitleSchema = z
  .string()
  .trim()
  .min(1, "Give the topic a title.")
  .max(COURSE_LIMITS.titleMax, `Keep the topic title under ${COURSE_LIMITS.titleMax} characters.`);
const itemTitleSchema = z
  .string()
  .trim()
  .min(1, "Give the item a title.")
  .max(COURSE_LIMITS.itemTitleMax, `Keep the title under ${COURSE_LIMITS.itemTitleMax} characters.`);
const directionSchema = z.enum(["up", "down"]);

interface LockedCourse {
  id: string;
  slug: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
}

/** Lock the course row for this transaction. */
async function lockCourse(tx: DbTx, courseId: string): Promise<LockedCourse> {
  const rows = await tx.$queryRaw<LockedCourse[]>`
    SELECT id, slug, status::text AS status FROM "Course" WHERE id = ${courseId} FOR UPDATE`;
  const course = rows[0];
  if (!course) throw new NotFoundError("That course was not found.");
  return course;
}

async function lockTopic(tx: DbTx, topicId: string) {
  const topic = await tx.courseTopic.findUnique({ where: { id: topicId }, select: { courseId: true } });
  if (!topic) throw new NotFoundError("That topic was not found.");
  const course = await lockCourse(tx, topic.courseId);
  return { course, topicId };
}

async function lockItem(tx: DbTx, itemId: string) {
  const item = await tx.courseItem.findUnique({ where: { id: itemId }, select: { courseId: true } });
  if (!item) throw new NotFoundError("That item was not found.");
  const course = await lockCourse(tx, item.courseId);
  const fresh = await tx.courseItem.findUnique({
    where: { id: itemId },
    select: { id: true, topicId: true, kind: true, title: true, material: { select: { id: true, state: true } }, quiz: { select: { id: true } } },
  });
  if (!fresh) throw new NotFoundError("That item was not found.");
  return { course, item: fresh };
}

async function lockQuestion(tx: DbTx, questionId: string) {
  const q = await tx.courseQuizQuestion.findUnique({
    where: { id: questionId },
    select: { quiz: { select: { item: { select: { id: true } } } } },
  });
  if (!q) throw new NotFoundError("That question was not found.");
  const { course, item } = await lockItem(tx, q.quiz.item.id);
  return { course, item, questionId };
}

function revalidateCourse(course: Pick<LockedCourse, "id" | "slug">) {
  revalidatePath("/admin/courses");
  revalidatePath(`/admin/courses/${course.id}`);
  revalidatePath("/courses");
  revalidatePath(`/courses/${course.slug}`);
}

async function touch(tx: DbTx, courseId: string, actorId: string) {
  await tx.course.update({ where: { id: courseId }, data: { updatedById: actorId } });
}

async function record(actorId: string, action: string, courseId: string, metadata: Prisma.InputJsonObject) {
  await audit({
    actorId,
    action,
    entityType: "Course",
    entityId: courseId,
    sensitivity: "NORMAL",
    metadata,
    ipHash: await requestIpHash(),
  });
}

/** A URL-safe slug from a title, with a short random tail so two courses never collide. */
function slugFor(title: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  const tail = randomBytes(3).toString("hex");
  return `${base || "course"}-${tail}`;
}

/** Renumber a course's topics 0..n-1 in their current order. */
async function renumberTopics(tx: DbTx, courseId: string) {
  const topics = await tx.courseTopic.findMany({
    where: { courseId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, position: true },
  });
  for (const [i, t] of topics.entries()) {
    if (t.position !== i) await tx.courseTopic.update({ where: { id: t.id }, data: { position: i } });
  }
  return topics.map((t) => t.id);
}

async function renumberItems(tx: DbTx, topicId: string) {
  const items = await tx.courseItem.findMany({
    where: { topicId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, position: true },
  });
  for (const [i, t] of items.entries()) {
    if (t.position !== i) await tx.courseItem.update({ where: { id: t.id }, data: { position: i } });
  }
  return items.map((t) => t.id);
}

async function renumberQuestions(tx: DbTx, quizId: string) {
  const questions = await tx.courseQuizQuestion.findMany({
    where: { quizId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: { id: true, position: true },
  });
  for (const [i, q] of questions.entries()) {
    if (q.position !== i) await tx.courseQuizQuestion.update({ where: { id: q.id }, data: { position: i } });
  }
  return questions.map((q) => q.id);
}

/** Swap one row with its neighbour in an ordered list of ids. Returns the new order, or null at an end. */
function swapped(ids: readonly string[], id: string, direction: "up" | "down"): string[] | null {
  const at = ids.indexOf(id);
  const to = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  const out = [...ids];
  [out[at], out[to]] = [out[to] as string, out[at] as string];
  return out;
}

// ── Course ──────────────────────────────────────────────────────────────

const createSchema = z.object({ title: titleSchema, description: descriptionSchema.default("") }).strict();

export async function createCourse(input: z.input<typeof createSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = createSchema.parse(input);
    let created: { id: string; slug: string } | null = null;
    for (let tries = 0; tries < 3 && !created; tries += 1) {
      try {
        created = await db.course.create({
          data: { title: data.title, description: data.description, slug: slugFor(data.title), createdById: user.id, updatedById: user.id },
          select: { id: true, slug: true },
        });
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
      }
    }
    if (!created) throw new ConflictError("Could not make a unique address for the course. Try again.");
    await record(user.id, "course.created", created.id, { slug: created.slug, title: data.title });
    revalidateCourse(created);
    return { id: created.id };
  }, "createCourse");
}

const updateSchema = z
  .object({
    courseId: idSchema,
    title: titleSchema,
    description: descriptionSchema,
    sequential: z.boolean(),
    quizWeight: z.coerce.number().int("Give the quiz weight as a whole number.").min(0, "0 to 100.").max(100, "0 to 100."),
  })
  .strict();

export async function updateCourse(input: z.input<typeof updateSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateSchema.parse(input);
    const course = await db.$transaction(async (tx) => {
      const c = await lockCourse(tx, data.courseId);
      await tx.course.update({
        where: { id: c.id },
        data: { title: data.title, description: data.description, sequential: data.sequential, quizWeight: data.quizWeight, updatedById: user.id },
      });
      return c;
    });
    await record(user.id, "course.updated", course.id, {
      slug: course.slug,
      title: data.title,
      sequential: data.sequential,
      quizWeight: data.quizWeight,
    });
    revalidateCourse(course);
    return { id: course.id };
  }, "updateCourse");
}

const statusSchema = z.object({ courseId: idSchema, status: z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]) }).strict();

/**
 * Publish, take back to draft, or archive. Publishing needs at least one
 * shown topic with an item in it, so an enrolled student never opens an
 * empty course. Draft and archived courses are invisible to students; their
 * enrolments and progress are kept.
 */
export async function setCourseStatus(input: z.input<typeof statusSchema>): Promise<ActionResult<{ status: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = statusSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const c = await lockCourse(tx, data.courseId);
      if (c.status === data.status) return { course: c, changed: false };
      if (data.status === "PUBLISHED") {
        const ready = await tx.courseItem.count({ where: { courseId: c.id, topic: { hidden: false } } });
        if (ready === 0) throw new ValidationError("Add an item to a shown topic before publishing.");
      }
      await tx.course.update({
        where: { id: c.id },
        data: {
          status: data.status,
          updatedById: user.id,
          ...(data.status === "PUBLISHED" ? { publishedAt: new Date() } : {}),
        },
      });
      return { course: c, changed: true };
    });
    if (out.changed) {
      const action =
        data.status === "PUBLISHED" ? "course.published" : data.status === "ARCHIVED" ? "course.archived" : "course.unpublished";
      await record(user.id, action, out.course.id, { slug: out.course.slug, from: out.course.status, to: data.status });
    }
    revalidateCourse(out.course);
    return { status: data.status };
  }, "setCourseStatus");
}

const deleteCourseSchema = z.object({ courseId: idSchema, confirm: z.string() }).strict();

/** Delete a DRAFT course nobody is enrolled in (type its title to confirm). Anything else is archived instead. */
export async function deleteCourse(input: z.input<typeof deleteCourseSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = deleteCourseSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const c = await lockCourse(tx, data.courseId);
      const row = await tx.course.findUniqueOrThrow({ where: { id: c.id }, select: { title: true } });
      if (data.confirm.trim() !== row.title) throw new ValidationError("Type the course title exactly to delete it.");
      if (c.status !== "DRAFT") throw new ConflictError("Only a draft course can be deleted. Archive this one instead.");
      const enrolled = await tx.courseEnrollment.count({ where: { courseId: c.id } });
      if (enrolled > 0) throw new ConflictError("Students are enrolled in this course. Archive it instead.");
      const materials = await tx.courseMaterial.findMany({ where: { item: { courseId: c.id } }, select: { id: true } });
      await tx.course.delete({ where: { id: c.id } });
      return { course: c, title: row.title, materials: materials.map((m) => m.id) };
    });
    for (const id of out.materials) await removeMaterialFiles(id);
    await record(user.id, "course.deleted", out.course.id, { slug: out.course.slug, title: out.title });
    revalidateCourse(out.course);
    return { deleted: true as const };
  }, "deleteCourse");
}

// ── Topics ──────────────────────────────────────────────────────────────

const addTopicSchema = z.object({ courseId: idSchema, title: topicTitleSchema, summary: z.string().trim().max(COURSE_LIMITS.topicSummaryMax).default("") }).strict();

export async function addCourseTopic(input: z.input<typeof addTopicSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = addTopicSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const c = await lockCourse(tx, data.courseId);
      const count = await tx.courseTopic.count({ where: { courseId: c.id } });
      if (count >= COURSE_LIMITS.topicsPerCourse) throw new ValidationError(`A course holds at most ${COURSE_LIMITS.topicsPerCourse} topics.`);
      const topic = await tx.courseTopic.create({
        data: { courseId: c.id, title: data.title, summary: data.summary, position: count },
        select: { id: true },
      });
      await touch(tx, c.id, user.id);
      return { course: c, id: topic.id };
    });
    await record(user.id, "course.topic.added", out.course.id, { slug: out.course.slug, topicId: out.id, title: data.title });
    revalidateCourse(out.course);
    return { id: out.id };
  }, "addCourseTopic");
}

const updateTopicSchema = z
  .object({
    topicId: idSchema,
    title: topicTitleSchema,
    summary: z.string().trim().max(COURSE_LIMITS.topicSummaryMax),
    /** ISO date-time, or "" for no date. */
    releaseAt: z.string().trim().max(40),
  })
  .strict();

export async function updateCourseTopic(input: z.input<typeof updateTopicSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateTopicSchema.parse(input);
    let releaseAt: Date | null = null;
    if (data.releaseAt !== "") {
      releaseAt = new Date(data.releaseAt);
      if (Number.isNaN(releaseAt.getTime())) throw new ValidationError("That release date is not a date.");
    }
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      await tx.courseTopic.update({ where: { id: data.topicId }, data: { title: data.title, summary: data.summary, releaseAt } });
      await touch(tx, course.id, user.id);
      return course;
    });
    await record(user.id, "course.topic.updated", out.id, {
      slug: out.slug,
      topicId: data.topicId,
      title: data.title,
      releaseAt: releaseAt ? releaseAt.toISOString() : null,
    });
    revalidateCourse(out);
    return { id: data.topicId };
  }, "updateCourseTopic");
}

const topicHiddenSchema = z.object({ topicId: idSchema, hidden: z.boolean() }).strict();

/** Hide a topic from students, or show it again. Its items, and the students' progress on them, are kept. */
export async function setCourseTopicHidden(input: z.input<typeof topicHiddenSchema>): Promise<ActionResult<{ hidden: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = topicHiddenSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      const before = await tx.courseTopic.findUniqueOrThrow({ where: { id: data.topicId }, select: { hidden: true, title: true } });
      if (before.hidden === data.hidden) return { course, title: before.title, changed: false };
      if (data.hidden && course.status === "PUBLISHED") {
        const othersReady = await tx.courseItem.count({
          where: { courseId: course.id, topic: { hidden: false, id: { not: data.topicId } } },
        });
        if (othersReady === 0) {
          throw new ConflictError("This is the only shown topic with items in a published course. Show another first, or take the course back to draft.");
        }
      }
      await tx.courseTopic.update({ where: { id: data.topicId }, data: { hidden: data.hidden } });
      await touch(tx, course.id, user.id);
      return { course, title: before.title, changed: true };
    });
    if (out.changed) {
      await record(user.id, data.hidden ? "course.topic.hidden" : "course.topic.shown", out.course.id, {
        slug: out.course.slug,
        topicId: data.topicId,
        title: out.title,
      });
    }
    revalidateCourse(out.course);
    return { hidden: data.hidden };
  }, "setCourseTopicHidden");
}

const moveTopicSchema = z.object({ topicId: idSchema, direction: directionSchema }).strict();

export async function moveCourseTopic(input: z.input<typeof moveTopicSchema>): Promise<ActionResult<{ moved: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = moveTopicSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      const order = swapped(await renumberTopics(tx, course.id), data.topicId, data.direction);
      if (!order) return { course, moved: false };
      for (const [i, id] of order.entries()) await tx.courseTopic.update({ where: { id }, data: { position: i } });
      await touch(tx, course.id, user.id);
      return { course, moved: true };
    });
    if (out.moved) await record(user.id, "course.topic.moved", out.course.id, { slug: out.course.slug, topicId: data.topicId, direction: data.direction });
    revalidateCourse(out.course);
    return { moved: out.moved };
  }, "moveCourseTopic");
}

const deleteTopicSchema = z.object({ topicId: idSchema }).strict();

/** Delete a topic with its items. Students' progress and quiz attempts on those items go with them. */
export async function deleteCourseTopic(input: z.input<typeof deleteTopicSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = deleteTopicSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      const topic = await tx.courseTopic.findUniqueOrThrow({
        where: { id: data.topicId },
        select: { title: true, items: { select: { id: true, material: { select: { id: true } } } } },
      });
      if (course.status === "PUBLISHED" && topic.items.length > 0) {
        const othersReady = await tx.courseItem.count({ where: { courseId: course.id, topic: { hidden: false, id: { not: data.topicId } } } });
        if (othersReady === 0) throw new ConflictError("A published course needs a shown topic with items. Add another first, or take the course back to draft.");
      }
      await tx.courseTopic.delete({ where: { id: data.topicId } });
      await renumberTopics(tx, course.id);
      await touch(tx, course.id, user.id);
      return { course, title: topic.title, items: topic.items.length, materials: topic.items.flatMap((i) => (i.material ? [i.material.id] : [])) };
    });
    for (const id of out.materials) await removeMaterialFiles(id);
    await record(user.id, "course.topic.deleted", out.course.id, { slug: out.course.slug, topicId: data.topicId, title: out.title, items: out.items });
    revalidateCourse(out.course);
    return { deleted: true as const };
  }, "deleteCourseTopic");
}

// ── Items ───────────────────────────────────────────────────────────────

async function nextItemPosition(tx: DbTx, topicId: string): Promise<number> {
  const count = await tx.courseItem.count({ where: { topicId } });
  if (count >= COURSE_LIMITS.itemsPerTopic) throw new ValidationError(`A topic holds at most ${COURSE_LIMITS.itemsPerTopic} items.`);
  return count;
}

const addProblemSchema = z
  .object({
    topicId: idSchema,
    displayCode: z.string().trim().min(1, "Give the problem's code, e.g. REC-0001.").max(32),
    required: z.boolean().default(true),
  })
  .strict();

/**
 * Add a coding problem by its code. It must be published, and public or
 * course-only (a hidden problem cannot be opened by anyone it would be
 * given to). Once per course.
 */
export async function addCourseProblem(input: z.input<typeof addProblemSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = addProblemSchema.parse(input);
    const problem = await db.problem.findFirst({
      where: { displayCode: { equals: data.displayCode, mode: "insensitive" } },
      select: { id: true, title: true, displayCode: true, status: true, liveVersionId: true, visibility: true },
    });
    if (!problem || problem.status !== "PUBLISHED" || !problem.liveVersionId) {
      throw new ValidationError(`${data.displayCode} is not a published problem.`);
    }
    if (problem.visibility === "HIDDEN") {
      throw new ValidationError(`${problem.displayCode} is hidden from students. Make it visible or course-only first.`);
    }
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      const taken = await tx.courseItem.findFirst({ where: { courseId: course.id, problemId: problem.id }, select: { id: true } });
      if (taken) throw new ConflictError(`${problem.displayCode} is already in this course.`);
      const item = await tx.courseItem.create({
        data: {
          courseId: course.id,
          topicId: data.topicId,
          position: await nextItemPosition(tx, data.topicId),
          kind: "PROBLEM",
          title: problem.title,
          required: data.required,
          problemId: problem.id,
        },
        select: { id: true },
      });
      await touch(tx, course.id, user.id);
      return { course, id: item.id };
    });
    await record(user.id, "course.item.added", out.course.id, {
      slug: out.course.slug,
      itemId: out.id,
      kind: "PROBLEM",
      problem: problem.displayCode,
    });
    revalidateCourse(out.course);
    return { id: out.id };
  }, "addCourseProblem");
}

const quizSettingsShape = {
  mode: z.enum(["GRADED", "PRACTICE"]),
  /** "" = unlimited. Graded quizzes only. */
  maxAttempts: z.union([z.literal(""), z.coerce.number().int().min(1, "At least 1 attempt.").max(100, "At most 100 attempts.")]),
  /** "" = untimed. */
  timeLimitMinutes: z.union([z.literal(""), z.coerce.number().int().min(1, "At least 1 minute.").max(600, "At most 600 minutes.")]),
  passPercent: z.coerce.number().int().min(0, "0 to 100.").max(100, "0 to 100."),
  revealAnswers: z.boolean(),
  shuffle: z.boolean(),
};

function quizData(data: {
  mode: "GRADED" | "PRACTICE";
  maxAttempts: "" | number;
  timeLimitMinutes: "" | number;
  passPercent: number;
  revealAnswers: boolean;
  shuffle: boolean;
}) {
  return {
    mode: data.mode,
    maxAttempts: data.mode === "GRADED" && data.maxAttempts !== "" ? data.maxAttempts : null,
    timeLimitMinutes: data.timeLimitMinutes === "" ? null : data.timeLimitMinutes,
    passPercent: data.passPercent,
    revealAnswers: data.revealAnswers,
    shuffle: data.shuffle,
  };
}

const addQuizSchema = z.object({ topicId: idSchema, title: itemTitleSchema, required: z.boolean().default(true), ...quizSettingsShape }).strict();

export async function addCourseQuiz(input: z.input<typeof addQuizSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = addQuizSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course } = await lockTopic(tx, data.topicId);
      const item = await tx.courseItem.create({
        data: {
          courseId: course.id,
          topicId: data.topicId,
          position: await nextItemPosition(tx, data.topicId),
          kind: "QUIZ",
          title: data.title,
          required: data.required,
          quiz: { create: quizData(data) },
        },
        select: { id: true },
      });
      await touch(tx, course.id, user.id);
      return { course, id: item.id };
    });
    await record(user.id, "course.item.added", out.course.id, { slug: out.course.slug, itemId: out.id, kind: "QUIZ", mode: data.mode });
    revalidateCourse(out.course);
    return { id: out.id };
  }, "addCourseQuiz");
}

const updateItemSchema = z.object({ itemId: idSchema, title: itemTitleSchema, required: z.boolean() }).strict();

export async function updateCourseItem(input: z.input<typeof updateItemSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateItemSchema.parse(input);
    const course = await db.$transaction(async (tx) => {
      const { course } = await lockItem(tx, data.itemId);
      await tx.courseItem.update({ where: { id: data.itemId }, data: { title: data.title, required: data.required } });
      await touch(tx, course.id, user.id);
      return course;
    });
    await record(user.id, "course.item.updated", course.id, { slug: course.slug, itemId: data.itemId, title: data.title, required: data.required });
    revalidateCourse(course);
    return { id: data.itemId };
  }, "updateCourseItem");
}

const updateQuizSchema = z.object({ itemId: idSchema, ...quizSettingsShape }).strict();

/**
 * Change a quiz's settings. Attempts already submitted keep their marks; a
 * smaller attempt limit only stops new attempts.
 */
export async function updateCourseQuiz(input: z.input<typeof updateQuizSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateQuizSchema.parse(input);
    const course = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (!item.quiz) throw new ValidationError("That item is not a quiz.");
      await tx.courseQuiz.update({ where: { id: item.quiz.id }, data: quizData(data) });
      await touch(tx, course.id, user.id);
      return course;
    });
    await record(user.id, "course.quiz.updated", course.id, { slug: course.slug, itemId: data.itemId, ...quizData(data) });
    revalidateCourse(course);
    return { id: data.itemId };
  }, "updateCourseQuiz");
}

const updateMaterialSchema = z
  .object({ itemId: idSchema, minSeconds: z.coerce.number().int().min(0, "0 to 3600 seconds.").max(3_600, "0 to 3600 seconds.") })
  .strict();

/** The time a student must spend in a document's viewer. Progress already done stays done. */
export async function updateCourseMaterial(input: z.input<typeof updateMaterialSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateMaterialSchema.parse(input);
    const course = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (!item.material) throw new ValidationError("That item is not a learning material.");
      await tx.courseMaterial.update({ where: { id: item.material.id }, data: { minSeconds: data.minSeconds } });
      await touch(tx, course.id, user.id);
      return course;
    });
    await record(user.id, "course.material.updated", course.id, { slug: course.slug, itemId: data.itemId, minSeconds: data.minSeconds });
    revalidateCourse(course);
    return { id: data.itemId };
  }, "updateCourseMaterial");
}

const retrySchema = z.object({ itemId: idSchema }).strict();

/** Send a document the converter could not read back to it. */
export async function retryCourseMaterial(input: z.input<typeof retrySchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = retrySchema.parse(input);
    const course = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (!item.material) throw new ValidationError("That item is not a learning material.");
      if (item.material.state !== "FAILED") throw new ConflictError("Only a document that failed to convert can be retried.");
      await tx.courseMaterial.update({
        where: { id: item.material.id },
        data: { state: "PENDING", attempts: 0, failure: null, claimedAt: null },
      });
      return course;
    });
    await record(user.id, "course.material.retried", course.id, { slug: course.slug, itemId: data.itemId });
    revalidateCourse(course);
    return { id: data.itemId };
  }, "retryCourseMaterial");
}

const moveItemSchema = z.object({ itemId: idSchema, direction: directionSchema }).strict();

export async function moveCourseItem(input: z.input<typeof moveItemSchema>): Promise<ActionResult<{ moved: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = moveItemSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      const order = swapped(await renumberItems(tx, item.topicId), item.id, data.direction);
      if (!order) return { course, moved: false };
      for (const [i, id] of order.entries()) await tx.courseItem.update({ where: { id }, data: { position: i } });
      await touch(tx, course.id, user.id);
      return { course, moved: true };
    });
    if (out.moved) await record(user.id, "course.item.moved", out.course.id, { slug: out.course.slug, itemId: data.itemId, direction: data.direction });
    revalidateCourse(out.course);
    return { moved: out.moved };
  }, "moveCourseItem");
}

const deleteItemSchema = z.object({ itemId: idSchema }).strict();

/** Delete an item. Students' progress and quiz attempts on it go with it; a problem itself is untouched. */
export async function deleteCourseItem(input: z.input<typeof deleteItemSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = deleteItemSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (course.status === "PUBLISHED") {
        const othersReady = await tx.courseItem.count({ where: { courseId: course.id, id: { not: item.id }, topic: { hidden: false } } });
        if (othersReady === 0) throw new ConflictError("A published course needs at least one item in a shown topic. Add another first, or take the course back to draft.");
      }
      await tx.courseItem.delete({ where: { id: item.id } });
      await renumberItems(tx, item.topicId);
      await touch(tx, course.id, user.id);
      return { course, item };
    });
    if (out.item.material) await removeMaterialFiles(out.item.material.id);
    await record(user.id, "course.item.deleted", out.course.id, {
      slug: out.course.slug,
      itemId: out.item.id,
      kind: out.item.kind,
      title: out.item.title,
    });
    revalidateCourse(out.course);
    return { deleted: true as const };
  }, "deleteCourseItem");
}

// ── Quiz questions ──────────────────────────────────────────────────────

const questionShape = {
  stem: z.string().trim().min(1, "Write the question.").max(COURSE_LIMITS.stemMax, `Keep the question under ${COURSE_LIMITS.stemMax} characters.`),
  options: z
    .array(z.string().trim().max(COURSE_LIMITS.optionMax, `Keep each option under ${COURSE_LIMITS.optionMax} characters.`))
    .transform((options) => options.filter((o) => o.length > 0))
    .pipe(
      z
        .array(z.string())
        .min(COURSE_LIMITS.optionsMin, `Give at least ${COURSE_LIMITS.optionsMin} options.`)
        .max(COURSE_LIMITS.optionsMax, `Give at most ${COURSE_LIMITS.optionsMax} options.`)
        .refine((o) => new Set(o.map((x) => x.toLowerCase())).size === o.length, "Two options say the same thing."),
    ),
  /** Indexes into the options AS SENT (blank options removed after these are mapped). */
  correct: z.array(z.number().int().min(0).max(31)).min(1, "Mark at least one correct option."),
  points: z.coerce.number().int().min(1, "1 to 100 points.").max(COURSE_LIMITS.pointsMax, "1 to 100 points."),
  explanation: z.string().trim().max(COURSE_LIMITS.explanationMax, `Keep the explanation under ${COURSE_LIMITS.explanationMax} characters.`),
};

const rawQuestionSchema = z.object({
  stem: questionShape.stem,
  options: z.array(z.string().max(COURSE_LIMITS.optionMax)).max(COURSE_LIMITS.optionsMax),
  correct: questionShape.correct,
  points: questionShape.points,
  explanation: questionShape.explanation,
});

/**
 * Blank options are dropped, and the correct marks follow the options they
 * were on: a mark on a blank option is an error rather than silently moving.
 */
function cleanQuestion(raw: z.infer<typeof rawQuestionSchema>) {
  const kept: string[] = [];
  const map = new Map<number, number>();
  raw.options.forEach((o, i) => {
    const t = o.trim();
    if (t.length > 0) {
      map.set(i, kept.length);
      kept.push(t);
    }
  });
  const options = questionShape.options.parse(kept);
  const correct = [...new Set(raw.correct)].map((i) => {
    const to = map.get(i);
    if (to === undefined) throw new ValidationError("A correct mark is on an empty option.");
    return to;
  });
  if (correct.length === 0) throw new ValidationError("Mark at least one correct option.");
  return { stem: raw.stem, options, correctIndexes: correct.sort((a, b) => a - b), points: raw.points, explanation: raw.explanation };
}

const addQuestionSchema = rawQuestionSchema.extend({ itemId: idSchema }).strict();

export async function addCourseQuizQuestion(input: z.input<typeof addQuestionSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = addQuestionSchema.parse(input);
    const q = cleanQuestion(data);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockItem(tx, data.itemId);
      if (!item.quiz) throw new ValidationError("That item is not a quiz.");
      const count = await tx.courseQuizQuestion.count({ where: { quizId: item.quiz.id } });
      if (count >= COURSE_LIMITS.questionsPerQuiz) throw new ValidationError(`A quiz holds at most ${COURSE_LIMITS.questionsPerQuiz} questions.`);
      const created = await tx.courseQuizQuestion.create({ data: { quizId: item.quiz.id, position: count, ...q }, select: { id: true } });
      await touch(tx, course.id, user.id);
      return { course, id: created.id };
    });
    await record(user.id, "course.quiz.question.added", out.course.id, { slug: out.course.slug, itemId: data.itemId, questionId: out.id });
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/quizzes/${data.itemId}`);
    return { id: out.id };
  }, "addCourseQuizQuestion");
}

const updateQuestionSchema = rawQuestionSchema.extend({ questionId: idSchema }).strict();

/**
 * Edit a question. Submitted attempts keep the marks they were given; the
 * new key applies to attempts submitted from now on.
 *
 * An attempt in progress shows each question's options in the order its
 * layout fixed when it started. When an edit changes HOW MANY options there
 * are, that order no longer fits, so every open attempt on the quiz gets this
 * one question laid out afresh over the new options, and only its saved
 * choice for this question is cleared. (Every student's, not only the
 * actor's scope: an attempt that pointed at an option that is gone would be
 * wrong for whoever owns it. Nothing about those students is read or shown.)
 */
export async function updateCourseQuizQuestion(input: z.input<typeof updateQuestionSchema>): Promise<ActionResult<{ id: string }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = updateQuestionSchema.parse(input);
    const q = cleanQuestion(data);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockQuestion(tx, data.questionId);
      const before = await tx.courseQuizQuestion.findUniqueOrThrow({ where: { id: data.questionId }, select: { quizId: true, options: true } });
      await tx.courseQuizQuestion.update({ where: { id: data.questionId }, data: q });
      let relaid = 0;
      if (before.options.length !== q.options.length) {
        relaid = await relayOpenAttempts(tx, before.quizId, data.questionId, q.options.length);
      }
      await touch(tx, course.id, user.id);
      return { course, item, relaid };
    });
    await record(user.id, "course.quiz.question.updated", out.course.id, {
      slug: out.course.slug,
      itemId: out.item.id,
      questionId: data.questionId,
      ...(out.relaid > 0 ? { openAttemptsRelaid: out.relaid } : {}),
    });
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/quizzes/${out.item.id}`);
    return { id: data.questionId };
  }, "updateCourseQuizQuestion");
}

/**
 * Lay one question out afresh, in stored order, in every unsubmitted attempt
 * on a quiz, and clear those attempts' saved choice for it. Returns how many
 * attempts changed.
 */
async function relayOpenAttempts(tx: DbTx, quizId: string, questionId: string, optionCount: number): Promise<number> {
  const open = await tx.courseQuizAttempt.findMany({
    where: { quizId, submittedAt: null },
    select: { id: true, layout: true, answers: true },
  });
  let changed = 0;
  for (const attempt of open) {
    const layout = parseQuizLayout(attempt.layout);
    if (!layout || !layout.some((e) => e.q === questionId)) continue;
    const next = layout.map((e) => (e.q === questionId ? { q: e.q, o: Array.from({ length: optionCount }, (_, i) => i) } : e));
    const saved =
      attempt.answers && typeof attempt.answers === "object" && !Array.isArray(attempt.answers)
        ? (Object.fromEntries(
            Object.entries(attempt.answers as Record<string, unknown>).filter(([k]) => k !== questionId),
          ) as Prisma.InputJsonObject)
        : null;
    await tx.courseQuizAttempt.update({
      where: { id: attempt.id },
      data: { layout: next as unknown as Prisma.InputJsonArray, ...(saved ? { answers: saved } : {}) },
    });
    changed += 1;
  }
  return changed;
}

const questionIdSchema = z.object({ questionId: idSchema }).strict();

export async function deleteCourseQuizQuestion(input: z.input<typeof questionIdSchema>): Promise<ActionResult<{ deleted: true }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = questionIdSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockQuestion(tx, data.questionId);
      await tx.courseQuizQuestion.delete({ where: { id: data.questionId } });
      if (item.quiz) await renumberQuestions(tx, item.quiz.id);
      await touch(tx, course.id, user.id);
      return { course, item };
    });
    await record(user.id, "course.quiz.question.deleted", out.course.id, { slug: out.course.slug, itemId: out.item.id, questionId: data.questionId });
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/quizzes/${out.item.id}`);
    return { deleted: true as const };
  }, "deleteCourseQuizQuestion");
}

const moveQuestionSchema = z.object({ questionId: idSchema, direction: directionSchema }).strict();

export async function moveCourseQuizQuestion(input: z.input<typeof moveQuestionSchema>): Promise<ActionResult<{ moved: boolean }>> {
  return runAction(async () => {
    const user = await requireActionRole(...STAFF);
    const data = moveQuestionSchema.parse(input);
    const out = await db.$transaction(async (tx) => {
      const { course, item } = await lockQuestion(tx, data.questionId);
      if (!item.quiz) throw new ValidationError("That item is not a quiz.");
      const order = swapped(await renumberQuestions(tx, item.quiz.id), data.questionId, data.direction);
      if (!order) return { course, item, moved: false };
      for (const [i, id] of order.entries()) await tx.courseQuizQuestion.update({ where: { id }, data: { position: i } });
      await touch(tx, course.id, user.id);
      return { course, item, moved: true };
    });
    if (out.moved) {
      await record(user.id, "course.quiz.question.moved", out.course.id, {
        slug: out.course.slug,
        itemId: out.item.id,
        questionId: data.questionId,
        direction: data.direction,
      });
    }
    revalidatePath(`/admin/courses/${out.course.id}/quizzes/${out.item.id}`);
    return { moved: out.moved };
  }, "moveCourseQuizQuestion");
}

// ── Enrolment ───────────────────────────────────────────────────────────

const classSchema = z
  .object({
    batchYear: z.union([z.string().trim(), z.number()]).transform((value, ctx) => {
      if (value === "") return null;
      const n = Number(value);
      if (!Number.isInteger(n) || n < 2000 || n > 2100) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The batch must be a year between 2000 and 2100." });
        return z.NEVER;
      }
      return n;
    }),
    departmentCode: z.string().trim().max(16).transform((v) => v || null),
    section: z.string().trim().max(4).optional().transform((v) => v || null),
  })
  .superRefine((value, ctx) => {
    if (value.batchYear === null && value.departmentCode === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["batchYear"], message: "Give a batch, a department, or both." });
    }
    if (value.section !== null && (value.batchYear === null || value.departmentCode === null)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["section"], message: "A section needs a batch and a department too." });
    }
  });

const enrollSchema = z.object({
  courseId: idSchema,
  by: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("list"), identifiers: z.string().max(200_000) }),
    z.object({
      kind: z.literal("class"),
      batchYear: z.union([z.string(), z.number()]),
      departmentCode: z.string(),
      section: z.string().optional(),
    }),
    z.object({ kind: z.literal("cohort"), cohortId: idSchema }),
  ]),
});
export type EnrollStudentsInCourseInput = z.input<typeof enrollSchema>;

export interface CourseStudentsEnrolled {
  readonly enrolled: number;
  /** Already in the course; left as they were. */
  readonly already: number;
  /** Typed but matched nobody in the actor's scope (the "list" way only). */
  readonly notFound: readonly string[];
}

/**
 * Enrol students: pasted roll numbers or emails, a whole class, or a named
 * cohort -- in every case only the students in the actor's AdminScope. A
 * class or cohort is added once, as it is now. An existing enrolment (and the
 * student's progress) is left alone. Works on a course in any status, so a
 * draft can be filled before it is published.
 */
export async function enrollStudentsInCourse(input: EnrollStudentsInCourseInput): Promise<ActionResult<CourseStudentsEnrolled>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = enrollSchema.parse(input);
    const by = parsed.by;

    let where: Prisma.UserWhereInput;
    let wanted: string[] = [];
    let cohortName = "";
    if (by.kind === "list") {
      wanted = parseMemberIdentifiers(by.identifiers);
      if (wanted.length === 0) throw new ValidationError("Enter at least one roll number or email.");
      if (wanted.length > MAX_MEMBERS_PER_ADD) throw new ValidationError(`Enroll at most ${MAX_MEMBERS_PER_ADD} students at a time.`);
      const emails = wanted.filter((w) => w.includes("@"));
      const rolls = wanted.filter((w) => !w.includes("@"));
      where = {
        OR: [
          ...(rolls.length > 0 ? [{ collegeId: { in: rolls, mode: "insensitive" as const } }] : []),
          ...(emails.length > 0 ? [{ email: { in: emails, mode: "insensitive" as const } }] : []),
        ],
      };
    } else if (by.kind === "class") {
      const cls = classSchema.parse(by);
      where = {
        status: { in: ["ACTIVE", "SOFT_RESTRICTED"] },
        ...(cls.batchYear === null ? {} : { batchYear: cls.batchYear }),
        ...(cls.departmentCode === null ? {} : { departmentCode: cls.departmentCode }),
        ...(cls.section === null ? {} : { section: cls.section }),
      };
    } else {
      const cohort = await db.namedCohort.findUnique({ where: { id: by.cohortId }, select: { id: true, name: true } });
      if (!cohort) throw new NotFoundError("That cohort was not found.");
      cohortName = cohort.name;
      where = { status: { in: ["ACTIVE", "SOFT_RESTRICTED"] }, namedCohortMemberships: { some: { cohortId: cohort.id } } };
    }

    const students = await listScopedStudents(scope, where, MAX_MEMBERS_PER_ADD + 1);
    if (by.kind !== "list" && students.length === 0) {
      throw new ValidationError(
        by.kind === "class" ? "No current student in your scope is in that class." : "No current student in your scope is in that cohort.",
      );
    }
    if (students.length > MAX_MEMBERS_PER_ADD) {
      throw new ValidationError(`That is more than ${MAX_MEMBERS_PER_ADD} students; enroll them a part at a time.`);
    }
    const matched = new Set(students.flatMap((s) => [s.collegeId.toLowerCase(), s.email.toLowerCase()]));
    const notFound = wanted.filter((w) => !matched.has(w.toLowerCase()));
    const ids: string[] = students.map((s) => s.scopedId);

    const out = await db.$transaction(async (tx) => {
      const course = await lockCourse(tx, parsed.courseId);
      if (ids.length === 0) return { course, enrolled: 0 };
      // The ids are already in the scope; the join re-checks it in the statement.
      const rows = await tx.$queryRaw<Array<{ userId: string }>>`
        INSERT INTO "CourseEnrollment" ("courseId", "userId", "enrolledById", "enrolledAt")
        SELECT ${course.id}, u.id, ${user.id}, now()
        FROM unnest(${ids}::text[]) AS picked(id)
        JOIN "User" u ON u.id = picked.id AND ${scopedStudentSql(scope, "u")}
        ON CONFLICT ("courseId", "userId") DO NOTHING
        RETURNING "userId"`;
      return { course, enrolled: rows.length };
    });

    await record(user.id, "course.students.enrolled", out.course.id, {
      slug: out.course.slug,
      by: by.kind,
      enrolled: out.enrolled,
      already: ids.length - out.enrolled,
      notFound: notFound.length,
      ...(by.kind === "cohort" ? { cohort: cohortName } : {}),
    });
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/students`);
    return { enrolled: out.enrolled, already: ids.length - out.enrolled, notFound };
  }, "enrollStudentsInCourse");
}

const unenrollSchema = z.object({ courseId: idSchema, userId: idSchema }).strict();
export type UnenrollStudentFromCourseInput = z.input<typeof unenrollSchema>;

/**
 * Take one in-scope student out of a course. Their progress rows and quiz
 * attempts are kept, so enrolling them again restores where they were.
 */
export async function unenrollStudentFromCourse(input: UnenrollStudentFromCourseInput): Promise<ActionResult<{ removed: boolean }>> {
  return runAction(async () => {
    const { user, scope } = await requireAdminScopeAction();
    const parsed = unenrollSchema.parse(input);
    const student = await requireScopedStudent(scope, parsed.userId);
    const out = await db.$transaction(async (tx) => {
      const course = await lockCourse(tx, parsed.courseId);
      const removed = await tx.courseEnrollment.deleteMany({
        where: { courseId: course.id, user: scopedStudentWhere(scope, { id: student.scopedId }) },
      });
      return { course, removed: removed.count > 0 };
    });
    if (out.removed) {
      await audit({
        actorId: user.id,
        action: "course.student.unenrolled",
        entityType: "Course",
        entityId: out.course.id,
        targetUserId: student.scopedId,
        sensitivity: "NORMAL",
        metadata: { slug: out.course.slug },
        ipHash: await requestIpHash(),
      });
    }
    revalidateCourse(out.course);
    revalidatePath(`/admin/courses/${out.course.id}/students`);
    return { removed: out.removed };
  }, "unenrollStudentFromCourse");
}

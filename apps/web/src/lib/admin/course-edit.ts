import "server-only";
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import type { DbTx, Prisma } from "@recx/db";
import { COURSE_LIMITS } from "@recx/shared/courses";
import { audit } from "@/lib/audit";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { requestIpHash } from "@/lib/ip";

/**
 * What every course action shares (server/actions/admin-courses.ts and
 * admin-course-tools.ts): locking the course for a change, keeping
 * positions 0..n-1, the audit row, and the pages to refresh. Staff only by
 * its callers: each action guards first.
 */

export interface LockedCourse {
  id: string;
  slug: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
}

/** Lock the course row for this transaction. */
export async function lockCourse(tx: DbTx, courseId: string): Promise<LockedCourse> {
  const rows = await tx.$queryRaw<LockedCourse[]>`
    SELECT id, slug, status::text AS status FROM "Course" WHERE id = ${courseId} FOR UPDATE`;
  const course = rows[0];
  if (!course) throw new NotFoundError("That course was not found.");
  return course;
}

export async function lockTopic(tx: DbTx, topicId: string) {
  const topic = await tx.courseTopic.findUnique({ where: { id: topicId }, select: { courseId: true } });
  if (!topic) throw new NotFoundError("That topic was not found.");
  const course = await lockCourse(tx, topic.courseId);
  return { course, topicId };
}

export async function lockItem(tx: DbTx, itemId: string) {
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

export async function lockQuestion(tx: DbTx, questionId: string) {
  const q = await tx.courseQuizQuestion.findUnique({
    where: { id: questionId },
    select: { quiz: { select: { item: { select: { id: true } } } } },
  });
  if (!q) throw new NotFoundError("That question was not found.");
  const { course, item } = await lockItem(tx, q.quiz.item.id);
  return { course, item, questionId };
}

export function revalidateCourse(course: Pick<LockedCourse, "id" | "slug">) {
  revalidatePath("/admin/courses");
  revalidatePath(`/admin/courses/${course.id}`);
  revalidatePath("/courses");
  revalidatePath(`/courses/${course.slug}`);
}

export async function touch(tx: DbTx, courseId: string, actorId: string) {
  await tx.course.update({ where: { id: courseId }, data: { updatedById: actorId } });
}

export async function record(actorId: string, action: string, courseId: string, metadata: Prisma.InputJsonObject) {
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
export function slugFor(title: string): string {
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
export async function renumberTopics(tx: DbTx, courseId: string) {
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

export async function renumberItems(tx: DbTx, topicId: string) {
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

export async function renumberQuestions(tx: DbTx, quizId: string) {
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
export function swapped(ids: readonly string[], id: string, direction: "up" | "down"): string[] | null {
  const at = ids.indexOf(id);
  const to = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= ids.length) return null;
  const out = [...ids];
  [out[at], out[to]] = [out[to] as string, out[at] as string];
  return out;
}

export async function nextItemPosition(tx: DbTx, topicId: string): Promise<number> {
  const count = await tx.courseItem.count({ where: { topicId } });
  if (count >= COURSE_LIMITS.itemsPerTopic) throw new ValidationError(`A topic holds at most ${COURSE_LIMITS.itemsPerTopic} items.`);
  return count;
}

/** Items an enrolled student can see: not hidden, in a topic that is not hidden. */
export function shownItemsWhere(courseId: string) {
  return { courseId, hidden: false, topic: { hidden: false } } as const satisfies Prisma.CourseItemWhereInput;
}

/** After a change: a published course must still have something to show. Throwing undoes the change. */
export async function assertCourseNotEmpty(tx: DbTx, course: LockedCourse) {
  if (course.status !== "PUBLISHED") return;
  if ((await tx.courseItem.count({ where: shownItemsWhere(course.id) })) === 0) {
    throw new ConflictError("A published course needs at least one shown item in a shown topic. Add or show another first, or take the course back to draft.");
  }
}

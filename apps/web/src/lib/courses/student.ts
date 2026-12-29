import "server-only";
import type { CourseItemKind, CourseMaterialKind, CourseMaterialState, CourseQuizMode, Prisma, Role } from "@recx/db";
import { courseGradeState, topicReleased, type CourseGradeState } from "@recx/shared/courses";
import { db } from "@/lib/db";
import { asStudentSees, standingOf, type CourseStructure, type StudentRows, type StudentStanding } from "@/lib/courses/compute";

/**
 * What a student may see of a course, and where they stand (December 2026).
 *
 * The one rule: a student sees a course only when it is PUBLISHED and an
 * admin enrolled them. A topic shows once it is released (not hidden, and
 * past its date if it has one), without the items an admin hid one by one;
 * in a sequential course a released topic
 * stays locked until the required items before it are done. Staff (ADMIN,
 * SUPER_ADMIN) may open any course, draft included, as a preview: nothing
 * they do there is recorded.
 *
 * A score and grade are given out only once staff publish the course's
 * grades. They are taken out here, not on the page, so no page can show them
 * early; a staff preview is given what a student would be.
 *
 * Every read here is the viewer's own: their enrolment, their progress rows,
 * their quiz attempts, their solves.
 */

const STAFF: ReadonlySet<Role> = new Set<Role>(["ADMIN", "SUPER_ADMIN"]);

export function isCourseStaff(role: Role): boolean {
  return STAFF.has(role);
}

export interface Viewer {
  readonly id: string;
  readonly role: Role;
}

const ITEM_SELECT = {
  id: true,
  kind: true,
  title: true,
  required: true,
  hidden: true,
  position: true,
  problemId: true,
  problem: { select: { slug: true, displayCode: true, title: true, difficulty: true, status: true, liveVersionId: true, visibility: true } },
  material: {
    select: { id: true, kind: true, state: true, pageCount: true, durationSeconds: true, minSeconds: true },
  },
  quiz: {
    select: {
      id: true,
      mode: true,
      maxAttempts: true,
      timeLimitMinutes: true,
      passPercent: true,
      questions: { select: { points: true } },
    },
  },
} as const;

const COURSE_SELECT = {
  id: true,
  slug: true,
  title: true,
  description: true,
  status: true,
  sequential: true,
  quizWeight: true,
  gradesEnabled: true,
  gradesPublishedAt: true,
  topics: {
    orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }],
    select: {
      id: true,
      title: true,
      summary: true,
      hidden: true,
      releaseAt: true,
      items: { orderBy: [{ position: "asc" as const }, { createdAt: "asc" as const }], select: ITEM_SELECT },
    },
  },
} satisfies Prisma.CourseSelect;

export interface CourseItemView {
  readonly id: string;
  readonly kind: CourseItemKind;
  readonly title: string;
  readonly required: boolean;
  /** Hidden on its own. Only staff ever get an item with this set. */
  readonly hidden: boolean;
  readonly problem: {
    readonly id: string;
    readonly slug: string;
    readonly displayCode: string;
    readonly title: string;
    readonly difficulty: string;
    /** Published, live and not hidden: a link that opens. */
    readonly available: boolean;
  } | null;
  readonly material: {
    readonly id: string;
    readonly kind: CourseMaterialKind;
    readonly state: CourseMaterialState;
    readonly pageCount: number | null;
    readonly durationSeconds: number | null;
    readonly minSeconds: number;
  } | null;
  readonly quiz: {
    readonly id: string;
    readonly mode: CourseQuizMode;
    readonly maxAttempts: number | null;
    readonly timeLimitMinutes: number | null;
    readonly passPercent: number;
    readonly questionCount: number;
    readonly maxScore: number;
  } | null;
}

export interface CourseTopicView {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly hidden: boolean;
  readonly releaseAt: Date | null;
  readonly items: readonly CourseItemView[];
}

export interface CourseView {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  readonly sequential: boolean;
  readonly quizWeight: number;
  /** Whether it gives letter grades, and whether students have been shown them. */
  readonly grades: CourseGradeState;
  readonly gradesPublishedAt: Date | null;
  readonly topics: readonly CourseTopicView[];
}

type CourseRow = NonNullable<Awaited<ReturnType<typeof readCourseRow>>>;

async function readCourseRow(where: { slug: string } | { id: string }) {
  return db.course.findUnique({ where, select: COURSE_SELECT });
}

function viewOf(row: CourseRow): CourseView {
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    status: row.status,
    sequential: row.sequential,
    quizWeight: row.quizWeight,
    grades: courseGradeState(row),
    gradesPublishedAt: row.gradesPublishedAt,
    topics: row.topics.map((t) => ({
      id: t.id,
      title: t.title,
      summary: t.summary,
      hidden: t.hidden,
      releaseAt: t.releaseAt,
      items: t.items.map(
        (i): CourseItemView => ({
          id: i.id,
          kind: i.kind,
          title: i.title,
          required: i.required,
          hidden: i.hidden,
          problem:
            i.problem && i.problemId
              ? {
                  id: i.problemId,
                  slug: i.problem.slug,
                  displayCode: i.problem.displayCode,
                  title: i.problem.title,
                  difficulty: i.problem.difficulty,
                  available:
                    i.problem.status === "PUBLISHED" && i.problem.liveVersionId !== null && i.problem.visibility !== "HIDDEN",
                }
              : null,
          material: i.material,
          quiz: i.quiz
            ? {
                id: i.quiz.id,
                mode: i.quiz.mode,
                maxAttempts: i.quiz.maxAttempts,
                timeLimitMinutes: i.quiz.timeLimitMinutes,
                passPercent: i.quiz.passPercent,
                questionCount: i.quiz.questions.length,
                maxScore: i.quiz.questions.reduce((sum, q) => sum + q.points, 0),
              }
            : null,
        }),
      ),
    })),
  };
}

/** A course's full outline (every topic, hidden ones included), or null. For staff pages and the gradebook. */
export async function readCourseView(courseId: string): Promise<CourseView | null> {
  const row = await readCourseRow({ id: courseId });
  return row ? viewOf(row) : null;
}

/** The course without the items hidden one by one: what a student is given. */
function withoutHiddenItems(course: CourseView): CourseView {
  return { ...course, topics: course.topics.map((t) => ({ ...t, items: t.items.filter((i) => !i.hidden) })) };
}

/** The shape the calculator needs. */
export function structureOf(course: CourseView): CourseStructure {
  return {
    sequential: course.sequential,
    quizWeight: course.quizWeight,
    gradesEnabled: course.grades !== "OFF",
    topics: course.topics.map((t) => ({
      id: t.id,
      hidden: t.hidden,
      releaseAt: t.releaseAt,
      items: t.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        required: i.required,
        hidden: i.hidden,
        problemId: i.problem?.id ?? null,
        quiz: i.quiz ? { mode: i.quiz.mode, maxScore: i.quiz.maxScore } : null,
      })),
    })),
  };
}

/** The viewer's own rows for one course. */
export async function ownRows(userId: string, course: CourseView): Promise<StudentRows> {
  const quizItem = new Map<string, string>();
  const problemIds: string[] = [];
  for (const t of course.topics) {
    for (const i of t.items) {
      if (i.quiz) quizItem.set(i.quiz.id, i.id);
      if (i.problem) problemIds.push(i.problem.id);
    }
  }
  const [progress, attempts, solved] = await Promise.all([
    db.courseItemProgress.findMany({
      where: { userId, courseId: course.id, completedAt: { not: null } },
      select: { itemId: true },
    }),
    quizItem.size === 0
      ? Promise.resolve([])
      : db.courseQuizAttempt.findMany({
          where: { userId, courseId: course.id, submittedAt: { not: null } },
          select: { quizId: true, score: true, maxScore: true },
        }),
    problemIds.length === 0
      ? Promise.resolve([])
      : db.userProblemStatus.findMany({
          where: { userId, problemId: { in: problemIds }, status: "SOLVED" },
          select: { problemId: true },
        }),
  ]);
  return {
    materialDone: new Set(progress.map((p) => p.itemId)),
    quiz: quizRowsOf(attempts, quizItem),
    solved: new Set(solved.map((s) => s.problemId)),
  };
}

/** Best submitted fraction and count per quiz item, from submitted attempts. */
export function quizRowsOf(
  attempts: ReadonlyArray<{ quizId: string; score: number | null; maxScore: number | null }>,
  quizItem: ReadonlyMap<string, string>,
): Map<string, { bestFraction: number | null; submitted: number }> {
  const out = new Map<string, { bestFraction: number | null; submitted: number }>();
  for (const a of attempts) {
    const itemId = quizItem.get(a.quizId);
    if (!itemId) continue;
    const fraction = a.maxScore && a.maxScore > 0 && a.score !== null ? a.score / a.maxScore : null;
    const prev = out.get(itemId) ?? { bestFraction: null, submitted: 0 };
    out.set(itemId, {
      submitted: prev.submitted + 1,
      bestFraction:
        fraction === null ? prev.bestFraction : prev.bestFraction === null ? fraction : Math.max(prev.bestFraction, fraction),
    });
  }
  return out;
}

export interface ViewerCourse {
  readonly course: CourseView;
  readonly standing: StudentStanding;
  readonly rows: StudentRows;
  /** Staff looking at it: shown everything, nothing recorded. */
  readonly preview: boolean;
}

/** The course as this viewer may see it, or null (not found, not published, not enrolled). */
export async function courseForViewer(viewer: Viewer, where: { slug: string } | { id: string }, now = new Date()): Promise<ViewerCourse | null> {
  const row = await readCourseRow(where);
  if (!row) return null;
  const preview = isCourseStaff(viewer.role);
  if (!preview) {
    if (row.status !== "PUBLISHED") return null;
    const enrolled = await db.courseEnrollment.findUnique({
      where: { courseId_userId: { courseId: row.id, userId: viewer.id } },
      select: { userId: true },
    });
    if (!enrolled) return null;
  }
  const course = preview ? viewOf(row) : withoutHiddenItems(viewOf(row));
  const rows = await ownRows(viewer.id, course);
  return { course, rows, standing: asStudentSees(standingOf(structureOf(course), rows, now), course.grades), preview };
}

export interface ViewerItem extends ViewerCourse {
  readonly topic: CourseTopicView;
  readonly item: CourseItemView;
  /** A sequential course keeps this topic closed for now (staff are never locked out). */
  readonly locked: boolean;
}

/**
 * One item as this viewer may open it, or null when they may not see it at
 * all: not their course, a hidden item, or a topic that is hidden or not
 * yet released.
 * `locked` is separate on purpose -- the page says why, an action refuses.
 */
export async function itemForViewer(viewer: Viewer, itemId: string, now = new Date()): Promise<ViewerItem | null> {
  const ref = await db.courseItem.findUnique({ where: { id: itemId }, select: { courseId: true } });
  if (!ref) return null;
  const found = await courseForViewer(viewer, { id: ref.courseId }, now);
  if (!found) return null;
  for (const topic of found.course.topics) {
    const item = topic.items.find((i) => i.id === itemId);
    if (!item) continue;
    if (!found.preview && !topicReleased(topic, now)) return null;
    return { ...found, topic, item, locked: !found.preview && found.standing.locked.has(topic.id) };
  }
  return null;
}

export interface EnrolledCourseCard {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly topics: number;
  readonly standing: StudentStanding;
}

/** Every published course the student is enrolled in, newest enrolment first. */
export async function enrolledCourses(userId: string, now = new Date()): Promise<EnrolledCourseCard[]> {
  const enrolments = await db.courseEnrollment.findMany({
    where: { userId, course: { status: "PUBLISHED" } },
    orderBy: { enrolledAt: "desc" },
    select: { courseId: true },
    take: 200,
  });
  const out: EnrolledCourseCard[] = [];
  for (const e of enrolments) {
    const row = await readCourseRow({ id: e.courseId });
    if (!row) continue;
    const course = withoutHiddenItems(viewOf(row));
    const rows = await ownRows(userId, course);
    const standing = asStudentSees(standingOf(structureOf(course), rows, now), course.grades);
    out.push({
      slug: course.slug,
      title: course.title,
      description: course.description,
      topics: standing.released.size,
      standing,
    });
  }
  return out;
}

export type MaterialAccess =
  | {
      readonly ok: true;
      readonly preview: boolean;
      readonly itemId: string;
      readonly courseId: string;
      readonly material: {
        readonly id: string;
        readonly kind: CourseMaterialKind;
        readonly state: CourseMaterialState;
        readonly pageCount: number | null;
        readonly durationSeconds: number | null;
        readonly minSeconds: number;
        readonly mimeType: string;
      };
    }
  | { readonly ok: false; readonly reason: "not-found" | "locked" };

/**
 * May this viewer open this learning material now? The quick form of
 * itemForViewer, for the routes a viewer calls many times a minute (page
 * images, the video stream, the heartbeat): one read of the item, its
 * topic, its course and the viewer's enrolment, and the full standing only
 * when the course is sequential and a lock is possible.
 */
export async function materialAccess(viewer: Viewer, itemId: string, now = new Date()): Promise<MaterialAccess> {
  const preview = isCourseStaff(viewer.role);
  const item = await db.courseItem.findUnique({
    where: { id: itemId },
    select: {
      id: true,
      courseId: true,
      kind: true,
      hidden: true,
      topic: { select: { hidden: true, releaseAt: true } },
      course: {
        select: {
          status: true,
          sequential: true,
          enrollments: { where: { userId: viewer.id }, select: { userId: true } },
        },
      },
      material: {
        select: { id: true, kind: true, state: true, pageCount: true, durationSeconds: true, minSeconds: true, mimeType: true },
      },
    },
  });
  if (!item || item.kind !== "MATERIAL" || !item.material) return { ok: false, reason: "not-found" };
  if (!preview) {
    if (item.hidden || item.course.status !== "PUBLISHED" || item.course.enrollments.length === 0 || !topicReleased(item.topic, now)) {
      return { ok: false, reason: "not-found" };
    }
    if (item.course.sequential) {
      const found = await itemForViewer(viewer, item.id, now);
      if (!found) return { ok: false, reason: "not-found" };
      if (found.locked) return { ok: false, reason: "locked" };
    }
  }
  return { ok: true, preview, itemId: item.id, courseId: item.courseId, material: item.material };
}

import "server-only";
import type { AccountStatus, CourseMaterialKind, CourseMaterialState, CourseQuizMode, CourseStatus } from "@recx/db";
import { answerCorrect, courseGradeState, parseQuizLayout, type CourseGradeState } from "@recx/shared/courses";
import { db } from "@/lib/db";
import { scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { standingOf, type StudentRows } from "@/lib/courses/compute";
import { quizRowsOf, readCourseView, structureOf, type CourseView } from "@/lib/courses/student";

/**
 * Courses, the admin reads (December 2026). Every read of a student's rows
 * (enrolment, progress, quiz attempts, solves) is shaped by the actor's
 * AdminScope: an admin sees the students they are responsible for, and the
 * course totals count only those.
 */

/** Most enrolled students one gradebook page shows. */
export const GRADEBOOK_PAGE = 1_000;

export interface AdminCourseRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly status: CourseStatus;
  readonly topics: number;
  readonly items: number;
  /** Enrolled students in the actor's scope. */
  readonly enrolled: number;
  readonly updatedAt: Date;
}

export async function listAdminCourses(scope: StudentScope): Promise<AdminCourseRow[]> {
  const courses = await db.course.findMany({
    orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    take: 500,
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      updatedAt: true,
      _count: { select: { topics: true, items: true } },
    },
  });
  const counts = await db.courseEnrollment.groupBy({
    by: ["courseId"],
    where: { courseId: { in: courses.map((c) => c.id) }, user: scopedStudentWhere(scope) },
    _count: { _all: true },
  });
  const enrolled = new Map(counts.map((c) => [c.courseId, c._count._all]));
  return courses.map((c) => ({
    id: c.id,
    slug: c.slug,
    title: c.title,
    status: c.status,
    topics: c._count.topics,
    items: c._count.items,
    enrolled: enrolled.get(c.id) ?? 0,
    updatedAt: c.updatedAt,
  }));
}

export interface CourseTopicOption {
  readonly courseId: string;
  readonly courseTitle: string;
  readonly topicId: string;
  readonly topicTitle: string;
}

/** Every topic of every course that is not archived, for "add to a course" pickers. Course content, no student rows. */
export async function listCourseTopicOptions(): Promise<CourseTopicOption[]> {
  const topics = await db.courseTopic.findMany({
    where: { course: { status: { not: "ARCHIVED" } } },
    orderBy: [{ course: { title: "asc" } }, { position: "asc" }],
    take: 2_000,
    select: { id: true, title: true, course: { select: { id: true, title: true } } },
  });
  return topics.map((t) => ({ courseId: t.course.id, courseTitle: t.course.title, topicId: t.id, topicTitle: t.title }));
}

/** Every course that is not archived, for "enroll in a course" and "copy to a course" pickers. */
export async function listCourseOptions(): Promise<Array<{ id: string; title: string }>> {
  return db.course.findMany({
    where: { status: { not: "ARCHIVED" } },
    orderBy: { title: "asc" },
    take: 1_000,
    select: { id: true, title: true },
  });
}

export interface AdminCourseItem {
  readonly id: string;
  readonly kind: "MATERIAL" | "QUIZ" | "PROBLEM";
  readonly title: string;
  readonly required: boolean;
  readonly hidden: boolean;
  readonly problem: {
    readonly displayCode: string;
    readonly slug: string;
    readonly status: string;
    readonly visibility: "PUBLIC" | "HIDDEN" | "COURSE";
  } | null;
  readonly material: {
    readonly id: string;
    readonly kind: CourseMaterialKind;
    readonly state: CourseMaterialState;
    readonly fileName: string;
    readonly bytes: number;
    readonly pageCount: number | null;
    readonly durationSeconds: number | null;
    readonly minSeconds: number;
    readonly failure: string | null;
  } | null;
  readonly quiz: {
    readonly mode: CourseQuizMode;
    readonly maxAttempts: number | null;
    readonly timeLimitMinutes: number | null;
    readonly passPercent: number;
    readonly revealAnswers: boolean;
    readonly shuffle: boolean;
    readonly questions: number;
  } | null;
}

export interface AdminCourseTopic {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly hidden: boolean;
  readonly releaseAt: Date | null;
  readonly items: readonly AdminCourseItem[];
}

export interface AdminCourse {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly status: CourseStatus;
  readonly sequential: boolean;
  readonly quizWeight: number;
  readonly grades: CourseGradeState;
  readonly publishedAt: Date | null;
  readonly topics: readonly AdminCourseTopic[];
  /** Enrolled students in the actor's scope. */
  readonly enrolled: number;
}

/** The course editor's data, or null. */
export async function getAdminCourse(scope: StudentScope, courseId: string): Promise<AdminCourse | null> {
  const course = await db.course.findUnique({
    where: { id: courseId },
    select: {
      id: true,
      slug: true,
      title: true,
      description: true,
      status: true,
      sequential: true,
      quizWeight: true,
      gradesEnabled: true,
      gradesPublishedAt: true,
      publishedAt: true,
      topics: {
        orderBy: [{ position: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          title: true,
          summary: true,
          hidden: true,
          releaseAt: true,
          items: {
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: {
              id: true,
              kind: true,
              title: true,
              required: true,
              hidden: true,
              problem: { select: { displayCode: true, slug: true, status: true, visibility: true } },
              material: {
                select: {
                  id: true,
                  kind: true,
                  state: true,
                  fileName: true,
                  bytes: true,
                  pageCount: true,
                  durationSeconds: true,
                  minSeconds: true,
                  failure: true,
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
                  _count: { select: { questions: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!course) return null;
  const enrolled = await db.courseEnrollment.count({ where: { courseId, user: scopedStudentWhere(scope) } });
  return {
    ...course,
    grades: courseGradeState(course),
    enrolled,
    topics: course.topics.map((t) => ({
      ...t,
      items: t.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        title: i.title,
        required: i.required,
        hidden: i.hidden,
        problem: i.problem,
        material: i.material,
        quiz: i.quiz
          ? {
              mode: i.quiz.mode,
              maxAttempts: i.quiz.maxAttempts,
              timeLimitMinutes: i.quiz.timeLimitMinutes,
              passPercent: i.quiz.passPercent,
              revealAnswers: i.quiz.revealAnswers,
              shuffle: i.quiz.shuffle,
              questions: i.quiz._count.questions,
            }
          : null,
      })),
    })),
  };
}

export interface GradebookStudent {
  readonly userId: string;
  readonly collegeId: string;
  readonly name: string;
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
  readonly status: AccountStatus;
  readonly enrolledAt: Date;
  readonly requiredDone: number;
  readonly requiredTotal: number;
  readonly completion: number | null;
  readonly score: number | null;
  readonly grade: string | null;
  /** itemId → done, for released topics. */
  readonly done: ReadonlySet<string>;
  /** problemIds the student solved. */
  readonly solved: ReadonlySet<string>;
  /** quiz itemId → best percent (0-100), submitted attempts only. */
  readonly quizBest: ReadonlyMap<string, number | null>;
  /** Most recent progress or attempt, if any. */
  readonly lastActive: Date | null;
}

export interface Gradebook {
  readonly course: CourseView;
  readonly students: readonly GradebookStudent[];
  /** Enrolled in scope, beyond the page shown. */
  readonly truncated: boolean;
}

function groupByUser<T extends { userId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const list = out.get(row.userId);
    if (list) list.push(row);
    else out.set(row.userId, [row]);
  }
  return out;
}

/**
 * Every in-scope enrolled student's standing in one course, computed exactly
 * as the student's own page computes it (lib/courses/compute.ts).
 */
export async function courseGradebook(
  scope: StudentScope,
  courseId: string,
  now = new Date(),
  /** One student only (their own page). */
  only?: string,
): Promise<Gradebook | null> {
  const course = await readCourseView(courseId);
  if (!course) return null;
  const enrolments = await db.courseEnrollment.findMany({
    where: { courseId, user: only === undefined ? scopedStudentWhere(scope) : scopedStudentWhere(scope, { id: only }) },
    orderBy: { user: { collegeId: "asc" } },
    take: GRADEBOOK_PAGE + 1,
    select: {
      enrolledAt: true,
      user: {
        select: { id: true, collegeId: true, firstName: true, lastName: true, batchYear: true, departmentCode: true, section: true, status: true },
      },
    },
  });
  const truncated = enrolments.length > GRADEBOOK_PAGE;
  const shown = enrolments.slice(0, GRADEBOOK_PAGE);
  const ids = shown.map((e) => e.user.id);

  const quizItem = new Map<string, string>();
  const problemIds: string[] = [];
  for (const t of course.topics) {
    for (const i of t.items) {
      if (i.quiz) quizItem.set(i.quiz.id, i.id);
      if (i.problem) problemIds.push(i.problem.id);
    }
  }

  const [progress, attempts, solves] =
    ids.length === 0
      ? [[], [], []]
      : await Promise.all([
          db.courseItemProgress.findMany({
            where: { courseId, user: scopedStudentWhere(scope, { id: { in: ids } }) },
            select: { userId: true, itemId: true, completedAt: true, lastPingAt: true },
          }),
          db.courseQuizAttempt.findMany({
            where: { courseId, user: scopedStudentWhere(scope, { id: { in: ids } }) },
            select: { userId: true, quizId: true, score: true, maxScore: true, submittedAt: true, startedAt: true },
          }),
          problemIds.length === 0
            ? Promise.resolve([])
            : db.userProblemStatus.findMany({
                where: { problemId: { in: problemIds }, status: "SOLVED", user: scopedStudentWhere(scope, { id: { in: ids } }) },
                select: { userId: true, problemId: true },
              }),
        ]);

  const structure = structureOf(course);
  const progressBy = groupByUser(progress);
  const attemptsBy = groupByUser(attempts);
  const solvesBy = groupByUser(solves);
  const students = shown.map((e): GradebookStudent => {
    const mine = progressBy.get(e.user.id) ?? [];
    const myAttempts = attemptsBy.get(e.user.id) ?? [];
    const rows: StudentRows = {
      materialDone: new Set(mine.filter((p) => p.completedAt !== null).map((p) => p.itemId)),
      quiz: quizRowsOf(
        myAttempts.filter((a) => a.submittedAt !== null),
        quizItem,
      ),
      solved: new Set((solvesBy.get(e.user.id) ?? []).map((s) => s.problemId)),
    };
    const standing = standingOf(structure, rows, now);
    const quizBest = new Map<string, number | null>();
    for (const [itemId, q] of rows.quiz) quizBest.set(itemId, q.bestFraction === null ? null : Math.round(q.bestFraction * 1000) / 10);
    // The student's own activity: a staff mark also writes a progress row, and is not theirs.
    const stamps = [...mine.flatMap((p) => (p.lastPingAt ? [p.lastPingAt] : [])), ...myAttempts.map((a) => a.submittedAt ?? a.startedAt)];
    return {
      userId: e.user.id,
      collegeId: e.user.collegeId,
      name: `${e.user.firstName} ${e.user.lastName}`.trim(),
      batchYear: e.user.batchYear,
      departmentCode: e.user.departmentCode,
      section: e.user.section,
      status: e.user.status,
      enrolledAt: e.enrolledAt,
      requiredDone: standing.requiredDone,
      requiredTotal: standing.requiredTotal,
      completion: standing.completion,
      score: standing.score,
      grade: standing.grade,
      done: standing.done,
      solved: rows.solved,
      quizBest,
      lastActive: stamps.length === 0 ? null : new Date(Math.max(...stamps.map((d) => d.getTime()))),
    };
  });
  return { course, students, truncated };
}

export interface StudentCourseItemDetail {
  readonly itemId: string;
  readonly done: boolean;
  /** Materials. */
  readonly activeSeconds: number | null;
  readonly pagesSeen: number | null;
  readonly completedAt: Date | null;
  /** Done because staff marked it, not because the student did it. */
  readonly markedByStaff: boolean;
  /** Quizzes: every attempt, newest first. */
  readonly attempts: ReadonlyArray<{ readonly startedAt: Date; readonly submittedAt: Date | null; readonly score: number | null; readonly maxScore: number | null }>;
  /** Problems. */
  readonly solved: boolean | null;
}

export interface StudentCourseDetail {
  readonly course: CourseView;
  readonly student: { readonly id: string; readonly collegeId: string; readonly name: string };
  readonly enrolledAt: Date;
  readonly standing: GradebookStudent;
  readonly items: ReadonlyMap<string, StudentCourseItemDetail>;
}

/** One in-scope enrolled student's full record in one course, or null. */
export async function studentCourseDetail(
  scope: StudentScope,
  courseId: string,
  studentId: string,
  now = new Date(),
): Promise<StudentCourseDetail | null> {
  const book = await courseGradebookFor(scope, courseId, studentId, now);
  if (!book) return null;
  const { course, student } = book;
  const [progress, attempts] = await Promise.all([
    db.courseItemProgress.findMany({
      where: { courseId, user: scopedStudentWhere(scope, { id: student.userId }) },
      select: { itemId: true, activeSeconds: true, pagesSeen: true, completedAt: true, markedById: true },
    }),
    db.courseQuizAttempt.findMany({
      where: { courseId, user: scopedStudentWhere(scope, { id: student.userId }) },
      orderBy: { startedAt: "desc" },
      select: { quizId: true, startedAt: true, submittedAt: true, score: true, maxScore: true },
    }),
  ]);
  const items = new Map<string, StudentCourseItemDetail>();
  const progressOf = new Map(progress.map((p) => [p.itemId, p]));
  for (const t of course.topics) {
    for (const i of t.items) {
      const p = progressOf.get(i.id);
      items.set(i.id, {
        itemId: i.id,
        done: student.done.has(i.id),
        activeSeconds: i.material ? (p?.activeSeconds ?? 0) : null,
        pagesSeen: i.material ? (p?.pagesSeen.length ?? 0) : null,
        completedAt: p?.completedAt ?? null,
        markedByStaff: p?.completedAt != null && p.markedById !== null,
        attempts: i.quiz ? attempts.filter((a) => a.quizId === i.quiz?.id) : [],
        // Solved is the student's own work: a staff mark is not a solve.
        solved: i.problem ? student.solved.has(i.problem.id) : null,
      });
    }
  }
  return {
    course,
    student: { id: student.userId, collegeId: student.collegeId, name: student.name },
    enrolledAt: student.enrolledAt,
    standing: student,
    items,
  };
}

/** The gradebook row for one in-scope enrolled student. */
async function courseGradebookFor(scope: StudentScope, courseId: string, studentId: string, now: Date) {
  const book = await courseGradebook(scope, courseId, now, studentId);
  const student = book?.students.find((s) => s.userId === studentId);
  return book && student ? { course: book.course, student } : null;
}

export interface QuizEditorQuestion {
  readonly id: string;
  readonly stem: string;
  readonly options: readonly string[];
  readonly correctIndexes: readonly number[];
  readonly points: number;
  readonly explanation: string;
  /** Of in-scope submitted attempts that showed it: how many, and how many got it right. */
  readonly answered: number;
  readonly right: number;
}

export interface QuizEditor {
  readonly courseId: string;
  readonly courseTitle: string;
  readonly itemId: string;
  readonly title: string;
  readonly quiz: {
    readonly id: string;
    readonly mode: CourseQuizMode;
    readonly maxAttempts: number | null;
    readonly timeLimitMinutes: number | null;
    readonly passPercent: number;
    readonly revealAnswers: boolean;
    readonly shuffle: boolean;
  };
  readonly questions: readonly QuizEditorQuestion[];
  /** In-scope submitted attempts, and their average percent. */
  readonly submitted: number;
  readonly averagePercent: number | null;
  readonly passed: number;
}

/** A quiz's questions with their keys, and how in-scope students did on each. */
export async function getQuizEditor(scope: StudentScope, courseId: string, itemId: string): Promise<QuizEditor | null> {
  const item = await db.courseItem.findFirst({
    where: { id: itemId, courseId, kind: "QUIZ" },
    select: {
      id: true,
      title: true,
      course: { select: { id: true, title: true } },
      quiz: {
        select: {
          id: true,
          mode: true,
          maxAttempts: true,
          timeLimitMinutes: true,
          passPercent: true,
          revealAnswers: true,
          shuffle: true,
          questions: {
            orderBy: [{ position: "asc" }, { createdAt: "asc" }],
            select: { id: true, stem: true, options: true, correctIndexes: true, points: true, explanation: true },
          },
        },
      },
    },
  });
  if (!item?.quiz) return null;
  const attempts = await db.courseQuizAttempt.findMany({
    where: { quizId: item.quiz.id, submittedAt: { not: null }, user: scopedStudentWhere(scope) },
    select: { layout: true, answers: true, score: true, maxScore: true },
    take: 20_000,
  });
  const stats = new Map<string, { answered: number; right: number }>();
  let percentSum = 0;
  let percentCount = 0;
  let passed = 0;
  const keyOf = new Map(item.quiz.questions.map((q) => [q.id, q.correctIndexes]));
  for (const a of attempts) {
    const layout = parseQuizLayout(a.layout) ?? [];
    const answers = (typeof a.answers === "object" && a.answers !== null && !Array.isArray(a.answers) ? a.answers : {}) as Record<
      string,
      number[]
    >;
    for (const entry of layout) {
      const key = keyOf.get(entry.q);
      if (!key) continue;
      const s = stats.get(entry.q) ?? { answered: 0, right: 0 };
      s.answered += 1;
      if (answerCorrect(key, answers[entry.q])) s.right += 1;
      stats.set(entry.q, s);
    }
    if (a.maxScore && a.maxScore > 0 && a.score !== null) {
      const percent = (a.score / a.maxScore) * 100;
      percentSum += percent;
      percentCount += 1;
      if (percent >= item.quiz.passPercent) passed += 1;
    }
  }
  return {
    courseId: item.course.id,
    courseTitle: item.course.title,
    itemId: item.id,
    title: item.title,
    quiz: {
      id: item.quiz.id,
      mode: item.quiz.mode,
      maxAttempts: item.quiz.maxAttempts,
      timeLimitMinutes: item.quiz.timeLimitMinutes,
      passPercent: item.quiz.passPercent,
      revealAnswers: item.quiz.revealAnswers,
      shuffle: item.quiz.shuffle,
    },
    questions: item.quiz.questions.map((q) => ({ ...q, ...(stats.get(q.id) ?? { answered: 0, right: 0 }) })),
    submitted: attempts.length,
    averagePercent: percentCount === 0 ? null : Math.round((percentSum / percentCount) * 10) / 10,
    passed,
  };
}

/** Per item: how many in-scope enrolled students have done it (for the course editor). */
export function itemCompletionCounts(book: Gradebook): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of book.students) for (const id of s.done) out.set(id, (out.get(id) ?? 0) + 1);
  return out;
}


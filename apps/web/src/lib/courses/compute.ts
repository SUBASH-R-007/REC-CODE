import { courseGrade, courseScore, lockedTopics, topicReleased, type CourseGradeState } from "@recx/shared/courses";

/**
 * One student's standing in one course, from rows already read (December
 * 2026). Pure: the student pages read their own rows and the admin gradebook
 * reads its scoped rows, and both hand them here, so a student and their
 * admin always see the same numbers -- once staff have published the
 * course's grades. Until then a student is given neither (`asStudentSees`).
 *
 * What counts:
 *   - only topics that are released now (shown, and past their date): a
 *     topic a student cannot see is neither owed nor graded, and the same
 *     goes for an item hidden on its own;
 *   - completion: required items done, of required items;
 *   - an item is done when its material was completed, its quiz has a
 *     submitted attempt, or its problem is solved -- or when staff marked it
 *     done for the student;
 *   - the score: graded quizzes (best attempt) and coding problems, weighted
 *     by the course (courseScore in @recx/shared/courses). A staff mark
 *     completes an item and earns no score: only solving a problem does.
 */

export type CourseItemKind = "MATERIAL" | "QUIZ" | "PROBLEM";

export interface StructureItem {
  readonly id: string;
  readonly kind: CourseItemKind;
  readonly required: boolean;
  readonly hidden: boolean;
  readonly problemId: string | null;
  /** QUIZ only. */
  readonly quiz: { readonly mode: "GRADED" | "PRACTICE"; readonly maxScore: number } | null;
}

export interface StructureTopic {
  readonly id: string;
  readonly hidden: boolean;
  readonly releaseAt: Date | null;
  readonly items: readonly StructureItem[];
}

export interface CourseStructure {
  readonly sequential: boolean;
  readonly quizWeight: number;
  /** False: the course gives no letter grades. */
  readonly gradesEnabled: boolean;
  /** In course order. */
  readonly topics: readonly StructureTopic[];
}

export interface StudentRows {
  /** Items with a completed progress row: a material finished, or any item staff marked done. */
  readonly materialDone: ReadonlySet<string>;
  /** quiz itemId → best submitted fraction (0-1), and submitted count. */
  readonly quiz: ReadonlyMap<string, { readonly bestFraction: number | null; readonly submitted: number }>;
  /** problemIds solved. */
  readonly solved: ReadonlySet<string>;
}

export interface StudentStanding {
  readonly requiredDone: number;
  readonly requiredTotal: number;
  /** 0-100, or null when nothing is required yet. */
  readonly completion: number | null;
  readonly score: number | null;
  readonly grade: string | null;
  /** Items done (in released topics). */
  readonly done: ReadonlySet<string>;
  /** Released topics a sequential course keeps locked. */
  readonly locked: ReadonlySet<string>;
  /** Topics released now. */
  readonly released: ReadonlySet<string>;
}

export function itemDone(item: StructureItem, rows: StudentRows): boolean {
  if (rows.materialDone.has(item.id)) return true;
  switch (item.kind) {
    case "MATERIAL":
      return false;
    case "QUIZ":
      return (rows.quiz.get(item.id)?.submitted ?? 0) > 0;
    case "PROBLEM":
      return item.problemId !== null && rows.solved.has(item.problemId);
  }
}

export function standingOf(course: CourseStructure, rows: StudentRows, now: Date): StudentStanding {
  const done = new Set<string>();
  const released = new Set<string>();
  let requiredDone = 0;
  let requiredTotal = 0;
  const quizzes: Array<{ best: number | null; max: number }> = [];
  const problems: Array<{ solved: boolean }> = [];
  const order: Array<{ id: string; released: boolean; requiredLeft: number }> = [];

  for (const topic of course.topics) {
    const open = topicReleased(topic, now);
    let requiredLeft = 0;
    if (open) released.add(topic.id);
    for (const item of topic.items) {
      if (!open || item.hidden) continue;
      const ok = itemDone(item, rows);
      if (ok) done.add(item.id);
      if (item.required) {
        requiredTotal += 1;
        if (ok) requiredDone += 1;
        else requiredLeft += 1;
      }
      if (item.kind === "QUIZ" && item.quiz?.mode === "GRADED" && item.quiz.maxScore > 0) {
        const fraction = rows.quiz.get(item.id)?.bestFraction ?? null;
        quizzes.push({ best: fraction === null ? null : fraction * item.quiz.maxScore, max: item.quiz.maxScore });
      }
      if (item.kind === "PROBLEM") problems.push({ solved: item.problemId !== null && rows.solved.has(item.problemId) });
    }
    order.push({ id: topic.id, released: open, requiredLeft });
  }

  const score = courseScore({ quizWeight: course.quizWeight, quizzes, problems });
  return {
    requiredDone,
    requiredTotal,
    completion: requiredTotal > 0 ? Math.round((requiredDone / requiredTotal) * 1000) / 10 : null,
    score,
    grade: course.gradesEnabled ? courseGrade(score) : null,
    done,
    locked: lockedTopics(course.sequential, order),
    released,
  };
}

/**
 * A standing as the student may see it. While the grades are hidden the score
 * goes with the letter: the scale is on the page, so one gives the other away.
 */
export function asStudentSees(standing: StudentStanding, grades: CourseGradeState): StudentStanding {
  return grades === "HIDDEN" ? { ...standing, score: null, grade: null } : standing;
}

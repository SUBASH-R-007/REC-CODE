import "server-only";
import type { Prisma, ProblemVisibility, Role } from "@recx/db";
import { db } from "@/lib/db";
import { findLiveContestEntry } from "@/lib/contests/entry";
import { itemForViewer } from "@/lib/courses/student";

/**
 * Who may open a PUBLISHED problem (December 2026).
 *
 * An admin sets `Problem.visibility` per problem; it is PUBLIC unless they
 * change it, and it applies at once (read fresh, never through the problem
 * cache):
 *
 *   PUBLIC  everyone, as before.
 *   HIDDEN  no student. It leaves every list, search and pick, and the page,
 *           Run, Submit, help, drafts, notes and bookmarks refuse it until an
 *           admin shows it again.
 *   COURSE  a course-only problem: never listed, and opened only by a
 *           student enrolled in a published course with it in a topic that
 *           has opened.
 *
 * Two exceptions, both deliberate. Staff (ADMIN, SUPER_ADMIN) always may, so
 * an admin can check what they hid. And a student with a live contest entry
 * on the problem keeps it until that contest ends: a contest reaches a
 * problem through the same page and actions, and hiding one mid-contest must
 * not take it from the people competing on it. Assessments pin their own
 * version and never read this.
 */

export const PROBLEM_VISIBILITIES = ["PUBLIC", "HIDDEN", "COURSE"] as const satisfies readonly ProblemVisibility[];

/** What a student is told when a problem is not theirs to open: the same words as an unknown one. */
export const PROBLEM_UNAVAILABLE_MESSAGE = "That problem is not available.";

/**
 * A problem a student may find LISTED: published, live and public. Every list,
 * search, recommendation and pick uses this (or its SQL twin below), so a
 * hidden or course-only problem is never offered to anyone.
 */
export const LISTED_PROBLEM_WHERE = {
  status: "PUBLISHED",
  liveVersionId: { not: null },
  visibility: "PUBLIC",
} as const satisfies Prisma.ProblemWhereInput;

/** Roles that always may open a published problem, whatever its visibility. */
const STAFF: ReadonlySet<Role> = new Set<Role>(["ADMIN", "SUPER_ADMIN"]);

/**
 * True when an enrolled student reaches this problem through a published
 * course whose topic has opened (shown, and released if it has a date),
 * with the item itself not hidden --
 * and, in a course that opens its topics in order, is not still locked
 * behind an earlier topic's required work.
 */
export async function courseOpensProblem(
  user: { readonly id: string; readonly role: Role },
  problemId: string,
  now: Date,
): Promise<boolean> {
  const rows = await db.courseItem.findMany({
    where: {
      problemId,
      kind: "PROBLEM",
      hidden: false,
      course: { status: "PUBLISHED", enrollments: { some: { userId: user.id } } },
      topic: { hidden: false, OR: [{ releaseAt: null }, { releaseAt: { lte: now } }] },
    },
    select: { id: true, course: { select: { sequential: true } } },
    take: 20,
  });
  for (const row of rows) {
    if (!row.course.sequential) return true;
  }
  // Only sequential courses left: the full standing says whether the topic is unlocked.
  for (const row of rows) {
    const found = await itemForViewer(user, row.id, now);
    if (found && !found.locked) return true;
  }
  return false;
}

/** May this user open this problem now? Only the visibility rule: publication is checked by the caller. */
export async function mayOpenProblem(
  user: { readonly id: string; readonly role: Role },
  problem: { readonly id: string; readonly visibility: ProblemVisibility },
  now: Date = new Date(),
): Promise<boolean> {
  if (problem.visibility === "PUBLIC" || STAFF.has(user.role)) return true;
  if (problem.visibility === "COURSE" && (await courseOpensProblem(user, problem.id, now))) return true;
  return (await findLiveContestEntry(db, { userId: user.id, problemId: problem.id, now })) !== null;
}

/**
 * The same rule keyed by ids, for the places that only hold a user id (the
 * help chokepoint, drafts, activity). Reads the problem's visibility fresh,
 * and the user's role only when the problem is not public.
 */
export async function mayOpenProblemById(userId: string, problemId: string, now: Date = new Date()): Promise<boolean> {
  const problem = await db.problem.findUnique({ where: { id: problemId }, select: { id: true, visibility: true } });
  if (!problem) return false;
  if (problem.visibility === "PUBLIC") return true;
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, role: true } });
  if (!user) return false;
  return mayOpenProblem(user, problem, now);
}

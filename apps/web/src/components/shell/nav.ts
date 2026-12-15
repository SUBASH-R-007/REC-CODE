/**
 * The student shell's navigation model. Pure data + one matcher: no JSX, no
 * icons (the server-rendered sidebar maps `icon` keys to lucide components,
 * so no icon code ships to the browser for navigation).
 *
 * Only implemented routes appear here: add the entry in the same change
 * that adds the page. A group with no items is not rendered, and
 * test/shell-nav.test.ts fails if any href here has no page.tsx — the shell
 * never shows a dead link.
 *
 * A super-admin may hide some sections from students (/super/settings/tabs,
 * registry in @recx/shared/student-tabs). The shell passes the hidden route
 * prefixes to the helpers at the bottom; an empty list changes nothing.
 */

import { hrefUnder } from "@recx/shared/student-tabs";

export type NavIconKey =
  | "dashboard"
  | "problems"
  | "sheets"
  | "learn"
  | "courses"
  | "revision"
  | "contests"
  | "assessments"
  | "aptitude"
  | "placement"
  | "interviews"
  | "mock"
  | "written"
  | "leaderboard"
  | "profile"
  | "bookmarks"
  | "notes"
  | "notifications"
  | "leave"
  | "help"
  | "judge"
  | "accessibility";

export interface ShellNavItem {
  href: string;
  label: string;
  icon: NavIconKey;
  /** "prefix" also marks nested routes (/problems/two-sum → Problems). */
  match: "exact" | "prefix";
  /** One line for the command palette. */
  description: string;
}

export interface ShellNavGroup {
  id: "practice" | "compete" | "assess" | "me";
  label: string;
  items: readonly ShellNavItem[];
}

const item = (
  href: string,
  label: string,
  icon: NavIconKey,
  description: string,
  match: ShellNavItem["match"] = "prefix",
): ShellNavItem => Object.freeze({ href, label, icon, match, description });

export const DASHBOARD_ITEM = item("/dashboard", "Dashboard", "dashboard", "Your next step, streak and weekly goal", "exact");

const PROBLEMS = item("/problems", "Problems", "problems", "Browse and solve practice problems");
const SHEETS = item("/sheets", "Sheets", "sheets", "Curated problem sheets for placements");
const LEARN = item("/learn", "Learn", "learn", "Guided topic tracks");
// December 2026. In PRACTICE beside Sheets and Learn: a course is the same
// kind of guided work, chosen for the student by their department.
const COURSES = item("/courses", "Courses", "courses", "Courses your department enrolled you in");
// Phase 12c. In PRACTICE rather than ME, because revising is practice — and
// a student who has to go looking for it under their own profile will not.
const REVISION = item("/revision", "Revision", "revision", "Solved problems, due for another go");
const CONTESTS = item("/contests", "Contests", "contests", "Timed rounds, standings and your rating");
const LEADERBOARD = item("/leaderboard", "Leaderboard", "leaderboard", "Weekly, monthly and all-time XP rankings");
const PROFILE = item("/profile", "Profile", "profile", "Your progress, badges and settings");
const BOOKMARKS = item("/bookmarks", "Bookmarks", "bookmarks", "Problems you saved for later");
const NOTES = item("/notes", "Notes", "notes", "Your private Markdown notes");
const NOTIFICATIONS = item("/notifications", "Notifications", "notifications", "Badges, streaks and announcements");
const LEAVE = item(
  "/account/leave",
  "Excused days",
  "leave",
  "Ask for days you were ill or away to be excused",
);

export const NAV_GROUPS: readonly ShellNavGroup[] = Object.freeze([
  { id: "practice", label: "Practice", items: Object.freeze([PROBLEMS, REVISION, SHEETS, LEARN, COURSES]) },
  { id: "compete", label: "Compete", items: Object.freeze([CONTESTS, LEADERBOARD]) },
  /**
   * ASSESS.
   *
   * This group used to leave assessments out, and said why: "a proctored
   * exam is something a student is sent to at a time, not something they
   * browse to". That was right while a sitting was all there was — the
   * readiness link arrives by announcement and the clock decides when.
   *
   * Phase 12y changed the facts. A paper now has a RESULT a student comes
   * back for, days later, once their department releases it; and the list
   * at /assessments is also where they see what is coming and how many
   * attempts they have left. Reachable only by typing the URL is not
   * reachable (reported from use: "there is no assessment tab side bar for
   * quick access"). It leads the group because a scheduled exam outranks
   * everything else in it.
   */
  {
    id: "assess",
    label: "Assess",
    items: Object.freeze([
      item(
        "/assessments",
        "Assessments",
        "assessments",
        "Tests your department has set, and your results",
      ),
      item(
        "/aptitude",
        "Aptitude",
        "aptitude",
        "Quantitative, logical and verbal practice, and full mocks",
      ),
      // Phase 9c. In ASSESS rather than ME, because readiness is a measure
      // of preparation and belongs beside the things that measure it — and
      // because a student looking for "am I ready" does not look under
      // their own profile for it.
      // Phase 12h. First in ASSESS: a mock is the one thing on this page a
      // student does WITH somebody, and a booking has a time on it.
      item(
        "/mock-interviews",
        "Mock interviews",
        "mock",
        "Book half an hour with a TA",
      ),
      // Phase 12e. Beside Readiness, because both answer "what should I do
      // before the drive" — and this one answers it with what companies
      // actually asked rather than with a score.
      item(
        "/interviews",
        "Interviews",
        "interviews",
        "What companies actually asked",
      ),
      // Phase 12i. After Interviews and before Readiness: the archive says
      // which rounds companies run, and this is where a student practises
      // the one that has no program in it.
      item(
        "/written",
        "Written",
        "written",
        "Design and written questions, marked by a TA",
      ),
      item(
        "/placement",
        "Readiness",
        "placement",
        "Your placement preparation, and what to do next",
      ),
    ]),
  },
  { id: "me", label: "Me", items: Object.freeze([PROFILE, BOOKMARKS, NOTES, NOTIFICATIONS, LEAVE]) },
]);

/** The five-item bottom bar below 1024 px. */
export const MOBILE_NAV: readonly ShellNavItem[] = Object.freeze([DASHBOARD_ITEM, PROBLEMS, SHEETS, LEADERBOARD, PROFILE]);

/**
 * Footer links of the sidebar (and palette commands). Only the help page:
 * /judge is linked from the help page and the workspace's time-limit note,
 * and /accessibility from the account menu.
 */
export const SECONDARY_NAV: readonly ShellNavItem[] = Object.freeze([
  item("/help", "How judging works", "help", "Verdicts, compare modes, time limits and hints"),
]);

/** Groups that have at least one item — the only ones the shell renders. */
export function visibleGroups(groups: readonly ShellNavGroup[] = NAV_GROUPS): ShellNavGroup[] {
  return groups.filter((group) => group.items.length > 0);
}

/** Every distinct navigation destination (sidebar, bottom bar, footer). */
export function allNavItems(): ShellNavItem[] {
  const seen = new Map<string, ShellNavItem>();
  for (const entry of [DASHBOARD_ITEM, ...NAV_GROUPS.flatMap((g) => g.items), ...MOBILE_NAV, ...SECONDARY_NAV]) {
    if (!seen.has(entry.href)) seen.set(entry.href, entry);
  }
  return [...seen.values()];
}

/** Does `pathname` belong to this nav entry (for aria-current)? */
export function isNavActive(pathname: string | null, entry: Pick<ShellNavItem, "href" | "match">): boolean {
  if (!pathname) return false;
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (path === entry.href) return true;
  return entry.match === "prefix" && path.startsWith(`${entry.href}/`);
}

/** Is `href` inside one of the hidden route prefixes? */
export function isHiddenHref(href: string, hiddenPrefixes: readonly string[]): boolean {
  return hiddenPrefixes.some((prefix) => hrefUnder(href, prefix));
}

/** The navigation a viewer sees once hidden sections are taken out (empty groups dropped). */
export function navFor(hiddenPrefixes: readonly string[] = []): {
  groups: ShellNavGroup[];
  mobile: ShellNavItem[];
  all: ShellNavItem[];
} {
  const keep = (entry: ShellNavItem) => !isHiddenHref(entry.href, hiddenPrefixes);
  return {
    groups: visibleGroups(NAV_GROUPS.map((group) => ({ ...group, items: group.items.filter(keep) }))),
    mobile: MOBILE_NAV.filter(keep),
    all: allNavItems().filter(keep),
  };
}

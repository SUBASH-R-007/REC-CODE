import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { Role, User } from "@recx/db";
import { SECOND_FACTOR_PATHS } from "@recx/shared";
import { getCurrentUser, type ImpersonationContext } from "@/lib/auth/session";
import { mustEnrolSecondFactor } from "@/lib/auth/second-factor";
import { loginPathFor } from "@/lib/auth/return-path";
import { forwardedPath } from "@/lib/exam/request-url";
import {
  ForbiddenError,
  ImpersonationReadOnlyError,
  InitialPasswordRequiredError,
  SecondFactorRequiredError,
  UnauthorizedError,
} from "@/lib/errors";

/**
 * The one guards module. RBAC is enforced server-side in every page guard and
 * every action — never by hiding a nav link.
 *
 *   Pages:   requireUser(), requirePageRole(...roles), requireSuperAdminPage()
 *   Actions: requireActionUser(), requireActionRole(...roles), requireSuperAdmin()
 *   Phase 9: requirePlacementPage/Action(), requireMentorPage/Action()
 */

export function homeForRole(role: Role): string {
  switch (role) {
    case "SUPER_ADMIN":
    case "ADMIN":
      return "/admin";
    // Phase 9d. A mentor's home is their mentee list: the role exists to
    // have a conversation with a named student, and the list is the only
    // place that names them.
    case "TA_MENTOR":
      return "/mentor";
    case "PLACEMENT_OFFICER":
    case "STUDENT":
    default:
      // The placement cell's own home arrives with the cohort dashboard in
      // Phase 9e; until that page exists, sending an officer to it would be
      // a redirect into a 404.
      return "/dashboard";
  }
}

/**
 * Where an account that still holds its admin-set initial password is sent,
 * and the only authenticated page it may reach (Phase 11f).
 */
export const INITIAL_PASSWORD_PATH = "/account/new-password";

/**
 * The sign-in page for a signed-out request. It carries the page asked for
 * only when that is an assessment's readiness page (lib/auth/return-path.ts),
 * which is where Safe Exam Browser opens a kiosk paper with no cookies. The
 * path comes from the middleware's header (always overwritten there, never
 * the client's), so every guard in the tree, layout or page, agrees on it.
 */
async function signInPath(): Promise<string> {
  try {
    return loginPathFor(forwardedPath(await headers()));
  } catch {
    return "/login";
  }
}

/** Page guard: redirects to /login when unauthenticated. */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect(await signInPath());
  /**
   * An initial password is good for one sign-in and nothing else. A
   * department may hand the same one to a whole batch, so every page in the
   * product bounces here until the holder has replaced it — the flag is the
   * gate, not the login page, because a session minted with that password
   * would otherwise outlive the sign-in.
   */
  if (user.mustChangePassword) redirect(INITIAL_PASSWORD_PATH);
  return user;
}

/**
 * Page guard for the enrolment page -- the third guard that admits an
 * account `requireUser` would bounce, and the second that exists only
 * because of a bounce. It admits any signed-in account, because an admin who
 * has already enrolled may still come here to see the state or to replace
 * their recovery codes; what it does NOT do is call `requireUser`, which
 * would send a required-but-unenrolled admin here in a loop.
 */
export async function requireUserEnrollingSecondFactor(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect(INITIAL_PASSWORD_PATH);
  if (user.impersonation) throw new ImpersonationReadOnlyError();
  return user;
}

/** The action half of the pair, throwing where the page guard navigates. */
export async function requireActionUserEnrollingSecondFactor(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (user.mustChangePassword) throw new UnauthorizedError();
  if (user.impersonation) throw new ImpersonationReadOnlyError();
  return user;
}

/**
 * Page guard for the set-your-own-password page, and one of the two guards
 * that admit an account still holding its initial password. Deliberately a
 * separate function rather than a flag on `requireUser`: a page cannot opt
 * out of the bounce by accident, only by naming this.
 */
export async function requireUserSettingInitialPassword(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Never somebody else's password form; the view starts at the target's home.
  if (user.impersonation) redirect(homeForRole(user.role));
  return user;
}

/**
 * The action half of the pair, and the only action guard that admits such an
 * account. It throws where the page guard redirects, because that is the
 * difference between the two halves everywhere else in this module — an
 * action answers its caller, it does not navigate them.
 */
export async function requireActionUserSettingInitialPassword(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (user.impersonation) throw new ImpersonationReadOnlyError();
  return user;
}

/** Page guard: redirects to the user's own home when the role doesn't match. */
export async function requirePageRole(...roles: Role[]): Promise<User> {
  const user = await requireUser();
  if (!roles.includes(user.role)) redirect(homeForRole(user.role));
  /**
   * Phase 16j. An ADMIN or SUPER_ADMIN the policy requires a second factor
   * of, who has not set one up, reaches exactly one page until they do --
   * the same shape as the initial-password bounce in `requireUser`, and for
   * the same reason: the gate is the account's state, so a session that
   * predates the policy being switched on is caught too.
   *
   * AFTER the role check, and that order is the point. A guard that read
   * the database before deciding the role would touch it for a caller it
   * was about to send away, which `apps/web/test/capability-matrix.test.ts`
   * refuses -- and which would be a query on every bounce. It costs nothing
   * for the other three roles either way: `mustEnrolSecondFactor` checks
   * the role before it touches the database.
   *
   * It is HERE and not in `requireUser` because the surfaces ROADMAP §3.1
   * names -- impersonation, the roster import commit, result release, the
   * placement export, the AI provider settings, the judge node controls --
   * are all behind a role, and `/dashboard` and `/profile` are not among
   * them. The action half below is the one that matters most: an admin who
   * never loads a page can still call an action.
   */
  if (await mustEnrolSecondFactor(user)) redirect(SECOND_FACTOR_PATHS.enrol);
  return user;
}

/** Page guard for the /super tree. */
export async function requireSuperAdminPage(): Promise<User> {
  return requirePageRole("SUPER_ADMIN");
}

/**
 * Action / route-handler guard: throws instead of redirecting. While a
 * SUPER_ADMIN views as another user (read-only impersonation) it refuses
 * every mutation — requireActionRole and requireSuperAdmin go through here,
 * so no action can write as the target, or as the super-admin, until the
 * impersonation ends.
 */
export async function requireActionUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (user.impersonation) throw new ImpersonationReadOnlyError();
  // Same rule as requireUser, and for the same reason: a session minted with
  // an initial password may do nothing but replace it (and sign out, which
  // reads the session directly rather than going through a guard).
  if (user.mustChangePassword) throw new InitialPasswordRequiredError();
  return user;
}

/**
 * The one guard that passes DURING an impersonation: ending it
 * (server/actions/super-impersonate.ts#endImpersonation). Returns the
 * super-admin's own id, never the target's.
 */
export async function requireImpersonator(): Promise<{ actorId: string; impersonation: ImpersonationContext }> {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (!user.impersonation) throw new ForbiddenError("You are not viewing as another user.");
  return { actorId: user.impersonation.impersonator.id, impersonation: user.impersonation };
}

export async function requireActionRole(...roles: Role[]): Promise<User> {
  const user = await requireActionUser();
  if (!roles.includes(user.role)) throw new ForbiddenError();
  // Phase 16j, the half that matters: every staff action funnels through
  // here, and an admin who never loads a page can still call one.
  if (await mustEnrolSecondFactor(user)) throw new SecondFactorRequiredError();
  return user;
}

/** Guard for every SUPER_ADMIN-exclusive capability (see src/lib/auth/capabilities.ts). */
export async function requireSuperAdmin(): Promise<User> {
  return requireActionRole("SUPER_ADMIN");
}

/**
 * Each of the four composite guards below AWAITS its base guard and returns
 * the result, rather than `return requireActionRole(...)`. Not style: the
 * guard analyser in tests/repo/action-guards.test.ts reads a composite's
 * first statement to prove it delegates to a base guard — which is what
 * makes delegating safe, since the signed-in check and the impersonation
 * refusal live in the base. A tail call with no await is invisible to it.
 */

/**
 * The placement cell (Phase 9d).
 *
 * PLACEMENT_OFFICER and SUPER_ADMIN, and deliberately NOT ADMIN: an
 * `AdminScope` is a department-and-batch slice, and the cohort dashboard is a
 * whole-college instrument. Giving every scoped admin the college-wide
 * readiness distribution would quietly undo the scope.
 *
 * The officer role gains no authoring, no moderation, no role change and no
 * account-status power. SPEC §4's reasoning, carried across: the three roles
 * the college asked for would have handed every placement officer
 * problem-deletion and role-change power, and five roles with clean
 * boundaries is barely more work and far safer.
 */
export async function requirePlacementPage(): Promise<User> {
  const user = await requirePageRole("PLACEMENT_OFFICER", "SUPER_ADMIN");
  return user;
}

export async function requirePlacementAction(): Promise<User> {
  const user = await requireActionRole("PLACEMENT_OFFICER", "SUPER_ADMIN");
  return user;
}

/**
 * The mentor of record (Phase 9d).
 *
 * TA_MENTOR, ADMIN and SUPER_ADMIN. ADMIN is here because a department
 * admin is already trusted with that department's students and is often the
 * person who ends up having the conversation; the per-mentee check in
 * lib/auth/mentor-scope.ts is what actually limits what any of them can
 * read, and it fails closed — no active assignment, no students.
 *
 * PLACEMENT_OFFICER is NOT here. The at-risk list exists to route a student
 * away from the analytics surface and towards somebody who teaches them, so
 * the person it routes to must not be the one reading the dashboard. The
 * database refuses an officer as mentor as well
 * (`MentorAssignment_mentor_is_not_student_or_officer`).
 */
export async function requireMentorPage(): Promise<User> {
  const user = await requirePageRole("TA_MENTOR", "ADMIN", "SUPER_ADMIN");
  return user;
}

export async function requireMentorAction(): Promise<User> {
  const user = await requireActionRole("TA_MENTOR", "ADMIN", "SUPER_ADMIN");
  return user;
}

export function isStaff(role: Role): boolean {
  return role === "ADMIN" || role === "SUPER_ADMIN";
}

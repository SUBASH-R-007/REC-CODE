import type { PrivilegedOperationKind, Role } from "@recx/db";

/**
 * The role × capability map for the WHOLE app, as data. Pure module: no
 * `server-only`, no runtime imports (only types from @recx/db), so tests and
 * tests/repo can read it. The guards themselves live in lib/auth/guards.ts
 * and lib/auth/scope.ts; this file says which guarded server action, route
 * handler and page belongs to which capability, and tests prove it:
 *
 *   - apps/web/test/capabilities.test.ts (static, TypeScript compiler API):
 *     every export of every "use server" file is in exactly one capability
 *     or list; the roles each action's, route's and page's REAL guard admits
 *     (parsed from the guard modules' source) equal the roles its capability
 *     declares; every /admin and /super page and every admin, super and
 *     mutating API route is bound; docs/SECURITY.md carries the table below.
 *   - apps/web/test/capability-matrix.test.ts (runtime, real guards): every
 *     role, plus signed out, calls every bound action, route and page; only
 *     roles that hold the capability get past the guard, a denied one is
 *     refused before any database access, audit or enqueue, and an
 *     impersonating SUPER_ADMIN gets the read-only refusal.
 *
 * Five tiers of capability:
 *   - SUPER_ADMIN_CAPABILITIES: the spec's twelve, SUPER_ADMIN only;
 *   - STAFF_CAPABILITIES: ADMIN and SUPER_ADMIN (requireActionRole /
 *     requireAdminScopeAction; pages requireAdminScopePage / requirePageRole);
 *   - PLACEMENT_CAPABILITIES: PLACEMENT_OFFICER and SUPER_ADMIN
 *     (requirePlacementPage / requirePlacementAction). Cohort analytics and
 *     nothing else — no authoring, moderation, role change or account
 *     status, and no route to a student's private work;
 *   - MENTOR_CAPABILITIES: TA_MENTOR, ADMIN and SUPER_ADMIN
 *     (requireMentorPage / requireMentorAction), limited per student by
 *     lib/auth/mentor-scope.ts, which fails closed;
 *   - SELF_SERVICE_CAPABILITIES: any signed-in user (requireActionUser),
 *     always acting on their own rows.
 * Plus four lists that are not capabilities: SUPER_ADMIN_SUPPORTING_ACTIONS
 * (super-only, not one of the twelve), SUPER_ADMIN_SUPPORTING_PAGES,
 * IMPERSONATOR_ACTIONS (ending an impersonation) and PUBLIC_ACTIONS /
 * PUBLIC_ROUTES (sign-in and sign-out).
 *
 * An ActionRef is "<file in src/server/actions without .ts>#<export>"; a
 * RouteRef and a PageRef are paths under src/.
 */

export const ROLES = ["STUDENT", "TA_MENTOR", "ADMIN", "PLACEMENT_OFFICER", "SUPER_ADMIN"] as const satisfies readonly Role[];

export type ActionRef = `${string}#${string}`;
export type RouteRef = `app/${string}/route.ts#${"GET" | "POST"}`;
export type PageRef = `app/${string}/page.tsx`;

export interface Capability<K extends string = string> {
  readonly key: K;
  readonly label: string;
  readonly roles: readonly Role[];
  readonly actions: readonly ActionRef[];
  readonly routes?: readonly RouteRef[];
  readonly pages?: readonly PageRef[];
  readonly privileged?: readonly PrivilegedOperationKind[];
  /** Declared now, wired in a later phase: no actions until then (a test fails once `models` exist). */
  readonly arrives?: { readonly phase: 5 | 6 | 8 | 11; readonly models: readonly string[] };
}

export const SUPER_ADMIN_CAPABILITY_KEYS = [
  "roles.manage",
  "settings.write",
  "accounts.status",
  "problems.lifecycle",
  "ratings.manage",
  "integrity.overturn",
  "audit.readFull",
  "users.impersonate",
  "judge.rotateKeys",
  "pii.export",
  "calendar.manage",
  "xp.void",
] as const;
export type SuperAdminCapabilityKey = (typeof SUPER_ADMIN_CAPABILITY_KEYS)[number];

const SUPER_ONLY: readonly Role[] = Object.freeze(["SUPER_ADMIN"] as const);
const STAFF: readonly Role[] = Object.freeze(["ADMIN", "SUPER_ADMIN"] as const);
/**
 * Phase 9d. The placement cell, and deliberately NOT ADMIN: an AdminScope is
 * a department-and-batch slice and the cohort dashboard is a whole-college
 * instrument, so admitting every scoped admin would quietly undo the scope.
 */
const PLACEMENT: readonly Role[] = Object.freeze(["PLACEMENT_OFFICER", "SUPER_ADMIN"] as const);
/**
 * Phase 9d. The mentor of record. ADMIN is here because a department admin
 * is already trusted with that department's students and is often the person
 * who has the conversation; the per-mentee check in lib/auth/mentor-scope.ts
 * is what limits what any of them can read, and it fails closed.
 *
 * PLACEMENT_OFFICER is NOT here, and that is the point of the whole
 * arrangement: the at-risk list routes a student AWAY from the analytics
 * surface, so the person it routes to must not be the one reading it.
 */
const MENTOR: readonly Role[] = Object.freeze(["TA_MENTOR", "ADMIN", "SUPER_ADMIN"] as const);
const EVERY_SIGNED_IN_ROLE: readonly Role[] = Object.freeze([...ROLES]);

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value as Record<string, unknown>)) deepFreeze(inner);
  }
  return value;
}

/**
 * THE twelve SUPER_ADMIN-exclusive capabilities (spec, Phase 4). Every action
 * listed here calls requireSuperAdmin() as the first statement of its
 * runAction body.
 */
export const SUPER_ADMIN_CAPABILITIES: readonly Capability<SuperAdminCapabilityKey>[] = deepFreeze([
  {
    key: "roles.manage",
    label: "Manage roles and admin scopes",
    roles: SUPER_ONLY,
    actions: ["super-roles#setUserRole", "super-roles#grantAdminScope", "super-roles#revokeAdminScope"],
    pages: ["app/super/roles/page.tsx"],
  },
  {
    key: "settings.write",
    label: "Write platform settings",
    roles: SUPER_ONLY,
    actions: [
      "xp-settings#updateXpRules",
      "super-settings#setLegalHold",
      // Phase 13d: the college-wide Safe Exam Browser pair, which a hall
      // with no keys of its own falls back to.
      "super-settings#setConsentContact",
      "super-settings#setCollegeSebKeys",
      // Phase 14f: the lowest REC Exam Browser version this deployment
      // accepts. The emergency lever that cuts off a known-bad build
      // without a redeploy -- and, set wrongly, the one that locks a hall
      // out of its exam.
      "super-settings#setExamBrowserVersionFloor",
      // Phase 14i: whether /exam-browser hands out the installer. A switch
      // over the download rather than over the link -- the route reads it
      // on every request, so turning it off takes the file away from
      // anybody who kept the URL.
      "super-settings#setExamBrowserDownloads",
      // Phase 16j: whether ADMIN and SUPER_ADMIN must hold a second
      // factor. SECURITY, and refused outright when the deployment has no
      // encryption key -- turning it on without one would send every
      // admin, the one who turned it on included, to a page that cannot
      // mint a secret.
      "super-settings#setSecondFactorPolicy",
      // Trial-run request: the wrong-password lock, on by default. Off
      // keeps the per-address flood guard; SECURITY-audited both ways.
      "super-settings#setLoginLockout",
      // December 2026: password, Google or both. SECURITY-audited.
      "super-settings#setSignInMethod",
      "super-flags#setFeatureFlag",
      "super-branding#saveBrandTheme",
      // Phase 8b. The inactivity thresholds are settings, not constants —
      // SPEC §5 requires them to be tunable without a deploy. The one that
      // can end in a lockout, setAutoDisableEnabled, audits at SECURITY.
      "super-inactivity#saveInactivityPolicy",
      "super-inactivity#activateInactivityPolicy",
      "super-inactivity#setAutoDisableEnabled",
      // Phase 12w. Whether the nightly job acts on a policy or only reports
      // on it. Audited at SECURITY for the same reason: it is the switch
      // that lets a job move an account with nobody in the room.
      "super-inactivity#setEnforceEnabled",
      // Trial-run request: every live policy's enforcement as one switch.
      "super-inactivity#setInactivityRulesEnabled",
      // Phase 12b. The AI helper's kill switch and its model choice. Audited
      // at SECURITY, because turning it on starts sending students' draft
      // code to a third party.
      "super-ai#updateAiHelper",
      // Phase 15g. "Does this model answer?" — the same capability, because
      // it reaches the same third party with the same key, and the same
      // person decides. It carries no student's work: the question it asks
      // is a constant, and tests/repo/ai-helper-posture.test.ts holds it to
      // that.
      "super-ai#testAiModel",
      // Which sections (tabs) students can see. SENSITIVE-audited with the
      // hidden list before and after.
      "super-student-tabs#setStudentTabs",
    ],
    pages: [
      "app/super/settings/policy/page.tsx",
      "app/super/flags/page.tsx",
      "app/super/settings/branding/page.tsx",
      "app/super/settings/inactivity/page.tsx",
      // The short address, redirecting to the page above.
      "app/super/inactivity/page.tsx",
      "app/super/settings/ai/page.tsx",
      "app/super/settings/tabs/page.tsx",
    ],
  },
  {
    key: "accounts.status",
    label: "Disable, archive or restore accounts; bulk status changes over 25 accounts",
    roles: SUPER_ONLY,
    actions: ["super-users#setAccountStatus", "super-users#bulkSetAccountStatus", "super-users#requestBulkStatusChange"],
    pages: ["app/super/users/page.tsx"],
    privileged: ["BULK_STATUS_CHANGE"],
  },
  {
    key: "problems.lifecycle",
    label: "Retire a published problem, delete a version, global rejudge",
    roles: SUPER_ONLY,
    actions: [
      "super-problems#retireProblem",
      // December 2026: the ticked problems on /admin/problems, one by one.
      "super-problems#bulkRetireProblems",
      "super-problems#requestProblemDeletion",
      "super-problems#requestVersionDeletion",
      "super-judge#requestGlobalRejudge",
      // Phase 7d: publishing an aptitude question is the act that makes a
      // cohort scorable on it, which is the class of act this capability
      // already holds.
      "super-aptitude#publishAptitudeQuestion",
      // December 2026: "Publish without review" for a whole import.
      "super-aptitude#publishAptitudeImportWithoutReview",
      // ...and for the questions ticked on the bank list.
      "super-aptitude#publishSelectedAptitudeQuestions",
    ],
    privileged: ["PROBLEM_DELETE", "VERSION_DELETE", "GLOBAL_REJUDGE"],
  },
  {
    key: "ratings.manage",
    label: "Release, recompute or override ratings",
    roles: SUPER_ONLY,
    actions: ["super-ratings#releaseContestRating"],
  },
  {
    key: "integrity.overturn",
    label: "Overturn an integrity decision",
    // Wired in Phase 6e, when IntegrityFlag arrived. Only ever overturns: a
    // super-admin may not uphold harder than the reviewers already could.
    roles: SUPER_ONLY,
    actions: ["super-integrity#overturnIntegrityDecision"],
    pages: ["app/super/integrity/page.tsx"],
  },
  {
    key: "audit.readFull",
    label: "Read the full audit log",
    roles: SUPER_ONLY,
    actions: ["super-audit#verifyAuditChainDay"],
    pages: ["app/super/audit/page.tsx"],
  },
  {
    key: "users.impersonate",
    label: "Impersonate a user (read-only, 15 minutes)",
    roles: SUPER_ONLY,
    actions: ["super-impersonate#startImpersonation"],
    pages: ["app/super/impersonate/page.tsx"],
  },
  {
    key: "judge.rotateKeys",
    label: "Rotate judge node keys",
    roles: SUPER_ONLY,
    actions: ["super-judge#rotateJudgeNodeToken"],
    pages: ["app/super/settings/judge/page.tsx"],
  },
  {
    key: "pii.export",
    label: "Full PII export",
    roles: SUPER_ONLY,
    actions: ["super-data#requestPiiExport"],
    routes: ["app/super/data/exports/[id]/route.ts#GET"],
    pages: ["app/super/data/page.tsx"],
    privileged: ["PII_EXPORT"],
  },
  {
    key: "calendar.manage",
    label: "Edit the academic calendar and approve MEDICAL leave",
    roles: SUPER_ONLY,
    /**
     * Wired in Phase 8a, in the same slice its two models appear — the
     * capability test fails the moment CalendarDay and LeaveException exist
     * with an empty action list, which is the right way round: a model that
     * can be written by nobody-knows-whom is the thing to refuse.
     *
     * These rows decide whether a student's fortnight away counts against
     * them, so the power to write them is the power to restrict an account at
     * one remove. That is why it is SUPER_ADMIN and not staff.
     */
    actions: [
      "super-calendar#upsertCalendarDay",
      "super-calendar#markCalendarRange",
      "super-calendar#decideLeaveException",
    ],
    pages: ["app/super/calendar/page.tsx"],
  },
  {
    key: "xp.void",
    label: "Void XP",
    roles: SUPER_ONLY,
    actions: ["super-xp#voidXpEvent"],
    pages: ["app/super/users/page.tsx"],
  },
] as const satisfies readonly Capability<SuperAdminCapabilityKey>[]);

/**
 * SUPER_ADMIN-only actions that are not one of the twelve. Each is still
 * guarded by requireSuperAdmin() first (same static test). Accommodation
 * approve/reject/revoke are super-only by the admin design, not by the
 * spec's list of twelve.
 */
export const SUPER_ADMIN_SUPPORTING_ACTIONS: readonly ActionRef[] = Object.freeze([
  "admin-judge#grantJudgeQuotaOverride",
  "admin-accommodations#approveAccommodation",
  "admin-accommodations#rejectAccommodation",
  "admin-accommodations#revokeAccommodation",
  "privileged#approvePrivilegedOperation",
  "privileged#selfApprovePrivilegedOperation",
  "privileged#rejectPrivilegedOperation",
  "privileged#cancelPrivilegedOperation",
  "super-data#requestSubmissionPurge",
  "super-branding#previewBrandTheme",
  "super-integrations#sendTestEmail",
] as const);

/**
 * /super pages that serve the supporting actions rather than one of the
 * twelve (the approvals dashboard, scheduler health, mail settings). Each
 * calls requireSuperAdminPage() itself.
 */
export const SUPER_ADMIN_SUPPORTING_PAGES: readonly PageRef[] = Object.freeze([
  "app/super/page.tsx",
  "app/super/jobs/page.tsx",
  /**
   * Phase 16l: the field-vitals read surface. Super-only and not one of the
   * twelve, because it is a READ of a histogram that holds no identity --
   * no user id, no session, and a cohort that is a batch year. It is here
   * rather than under a capability for the same reason /super/jobs is: it
   * grants nothing and changes nothing.
   */
  "app/super/vitals/page.tsx",
  "app/super/settings/integrations/page.tsx",
] as const);

/**
 * Staff capabilities: ADMIN and SUPER_ADMIN, as each guard says
 * (requireActionRole("ADMIN", "SUPER_ADMIN") or requireAdminScopeAction(),
 * pages requirePageRole("ADMIN", "SUPER_ADMIN") or requireAdminScopePage()).
 * What an ADMIN may see and change among students is further narrowed by
 * AdminScope (lib/auth/scope.ts), which is data, not role.
 */
export const STAFF_CAPABILITIES = deepFreeze([
  {
    /**
     * Phase 16j. Setting up a second factor on YOUR OWN admin account.
     *
     * Staff, not every signed-in role: `docs/ROADMAP.md` §3.1 scoped it to
     * ADMIN and SUPER_ADMIN, `SECOND_FACTOR_ROLES` is the one list that
     * says so, and a database trigger enforces the same thing on the row.
     * It is not a self-service capability for that reason -- those are the
     * ones every signed-in account has.
     *
     * There is deliberately no "remove somebody else's second factor"
     * action anywhere in the product: that would be a privileged operation
     * in the ordinary sense, and the recovery codes exist so that the usual
     * case -- a lost phone -- needs nobody else at all. A super-admin who
     * truly must can delete the row, which is a database operation with an
     * audit trail of its own.
     */
    key: "security.secondFactor",
    label: "Set up, replace or remove my own authenticator app",
    roles: STAFF,
    actions: [
      "second-factor#beginSecondFactorEnrolment",
      "second-factor#confirmSecondFactor",
      "second-factor#regenerateRecoveryCodes",
      "second-factor#removeSecondFactor",
    ],
  },
  {
    key: "integrity.review",
    label: "Review a flagged sitting and record a verdict",
    // College-level, not departmental: SPEC §5 needs two INDEPENDENT
    // reviewers at HIGH, and a department with one administrator could not
    // supply them (tests/repo/admin-scope.test.ts carries the reason).
    roles: ["ADMIN", "SUPER_ADMIN"],
    actions: ["integrity#recordVerdict", "integrity#decideAppeal"],
    pages: ["app/admin/integrity/page.tsx", "app/admin/integrity/[flagId]/page.tsx"],
  },
  {
    key: "exam.invigilate",
    label: "Invigilate a hall: message, grant time, record what you saw, end a sitting",
    // Every action here carries a written reason and an audit row, and
    // terminate takes a SECOND staff member (a CHECK, not a route).
    roles: ["ADMIN", "SUPER_ADMIN"],
    actions: [
      "invigilate#messageCandidate",
      "invigilate#grantExtraTime",
      /**
       * Phase 11b. The control docs/PROCTORING.md §4 rates highest is "a
       * physical invigilator in the room", and until now what they saw had
       * no way into the record a reviewer reads. It is context, never a
       * finding: INVIGILATOR_NOTE cannot raise a band.
       */
      "invigilate#recordObservation",
      "invigilate#requestTermination",
      "invigilate#confirmTermination",
    ],
    routes: ["app/api/admin/invigilate/[sessionId]/live/route.ts#GET"],
    pages: ["app/admin/invigilate/page.tsx", "app/admin/invigilate/[sessionId]/page.tsx"],
  },
  {
    key: "exam.device.enrol",
    label: "Enrol a student's exam device, in person",
    // SPEC §5: "supervised in-lab enrolment". A student who can enrol their
    // own device can enrol a friend's, which is the impersonation WebAuthn
    // is here to close.
    roles: ["ADMIN", "SUPER_ADMIN"],
    actions: ["exam-devices#revokeExamDevice"],
    routes: ["app/api/exam/device/enrol/route.ts#POST"],
    pages: ["app/admin/devices/page.tsx"],
  },
  {
    key: "judge.operate",
    label: "Operate the judge (drain nodes, rejudge one submission or one paper, toggle languages)",
    roles: STAFF,
    actions: [
      "admin-judge#setJudgeNodeStatus",
      "admin-judge#rejudgeSubmission",
      /**
       * Phase 13h.3: every program on one paper, reached from its results
       * page. Same authority as rejudging one of them — it is the same act
       * repeated, bounded to the reader's own students, to finished
       * sittings and to a cap, and audited as one row naming the paper.
       * The college-wide rejudge of a PROBLEM stays SUPER_ADMIN with two
       * people approving it.
       */
      "admin-judge#rejudgeAssessment",
      "admin-judge#setLanguageEnabled",
    ],
    pages: ["app/admin/judge/page.tsx"],
  },
  {
    key: "students.view",
    label: "View in-scope students, cohorts and reports",
    roles: STAFF,
    actions: [],
    pages: [
      "app/admin/page.tsx",
      "app/admin/students/page.tsx",
      "app/admin/students/[id]/page.tsx",
      "app/admin/cohorts/page.tsx",
      "app/admin/reports/page.tsx",
    ],
  },
  {
    /**
     * December 2026. Reading the code a student submitted, one submission at
     * a time. Scoped, and every read writes a SENSITIVE audit row naming the
     * student before the code is fetched (queries/admin-submissions.ts).
     */
    key: "submissions.read",
    label: "Browse in-scope students' submissions and read their submitted code (each read audited)",
    roles: STAFF,
    actions: [],
    pages: ["app/admin/submissions/page.tsx", "app/admin/submissions/[id]/page.tsx"],
  },
  {
    /**
     * Phase 8d. The review queue the inactivity sweep hands to a human, and
     * the two things a human can do with an item.
     *
     * Staff and scoped: an ADMIN acts only on students their AdminScope
     * covers. Clearing is a DE-ESCALATION only — there is no staff action
     * here that restricts anybody, because the sweep restricts from the
     * policy with evidence, and a staff member who wants somebody restricted
     * sooner changes the policy rather than reaching past it.
     *
     * `DISABLED` is refused to staff three times over: the pure
     * `canStaffClear()`, the action, and
     * `AccountStatusEvent_undisable_check`. The spec makes
     * DISABLED → ACTIVE super-admin only.
     */
    key: "inactivity.review",
    label: "Review and lift an inactivity restriction for an in-scope student",
    roles: STAFF,
    actions: ["admin-inactivity#clearRestriction", "admin-inactivity#dismissReviewItem"],
    pages: ["app/admin/inactivity/page.tsx"],
  },
  {
    /**
     * Named cohorts (December 2026): "a student is not restricted to a
     * single cohort". Groups staff name and fill from any classes, which an
     * assessment can then be set for. Staff, and scoped: members are added
     * and removed only within the actor's AdminScope, and a cohort holding
     * anybody outside it can be deleted only by somebody who covers them.
     */
    key: "cohorts.manage",
    label: "Make named cohorts and add or remove in-scope students",
    roles: STAFF,
    actions: [
      "admin-cohorts#createNamedCohort",
      "admin-cohorts#updateNamedCohort",
      "admin-cohorts#deleteNamedCohort",
      "admin-cohorts#addCohortMembers",
      "admin-cohorts#addClassToCohort",
      "admin-cohorts#addStudentToCohort",
      "admin-bulk#bulkAddToCohort",
      "admin-bulk#bulkRemoveFromCohort",
      "admin-cohorts#removeCohortMember",
    ],
    pages: ["app/admin/cohorts/page.tsx", "app/admin/cohorts/[id]/page.tsx", "app/admin/students/[id]/page.tsx"],
  },
  {
    key: "students.signOut",
    label: "Sign an in-scope student out everywhere",
    roles: STAFF,
    actions: ["admin-students#forceSignOutStudent", "admin-bulk#bulkSignOutStudents"],
    pages: ["app/admin/students/[id]/page.tsx"],
  },
  {
    /**
     * 2026-12-01: the way back in for a forgotten password, now that there
     * is no emailed link. The student must replace it at their next sign-in
     * (`mustChangePassword`), and every session of theirs ends.
     */
    key: "students.temporaryPassword",
    label: "Set a temporary password for an in-scope student",
    roles: STAFF,
    actions: ["admin-students#setStudentTemporaryPassword"],
    pages: ["app/admin/students/[id]/page.tsx"],
  },
  {
    /**
     * The roster, in both sizes. Phase 11a added one student at a time
     * (`/admin/students/new`) for the late admission and the transfer, and
     * it is the SAME capability rather than a new one because it is the
     * same act with the same rules: the add action validates, plans and
     * writes through the import's own code, and refuses anything that is
     * not a clean creation inside the admin's scope.
     */
    key: "roster.import",
    label: "Add students to the roster (one at a time, or a CSV preview and commit)",
    roles: STAFF,
    actions: [
      "admin-roster#previewRosterImport",
      "admin-roster#commitRosterImport",
      "admin-roster#discardRosterImport",
      "admin-roster#addStudent",
    ],
    pages: [
      "app/admin/students/import/page.tsx",
      "app/admin/students/import/[importId]/page.tsx",
      "app/admin/students/new/page.tsx",
    ],
  },
  {
    key: "plans.manage",
    label: "Create and edit study sheets and tracks",
    roles: STAFF,
    actions: [
      "admin-plans#createStudyPlan",
      "admin-plans#updateStudyPlan",
      "admin-plans#setStudyPlanPublished",
      "admin-plans#duplicateStudyPlan",
      "admin-bulk#bulkSetPlansPublished",
      "admin-plans#detachPlanFromSeed",
      "admin-plans#addPlanSection",
      "admin-plans#renamePlanSection",
      "admin-plans#movePlanSection",
      "admin-plans#deletePlanSection",
      "admin-plans#addPlanItems",
      "admin-plans#movePlanItem",
      "admin-plans#removePlanItem",
      // December 2026: who enrols students on a sheet, and staff enrolling
      // them. Each action limits students to the actor's AdminScope.
      "admin-plans#setStudyPlanEnrollmentMode",
      "admin-plans#enrollStudentsInPlan",
      "admin-bulk#bulkEnrollInPlan",
      "admin-plans#unenrollStudentFromPlan",
      // December 2026: hide a sheet's section from students, or show it.
      "admin-plans#setPlanSectionHidden",
    ],
    pages: [
      "app/admin/sheets/page.tsx",
      "app/admin/sheets/new/page.tsx",
      "app/admin/sheets/[id]/page.tsx",
      "app/admin/tracks/page.tsx",
      "app/admin/tracks/new/page.tsx",
      "app/admin/tracks/[id]/page.tsx",
    ],
  },
  {
    /**
     * December 2026. Courses: topics of learning material, quizzes and
     * coding problems that staff enrol students in. Enrolment, unenrolment,
     * the gradebook and its CSV limit students to the actor's AdminScope;
     * the course itself (its topics, files and questions) is shared content,
     * like a sheet.
     */
    key: "courses.manage",
    label: "Create and edit courses, enrol students in them, and see their gradebooks",
    roles: STAFF,
    actions: [
      "admin-courses#createCourse",
      "admin-courses#updateCourse",
      "admin-courses#setCourseStatus",
      "admin-courses#setCourseGradesPublished",
      "admin-courses#deleteCourse",
      "admin-courses#addCourseTopic",
      "admin-courses#updateCourseTopic",
      "admin-courses#setCourseTopicHidden",
      "admin-courses#moveCourseTopic",
      "admin-courses#deleteCourseTopic",
      "admin-courses#addCourseProblem",
      "admin-courses#addCourseQuiz",
      "admin-courses#updateCourseItem",
      "admin-courses#updateCourseQuiz",
      "admin-courses#updateCourseMaterial",
      "admin-courses#retryCourseMaterial",
      "admin-courses#moveCourseItem",
      "admin-courses#deleteCourseItem",
      "admin-courses#addCourseQuizQuestion",
      "admin-courses#updateCourseQuizQuestion",
      "admin-courses#deleteCourseQuizQuestion",
      "admin-courses#moveCourseQuizQuestion",
      "admin-courses#enrollStudentsInCourse",
      "admin-bulk#bulkEnrollInCourse",
      "admin-courses#unenrollStudentFromCourse",
      // December 2026: more control over one course, and many rows at once.
      "admin-course-tools#setCourseItemHidden",
      "admin-course-tools#setCourseItemRequired",
      "admin-course-tools#moveCourseItemToTopic",
      "admin-course-tools#bulkChangeCourseItems",
      "admin-course-tools#addCourseProblems",
      "admin-course-tools#duplicateCourse",
      "admin-course-tools#copyCourseTopic",
      "admin-course-tools#bulkSetCourseStatus",
      "admin-course-tools#bulkUnenrollFromCourse",
      "admin-course-tools#setCourseItemDone",
      "admin-course-tools#bulkMarkCourseItemDone",
      "admin-course-tools#resetCourseQuizAttempts",
    ],
    routes: [
      "app/api/admin/courses/materials/route.ts#POST",
      "app/api/admin/courses/[courseId]/gradebook/route.ts#GET",
    ],
    pages: [
      "app/admin/courses/page.tsx",
      "app/admin/courses/[id]/page.tsx",
      "app/admin/courses/[id]/students/page.tsx",
      "app/admin/courses/[id]/students/[userId]/page.tsx",
      "app/admin/courses/[id]/quizzes/[itemId]/page.tsx",
    ],
  },
  {
    key: "contests.manage",
    label: "Create contests and pin their problems",
    roles: STAFF,
    actions: [
      "admin-contests#createContest",
      "admin-contests#addContestProblem",
      "admin-contests#removeContestProblem",
      "admin-contests#publishContest",
      "admin-contests#updateContest",
      "admin-contests#duplicateContest",
      "admin-contests#deleteDraftContest",
      "admin-contests#closeContest",
      "admin-contests#setContestArchived",
      "admin-bulk#bulkPublishContests",
      "admin-bulk#bulkCloseContests",
      "admin-bulk#bulkSetContestsArchived",
    ],
    pages: [
      "app/admin/contests/page.tsx",
      "app/admin/contests/new/page.tsx",
      "app/admin/contests/[id]/page.tsx",
    ],
  },
  {
    /**
     * Phase 12a. Authoring the thing the Phase 6 engine runs. Separate from
     * `contests.manage` because the two differ in the way that matters: a
     * contest is practice with stakes and is watched by nothing, while an
     * assessment is always proctored and its result can be withheld from a
     * leaderboard pending a human's review.
     *
     * Staff, not super-admin only: a department runs its own tests. What an
     * ADMIN still cannot do is make one count towards placement without
     * running it lab-supervised — that rule lives in the schema and in a
     * database CHECK, not in this matrix.
     */
    key: "assessments.manage",
    label: "Create assessments, pin their questions and schedule their halls",
    roles: STAFF,
    actions: [
      "admin-assessments#createAssessment",
      "admin-assessments#addAssessmentProblem",
      "admin-assessments#removeAssessmentProblem",
      // Question pools: adding a problem at a taken number pools it
      // (addAssessmentProblem); this takes one out of a pool again.
      "admin-assessments#removeAssessmentProblemAlternative",
      // Phase 12r: the multiple-choice half of a paper, same authority.
      "admin-assessments#addAssessmentMcq",
      "admin-assessments#removeAssessmentMcq",
      "admin-assessments#scheduleExamSession",
      "admin-assessments#setAssessmentStatus",
      "admin-bulk#bulkSetAssessmentStatus",
      "admin-bulk#bulkSetAssessmentResults",
      // Phase 12y: releasing the marks to the candidates, and taking
      // them back. Audited at SENSITIVE in both directions.
      "admin-assessments#setAssessmentResultsPublished",
      // Phase 12z: the Safe Exam Browser keys a kiosk paper is verified
      // against. STAFF, because a hall's keys belong to whoever runs the
      // hall; the action itself keeps the college-wide pair to a
      // super-admin, since that one is every exam's default.
      "admin-assessments#setSebKeys",
      // Phase 13a: which languages the paper may be answered in. Staff,
      // and editable after publication -- the set is frozen into each
      // attempt at start, so an edit reaches only the next candidate.
      "admin-assessments#setAssessmentLanguages",
      // Phase 13c: narrowing one question to some of those languages.
      "admin-assessments#setQuestionLanguages",
      /**
       * Phase 13i: awarding a question to everyone, or withdrawing
       * it from the paper, after a cohort has answered it. Staff,
       * because it is the remedy for a question the department
       * itself set; always with a reason, audited at SENSITIVE,
       * and it moves marks that may already be released.
       */
      "admin-assessments#setQuestionModeration",
      /**
       * Phase 13l: setting the same paper again for another
       * section or year. Staff, and the same authority as
       * creating one -- which is what it does, from an existing
       * paper rather than from a form. The copy is a DRAFT, and
       * carries no hall, no SEB key and no moderation.
       */
      "admin-assessments#duplicateAssessment",
      /**
       * Trial-run fixes (December 2026). The proctor code a hall is
       * given; a paper's terms, editable until it is closed (the proctor
       * mode and placement flag only until it opens); and its questions,
       * editable until it opens -- a multiple-choice question in place,
       * a coding question's marks, and random sets ("n of these K").
       * Same authority as authoring the paper, every one audited at
       * SENSITIVE.
       */
      "admin-assessments#setAssessmentProctorCode",
      "admin-assessments#updateAssessmentTerms",
      "admin-assessments#updateAssessmentMcq",
      "admin-assessments#setQuestionPoints",
      "admin-assessments#makeRandomSet",
      "admin-assessments#splitRandomSet",
      /**
       * Named cohorts (December 2026): who sits a paper -- everybody, or
       * any mix of named cohorts and classes. Editable until it is closed,
       * like the terms; audited at SENSITIVE.
       */
      "admin-assessments#setAssessmentAudience",
    ],
    pages: [
      "app/admin/assessments/page.tsx",
      "app/admin/assessments/new/page.tsx",
      "app/admin/assessments/[id]/page.tsx",
      // Phase 12y: what the paper came to. Same authority as setting it —
      // a department that runs its own tests reads its own marks — and
      // scoped to the reader's own students like every staff read of a
      // candidate.
      "app/admin/assessments/[id]/results/page.tsx",
      // Phase 12y.4: everything recorded about one sitting. Signals, never
      // a band — the verdict lives on /admin/integrity.
      "app/admin/assessments/[id]/results/[attemptId]/page.tsx",
      /**
       * Phase 13h.1: the answer script — what the candidate was asked,
       * what they answered, and what it earned.
       *
       * Same authority as setting and marking the paper: a department
       * that runs its own tests reads its own candidates' answers, scoped
       * to the reader's own students. Only once the sitting is over, and
       * every open writes an AuditLog row at SENSITIVE naming the
       * candidate — it is the most revealing staff read in the product,
       * and the only admin code allowed near a submission's source. Since
       * the trial run it also shows a live sitting's code as it is
       * written, under the same audit row.
       */
      "app/admin/assessments/[id]/results/[attemptId]/script/page.tsx",
    ],
    // The marks as a CSV, scoped to the reader's own students and audited
    // on every download (Phase 12y.4).
    routes: ["app/api/admin/assessments/[id]/results/route.ts#GET"],
  },
  {
    key: "announcements.manage",
    label: "Draft, publish and archive announcements to in-scope students",
    roles: STAFF,
    actions: [
      "admin-announcements#saveAnnouncementDraft",
      "admin-announcements#publishAnnouncement",
      "admin-announcements#archiveAnnouncement",
      "admin-bulk#bulkArchiveAnnouncements",
    ],
    pages: [
      "app/admin/announcements/page.tsx",
      "app/admin/announcements/new/page.tsx",
      "app/admin/announcements/[id]/page.tsx",
    ],
  },
  {
    key: "accommodations.request",
    label: "Request or withdraw an accommodation (a SUPER_ADMIN decides)",
    roles: STAFF,
    actions: ["admin-accommodations#requestAccommodation", "admin-accommodations#withdrawAccommodation"],
    pages: [
      "app/admin/accommodations/page.tsx",
      "app/admin/accommodations/new/page.tsx",
      "app/admin/accommodations/[id]/page.tsx",
    ],
  },
  {
    key: "aptitude.authoring",
    label: "Author the aptitude bank and conduct quizzes from it",
    roles: STAFF,
    actions: [
      "admin-aptitude#createAptitudeQuestion",
      "admin-aptitude#updateAptitudeQuestion",
      "admin-aptitude#reviseAptitudeExplanation",
      "admin-aptitude#submitAptitudeQuestionForReview",
      "admin-bulk#bulkSubmitAptitudeQuestions",
      // Retiring is ADMIN's, not SUPER_ADMIN's: it only ever stops a question
      // being served, and "this question is wrong" must not wait.
      "admin-aptitude#retireAptitudeQuestion",
      "admin-bulk#bulkRetireAptitudeQuestions",
      "admin-aptitude#saveAptitudePassage",
      // December 2026: which full mocks students see. Hiding one only stops
      // new sittings, and showing one is refused while the bank cannot fill it.
      "admin-aptitude#setMockPatternVisibility",
      "admin-aptitude#setMockPatternRestricted",
      // December 2026: conducting quizzes, and what practice offers.
      "admin-aptitude-quizzes#createAptitudeQuiz",
      "admin-aptitude-quizzes#updateAptitudeQuiz",
      "admin-aptitude-quizzes#setAptitudeQuizStatus",
      "admin-aptitude-quizzes#deleteAptitudeQuiz",
      "admin-aptitude-quizzes#duplicateAptitudeQuiz",
      "admin-aptitude-quizzes#setAptitudeQuizAudience",
      "admin-aptitude-quizzes#addQuestionsToAptitudeQuiz",
      "admin-aptitude-quizzes#addQuestionCodesToAptitudeQuiz",
      "admin-aptitude-quizzes#removeQuestionFromAptitudeQuiz",
      "admin-aptitude-quizzes#moveAptitudeQuizQuestion",
      "admin-aptitude-quizzes#addAptitudeQuizDraw",
      "admin-aptitude-quizzes#removeAptitudeQuizDraw",
      "admin-aptitude-quizzes#resetAptitudeQuizAttempts",
      "admin-aptitude-quizzes#setAptitudeQuestionsQuizOnly",
      "admin-aptitude-quizzes#setAptitudeTopicRules",
    ],
    routes: [
      "app/api/admin/aptitude/import/route.ts#POST",
      // The export carries the answer key and the worked explanations, which
      // is why it is here and why it audits every download.
      "app/api/admin/aptitude/export/route.ts#GET",
      "app/api/admin/aptitude/quizzes/[quizId]/results/route.ts#GET",
    ],
    pages: [
      "app/admin/aptitude/page.tsx",
      "app/admin/aptitude/new/page.tsx",
      // The ONE staff page that shows an answer key, which is why it is one
      // question rather than a list.
      "app/admin/aptitude/[questionId]/page.tsx",
      "app/admin/aptitude/import/page.tsx",
      "app/admin/aptitude/import/[importId]/page.tsx",
      "app/admin/aptitude/mocks/page.tsx",
      "app/admin/aptitude/topics/page.tsx",
      "app/admin/aptitude/quizzes/page.tsx",
      "app/admin/aptitude/quizzes/[quizId]/page.tsx",
      "app/admin/aptitude/quizzes/[quizId]/results/page.tsx",
      "app/admin/aptitude/quizzes/[quizId]/results/[attemptId]/page.tsx",
    ],
  },
  {
    key: "problems.author",
    label: "Author problems: create, revise, edit a draft, submit or withdraw it for review",
    roles: STAFF,
    actions: [
      "admin-problems#createProblem",
      "admin-problems#startRevision",
      "admin-problems#setProblemTopics",
      "admin-problems#setProblemLockdown",
      "admin-problems#setProblemVisibility",
      // December 2026: the same, for the problems ticked on the list. Each
      // bulk action runs the single-problem action per row.
      "admin-problems-bulk#bulkSubmitProblems",
      "admin-problems-bulk#bulkSetProblemLockdown",
      "admin-problems-bulk#bulkSetProblemVisibility",
      "admin-problems-bulk#bulkChangeProblemTopic",
      "admin-problems-bulk#bulkAddProblemsToCourse",
      "admin-problems-bulk#bulkAddProblemsToPlan",
      "admin-problems#submitForReview",
      "admin-problems#withdrawFromReview",
      "admin-problems#previewStatement",
      "admin-problem-content#updateDraftDetails",
      "admin-problem-content#updateDraftJudging",
      "admin-problem-content#setDraftChecker",
      "admin-problem-content#setDraftInteractor",
      "admin-problem-content#addDraftTests",
      "admin-problem-content#updateDraftTest",
      "admin-problem-content#removeDraftTests",
      "admin-problem-content#setDraftSubtasks",
      "admin-problem-content#upsertReferenceSolution",
      "admin-problem-content#removeReferenceSolution",
      "admin-problem-content#upsertStarterCode",
      "admin-problem-content#removeStarterCode",
      "admin-problem-content#setDraftHelp",
    ],
    pages: [
      "app/admin/problems/page.tsx",
      "app/admin/problems/new/page.tsx",
      "app/admin/problems/[id]/page.tsx",
      "app/admin/problems/[id]/testcases/page.tsx",
    ],
  },
  {
    key: "problems.validate",
    label: "Validate a draft against its reference solutions",
    roles: STAFF,
    actions: [
      "admin-problems#startProblemValidation",
      "admin-problems#refreshValidation",
      "admin-problems-bulk#bulkValidateProblems",
    ],
    pages: ["app/admin/problems/[id]/validate/page.tsx"],
  },
  {
    key: "problems.review",
    label: "Review a draft: approve, return to its author, revoke an approval (never your own)",
    roles: STAFF,
    actions: [
      "admin-problems#approveVersion",
      "admin-problems#returnToDraft",
      "admin-problems#revokeVersionApproval",
      "admin-problems-bulk#bulkApproveProblems",
      "admin-problems-bulk#bulkReturnProblems",
    ],
  },
  {
    key: "problems.publish",
    label: "Publish an approved revision, or a new problem's first revision without review",
    roles: STAFF,
    actions: ["admin-problems#publishProblemVersion", "admin-problems-bulk#bulkPublishProblems"],
  },
  {
    key: "problems.import",
    label: "Bulk-import problem packages and validate the imported drafts",
    roles: STAFF,
    actions: ["admin-problems#validateImportedDrafts"],
    routes: ["app/api/admin/problems/import/route.ts#POST", "app/api/admin/problems/import/sample/route.ts#GET"],
    pages: ["app/admin/problems/import/page.tsx", "app/admin/problems/import/[importId]/page.tsx"],
  },
  {
    /**
     * Phase 16a. Answering a student's defect report, and lifting the hold
     * that answer may have set. A capability of its own rather than part of
     * `problems.review`, which is about a DRAFT on its way to publication:
     * this is about a published revision students are already solving, and
     * one of its outcomes withholds that problem from new papers.
     *
     * Clearing a hold is here and not in `problems.publish` on purpose —
     * the fix lands in a new revision, which is a different day's work by
     * possibly a different person, and a hold that lifted itself when the
     * report closed would be a hold that never held anything.
     */
    key: "problems.defects",
    label: "Answer a reported problem defect, and withhold or release the problem",
    roles: STAFF,
    actions: ["problem-reports#decideProblemReport", "problem-reports#clearQualityHold"],
  },
] as const satisfies readonly Capability[]);

/**
 * Self-service capabilities: every signed-in role (requireActionUser), each
 * acting only on the caller's own rows. A role-specific narrowing (e.g. a
 * mentor-only action) would get its own capability with its own guard.
 */
export const SELF_SERVICE_CAPABILITIES = deepFreeze([
  {
    key: "judge.submit",
    label: "Submit a solution or run code",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["judge#submitSolution", "judge#runCode"],
    routes: [
      // December 2026. Launching REC Exam Browser for a practice problem an
      // admin set to RECX: the student's own, signed in, on the problem's
      // page. The route checks the Problems section and the problem itself;
      // the browser's exchange stays in PUBLIC_ROUTES, as for a paper.
      "app/api/problems/browser/launch/[slug]/route.ts#POST",
      // The same for Safe Exam Browser: a one-time sign-in code for its window.
      "app/api/problems/seb-launch/[slug]/route.ts#POST",
    ],
  },
  {
    key: "drafts.save",
    label: "Save my code drafts",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["drafts#saveDraft"],
    routes: ["app/api/drafts/route.ts#POST"],
  },
  {
    key: "activity.record",
    label: "Record my active time on a problem",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: [],
    routes: ["app/api/activity/route.ts#POST"],
  },
  {
    /**
     * December 2026. A student working through a course they were enrolled
     * in: quiz attempts (actions) and the material heartbeat (route). Every
     * one acts on the caller's own rows and re-checks the enrolment, the
     * topic's release and a sequential course's lock.
     */
    key: "courses.learn",
    label: "Work through my courses: quizzes and learning material",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["courses#startCourseQuiz", "courses#saveCourseQuizAnswers", "courses#submitCourseQuiz"],
    routes: ["app/api/courses/progress/route.ts#POST"],
  },
  {
    key: "exam.heartbeat",
    label: "Sit a proctored assessment",
    // Every signed-in role, because the capability is not "be a student": a
    // staff member sitting a practice assessment is a candidate too, and the
    // attempt row itself (plus its token) is what decides whose sitting this
    // is. The route's own guard checks ownership and the attempt token.
    roles: EVERY_SIGNED_IN_ROLE,
    actions: [],
    routes: [
      // Phase 12a. Starting a sitting: a route handler because it writes the
      // attempt-token cookie, which a page render may not do.
      "app/api/exam/start/[slug]/route.ts#POST",
      // Phase 14e. Minting a launch for REC Exam Browser: the candidate's
      // own, signed in, on the readiness page. The browser's own exchange
      // is unauthenticated and sits in PUBLIC_ROUTES instead -- by then
      // there is no session to check, and the token is the credential.
      "app/api/exam/browser/launch/[slug]/route.ts#POST",
      // The same for Safe Exam Browser: a one-time sign-in code for its window.
      "app/api/exam/seb-launch/[slug]/route.ts#POST",
      "app/api/exam/[attemptId]/hb/route.ts#POST",
      "app/api/exam/[attemptId]/events/route.ts#POST",
      "app/api/exam/[attemptId]/snapshot/route.ts#POST",
      // Phase 12q.5. Running the samples during a sitting: the candidate's
      // own route, guarded by the same attempt guard as the snapshot, and
      // the run reads back through the owner-scoped /api/runs/[id].
      "app/api/exam/[attemptId]/run/route.ts#POST",
      // "Submit code": the answer judged against every test as a check that
      // does not hand the paper in. The same attempt guard as Run; the row
      // names no attempt, so it never counts towards a mark, and the result
      // reads back through the owner-scoped /api/submissions/[id].
      "app/api/exam/[attemptId]/check/route.ts#POST",
      // Phase 12r. One multiple-choice answer: the candidate's own route,
      // the same attempt guard, and no judge in the path at all.
      "app/api/exam/[attemptId]/mcq/route.ts#POST",
      "app/api/exam/[attemptId]/submit/route.ts#POST",
    ],
  },
  {
    key: "exam.device.assert",
    label: "Verify my registered device before an assessment",
    // The candidate's own route: they hold the authenticator. Enrolment is a
    // supervisor's (exam.device.enrol), which is what closes impersonation.
    roles: EVERY_SIGNED_IN_ROLE,
    actions: [],
    routes: ["app/api/exam/device/assert/route.ts#POST"],
  },
  {
    key: "aptitude.sit",
    label: "Practise aptitude, take a quiz and sit a mock",
    // Every signed-in role, because the capability is not "be a student": a
    // staff member practising is a candidate too. Every action scopes by
    // userId in a `where` clause, and the sitting row is what decides whose
    // paper this is.
    roles: EVERY_SIGNED_IN_ROLE,
    actions: [
      "aptitude#startMock",
      "aptitude#saveMockAnswer",
      "aptitude#serveMockQuestion",
      "aptitude#advanceMockSection",
      "aptitude#finaliseMockAttempt",
      "aptitude#answerPractice",
      "aptitude#recordPracticeQuestionServed",
      "aptitude#getPracticeQuestion",
      "aptitude#savePracticeQuestion",
      // December 2026: quizzes. Only a student may start one, which the action checks.
      "aptitude-quiz#startAptitudeQuiz",
      "aptitude-quiz#saveAptitudeQuizAnswers",
      "aptitude-quiz#submitAptitudeQuiz",
      "aptitude-quiz#reportAptitudeQuizLeave",
    ],
    // The clock route (GET /api/aptitude/attempts/[attemptId]/clock) is NOT
    // listed. `capabilities.test.ts` requires a binding for the admin and
    // super trees and for every MUTATING api route, and refuses a binding for
    // anything else — so listing a plain student GET fails the fence as
    // stale. It guards with requireActionUser() plus an ownership `where`,
    // and returns only this candidate's own clock. Widening the fence to
    // cover student GETs is recorded in docs/OPEN-QUESTIONS.md and is not a
    // change to make inside a slice.
    routes: [],
  },
  {
    key: "integrity.appeal",
    label: "Read my own sitting report and appeal a decision",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["appeals#submitAppeal"],
  },
  {
    key: "notes.manage",
    label: "Write my notes",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["notes#createNote", "notes#updateNote", "notes#deleteNote", "notes#previewNote"],
  },
  {
    key: "contests.enter",
    label: "Enter contests",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["contests#registerForContest", "contests#startVirtualContest"],
  },
  {
    key: "bookmarks.manage",
    label: "Bookmark problems",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["bookmarks#toggleBookmark"],
  },
  {
    key: "help.reveal",
    label: "Reveal hints and editorials",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["help#revealHint", "help#viewEditorial"],
  },
  {
    /**
     * Phase 12h. The candidate's half of a mock interview: taking a slot,
     * giving it back, and calling one off. Signed-in is the role check;
     * who may touch THIS slot is the per-slot ownership check inside each
     * body, because a mentor is also a signed-in user and a role cannot
     * tell whose slot it is.
     */
    key: "mock.book",
    label: "Book a mock interview, give it back, or call it off",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["mock-interviews#bookMockSlot", "mock-interviews#giveUpMockSlot", "mock-interviews#cancelMockInterview"],
    routes: ["app/api/mock/[interviewId]/snapshot/route.ts#POST"],
  },
  {
    /**
     * Phase 12i. Drafting and handing in a written answer. One answer per
     * student per question, and a student may only ever reach their own:
     * both are enforced by the (prompt, author) key the library writes
     * through rather than by anything the page sends.
     */
    key: "written.answer",
    label: "Draft and hand in a written answer",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["written#saveWrittenDraft", "written#submitWrittenAnswer"],
  },
  {
    /**
     * Phase 12e. A student's own account of their own interview, and
     * withdrawing it while nobody has read it. Nothing here publishes
     * anything: a submission waits for `mentor.interviews.review`.
     */
    key: "interviews.share",
    label: "Share an interview I sat, and withdraw it before it is read",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["interviews#submitInterviewExperience", "interviews#withdrawInterviewExperience"],
  },
  {
    /**
     * Phase 12d. Posting is gated on an UNASSISTED solve of that problem
     * and reading on a solve of any kind, but neither is a ROLE check —
     * both are the help chokepoint (lib/help/access.ts), which is why
     * every signed-in role is here and the real gate is inside each body.
     * Reporting is deliberately open to anybody signed in, including a
     * student who cannot read the thread: a gate on the safety valve is
     * not a safety valve.
     */
    key: "discussion.participate",
    label: "Post, ask and reply in a problem's discussion",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: [
      "discussion#createDiscussionPost",
      "discussion#replyToDiscussionPost",
      "discussion#editDiscussionPost",
      "discussion#askDoubt",
      "discussion#replyToDoubt",
      "discussion#acceptDoubtAnswer",
      "discussion#reportContent",
    ],
  },
  {
    // Phase 12b. Signed in is the role check; everything that actually
    // decides an answer — practice only, enough effort, inside today's
    // allowance, and the helper switched on at all — is the help chokepoint
    // (lib/help/access.ts), not a role.
    key: "ai.ask",
    label: "Ask the AI helper about a practice problem",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["ai-helper#askAiHelper"],
  },
  {
    /**
     * Phase 16a. Every signed-in role, and deliberately not gated on
     * having solved the problem: the student most likely to notice that a
     * test case is wrong is the one whose correct program it is failing.
     * The same reasoning as `discussion.participate`'s report — a gate on
     * the safety valve is not a safety valve.
     */
    key: "problems.report",
    label: "Report a defect in a problem I am solving",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["problem-reports#reportProblem"],
  },
  {
    /**
     * Phase 16e. Every signed-in role, acting on their own row: the record
     * SPEC §6 asks for, written when a candidate agrees to what a proctored
     * sitting records. It is not a staff decision and it is not a gate on
     * reading — the rules are on the page whether or not anybody agrees.
     */
    key: "consent.record",
    label: "Record that I agreed to what a proctored assessment records",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["consent#recordProctoringConsent"],
  },
  {
    key: "notifications.manage",
    label: "Mark my notifications read",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["notifications#markNotificationRead", "notifications#markAllNotificationsRead"],
  },
  {
    key: "plans.enroll",
    label: "Join, leave or change a study plan",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["plans#enrollInPlan", "plans#leavePlan", "plans#changeEnrollment"],
  },
  {
    key: "profile.manage",
    label: "Edit my profile settings",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["profile#saveProfileSettings"],
  },
  {
    /**
     * Phase 11b. Every signed-in role, because a password is not a student
     * thing: until this existed, nobody at all could change the password
     * they sign in with, super-admins included.
     *
     * It is a capability of its own rather than part of `profile.manage`
     * because a password is not a profile setting — it needs the current
     * password, it is rate-limited, and it ends every session.
     */
    key: "account.password",
    label: "Change my own password",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["profile#changeMyPassword"],
  },
  {
    /**
     * Phase 11f. Replacing the initial password an admin set, which is the
     * one thing an account in that state may do — every other guard refuses
     * it. Separate from `account.password` because its guard is a different
     * one (`requireUserSettingInitialPassword`): the ordinary change needs
     * the current password and this one does not, because the sign-in that
     * led here already took it.
     */
    key: "account.initial-password",
    label: "Replace the initial password I was given",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["profile#setMyFirstPassword"],
  },
  {
    /**
     * Phase 8a. A student asks for their own leave and calls off their own
     * leave; a super-admin decides it, under `calendar.manage`.
     *
     * Self-service on purpose, and it must STAY self-service: from Phase 8e
     * this surface is part of the route out of an inactivity restriction, and
     * a route out that is itself behind the restriction is not a route out.
     */
    key: "account.leave",
    label: "Ask for leave to be excused, call off my own request, restore my own account",
    roles: EVERY_SIGNED_IN_ROLE,
    /**
     * `account#selfClearRestriction` is `requireActionUser()` and NOTHING
     * stronger, on purpose. SPEC §7: "do not require admin approval to clear
     * a soft restriction" — because approval turns a ten-day lapse into a
     * permanent exit, the administrator being busy and the student giving up.
     * Anybody who later moves it to a staff guard will have removed the route
     * out of a restriction.
     */
    actions: [
      "account#requestLeaveException",
      "account#cancelLeaveException",
      "account#selfClearRestriction",
    ],
  },
  {
    /**
     * Phase 9f. A student signs their OWN record and can withdraw it. Self
     * service, because it is their record: there is no path here that exports
     * somebody else, and an officer who wants cohort data has the CSV, which
     * records who asked.
     */
    key: "profile.export",
    label: "Make and withdraw a signed copy of my own record",
    roles: EVERY_SIGNED_IN_ROLE,
    actions: ["profile-export#createProfileExport", "profile-export#revokeProfileExport"],
  },
] as const satisfies readonly Capability[]);

/**
 * The placement cell's capabilities (Phase 9).
 *
 * Its own tier, not a slice of STAFF, because the role boundary is the whole
 * reason the role exists. An officer reads cohort analytics and nothing else:
 * no authoring, no moderation, no role change, no account status, and no
 * route to a student's private work. `tests/repo/placement-fence.test.ts`
 * holds the model allowlist, and `capabilityMatrix().PLACEMENT_OFFICER` is
 * asserted as an EXACT set so a capability granted here by accident fails
 * rather than ships.
 */
export const PLACEMENT_CAPABILITIES = deepFreeze([
  {
    key: "placement.analytics",
    label: "Read cohort placement analytics",
    roles: PLACEMENT,
    actions: [],
    pages: [
      "app/placement-cell/page.tsx",
      "app/placement-cell/heatmap/page.tsx",
      "app/placement-cell/at-risk/page.tsx",
      "app/placement-cell/aptitude/page.tsx",
    ],
  },
  {
    /**
     * The per-student view. Its own capability because it is the one
     * placement surface that reads ONE named student, and every view of it
     * writes an `AuditLog` row — so "who looked at whom" is answerable, which
     * is the whole difference between analytics and surveillance.
     */
    key: "placement.drilldown",
    label: "Open one student's coverage, with an audit row",
    roles: PLACEMENT,
    actions: [],
    pages: ["app/placement-cell/students/[id]/page.tsx"],
  },
  {
    /**
     * The CSV. Separate again, because an export leaves the platform: a file
     * on a laptop is outside every guard in this repo, which is why the route
     * records who asked, for which cohort, and a digest of what they were
     * given.
     */
    key: "placement.export",
    label: "Export the cohort as a spreadsheet",
    roles: PLACEMENT,
    actions: [],
    routes: ["app/api/placement/export/route.ts#POST"],
    pages: ["app/placement-cell/export/page.tsx"],
  },
  {
    /**
     * Routing a student to a named mentor. Its own capability rather than
     * part of `placement.analytics`, because it is the one thing on these
     * surfaces that WRITES to anything about a student — and the only
     * consequence the at-risk list can have is that a named person is asked
     * to talk to somebody.
     */
    key: "placement.mentor.route",
    label: "Ask a mentor to follow up with a student",
    roles: PLACEMENT,
    actions: ["placement-mentor#assignMentor", "placement-mentor#endAssignment"],
  },
  {
    key: "placement.drives",
    label: "Keep the list of company drives",
    roles: PLACEMENT,
    actions: ["placement-drives#createDrive", "placement-drives#archiveDrive"],
    pages: [
      "app/placement-cell/drives/page.tsx",
      "app/placement-cell/drives/new/page.tsx",
      "app/placement-cell/drives/[id]/page.tsx",
    ],
  },
  {
    /**
     * The one capability in the product that records a judgement about a
     * student's opportunities. Its own, so the matrix shows it alone: SPEC
     * §5 says eligibility is a human decision recorded in the audit log, and
     * the database refuses a decision with no audit row in the same
     * transaction.
     */
    key: "placement.eligibility.decide",
    label: "Record a human eligibility decision for a drive",
    roles: PLACEMENT,
    actions: ["placement-drives#recordEligibility"],
  },
] as const satisfies readonly Capability[]);

/**
 * The mentor of record's capabilities (Phase 9).
 *
 * One live capability and three declared for Phase 11. The three are
 * declared NOW rather than added later because the spec names discussion
 * moderation as part of the ROLE: a role whose powers arrive two phases after
 * the role is a role nobody can reason about, and a declared-but-unwired
 * capability fails its own test the day the models appear.
 */
export const MENTOR_CAPABILITIES = deepFreeze([
  {
    key: "mentor.mentees.view",
    label: "See my mentees and their coverage",
    roles: MENTOR,
    actions: [],
    pages: ["app/mentor/page.tsx", "app/mentor/[menteeId]/page.tsx"],
  },
  /**
   * All three waited on the DISCUSSION models and were wired in Phase 12d,
   * when those models arrived. The spec is explicit that they ship
   * together: "discussion and solution sharing gated behind an unassisted
   * solve (with the TA_MENTOR moderation role shipping simultaneously, not
   * after)".
   *
   * Note what is NOT here: editing somebody's words. A moderator's tools
   * are hide (with a reason the author is shown), un-hide, and recommend.
   * Rewriting a student's post would make the byline a lie.
   */
  {
    key: "mentor.discussion.moderate",
    label: "Moderate discussion",
    roles: MENTOR,
    actions: [
      "moderation#hideDiscussionPost",
      "moderation#unhideDiscussionPost",
      "moderation#hideDoubt",
      "moderation#unhideDoubt",
      "moderation#resolveContentReport",
    ],
    pages: ["app/mentor/moderation/page.tsx"],
  },
  {
    key: "mentor.solution.editorial",
    label: "Mark a post as the one worth reading first",
    roles: MENTOR,
    actions: ["moderation#markPostEditorial"],
  },
  /**
   * Answering a doubt is `discussion#replyToDoubt`, which EVERY signed-in
   * user may call — the student who asked answers their own question in it
   * too. What a mentor gets is not a different action but a different
   * result: `byMentor` is frozen from their role at write time, and the
   * badge is on the reply for good. So this capability names no action of
   * its own, and the self-service list owns the one action there is.
   */
  {
    key: "mentor.doubts.answer",
    label: "Answer a student's question with a TA badge",
    roles: MENTOR,
    // The ACTION is `discussion#replyToDoubt`, which every signed-in user
    // may call — the student who asked answers in it too. What a mentor
    // gets is not a different call but a different result: the server
    // freezes `byMentor` from their role, and the badge stays on the reply
    // for good. What this capability owns is the QUEUE: without somewhere
    // to find unanswered questions, a badge is worth nothing and a help
    // channel dies in its second week.
    actions: [],
    pages: ["app/mentor/doubts/page.tsx"],
  },
  /**
   * Phase 12e. Not in SPEC §9's list of TA_MENTOR powers, because §9 was
   * written before the archive existed; §11 says the archive is
   * "moderated" and this is who moderates it. It is the most consequential
   * thing in this list: approving one submission makes a public claim
   * about a named company AND moves the "asked at" counts a student
   * revises against. Audited at SECURITY for that reason.
   */
  /**
   * Phase 12h. SPEC §11's "mock-interview scheduler with read-only
   * spectate mode". The mentor's half: offering a time, starting the
   * interview, watching the candidate's editor and writing it up. The
   * candidate's half is self-service.
   *
   * `/api/mock/[interviewId]/live` is here because it is the mirror —
   * the one route that shows one student's draft code to somebody else,
   * and it answers only for that interview's own mentor, only while it is
   * running.
   */
  {
    key: "mentor.mock.run",
    label: "Offer and run mock interviews",
    roles: MENTOR,
    actions: [
      "mock-interviews#offerMockSlot",
      "mock-interviews#startMockInterview",
      "mock-interviews#finishMockInterview",
      "mock-interviews#markMockNoShow",
    ],
    routes: ["app/api/mock/[interviewId]/live/route.ts#GET"],
    pages: ["app/mentor/mock-interviews/page.tsx"],
  },
  {
    /**
     * Phase 12i. Writing a question, publishing or retiring it, and
     * marking what students hand in. The marking queue is shared between
     * everybody with this capability rather than owned by the question's
     * author; "not your own answer" is a per-row check in the library,
     * since a TA is a student's colleague and sometimes a student.
     */
    key: "mentor.written.grade",
    label: "Write questions, and mark written answers",
    roles: MENTOR,
    actions: [
      "written#createWrittenPrompt",
      "written#publishWrittenPrompt",
      "written#retireWrittenPrompt",
      "written#gradeWrittenAnswer",
      "written#handBackWrittenAnswer",
    ],
    pages: ["app/mentor/written/page.tsx", "app/mentor/written/[answerId]/page.tsx"],
  },
  {
    key: "mentor.interviews.review",
    label: "Read and decide students' interview submissions",
    roles: MENTOR,
    actions: ["moderation#decideInterviewExperience"],
    pages: ["app/mentor/experiences/page.tsx"],
  },
] as const satisfies readonly Capability[]);

/** The one action that works DURING an impersonation (guard requireImpersonator()). */
export const IMPERSONATOR_ACTIONS: readonly ActionRef[] = Object.freeze(["super-impersonate#endImpersonation"] as const);

/** Needs no session: signing out must always work (it is not wrapped in runAction). */
export const PUBLIC_ACTIONS: readonly ActionRef[] = Object.freeze(["auth#logout"] as const);

/**
 * Needs no session. Three, and each for a different reason:
 *
 *   - the sign-in form posts to login, where the credential IS the
 *     authentication;
 *   - `/api/health` is read by a load balancer and by the deploy script,
 *     neither of which has a session, and it discloses nothing a visitor
 *     could not infer — counts, never names, ids or slugs;
 *   - `/api/metrics` is authenticated by a BEARER TOKEN rather than by a
 *     role (`METRICS_TOKEN`), because the caller is Prometheus. It is listed
 *     here because it holds no session, not because it is open: with the
 *     token unset the endpoint is disabled, and a wrong token gets a 404
 *     rather than a 401, which would advertise that an endpoint worth
 *     guessing a token for exists.
 *   - `/api/vitals` takes a performance number from a browser and stores it
 *     in a histogram with no identity in the key. A session would buy
 *     nothing — there is nobody to attribute the number to — and would cost
 *     the measurements that matter most: a beacon fires while the document
 *     is being torn down, which is exactly when a cookie may have expired.
 *     What makes it safe is the shape of what it can do: three fields, a
 *     closed list of metrics and routes, bucketed before storage, rate
 *     limited per hashed address, and 204 to everything so it cannot be used
 *     to enumerate anything.
 */
export const PUBLIC_ROUTES: readonly RouteRef[] = Object.freeze([
  "app/api/auth/login/route.ts#POST",
  /**
   * 2026-12-01: change a password with the current one, from the sign-in
   * page. Unauthenticated like sign-in itself, because the current password
   * IS the credential. It spends sign-in's own rate-limit buckets and fails
   * identically for unknown accounts (lib/auth/change-password.ts). It
   * replaced "forgot password", whose emailed link this deployment cannot
   * send.
   */
  "app/api/auth/change-password/route.ts#POST",
  /**
   * Phase 11a: spending a one-time link. No link can be issued any more
   * (the route that emailed them was removed on 2026-12-01, since no mail
   * is sent), so this is dormant. It is kept so that mail can come back
   * without rebuilding it, and spending a link still requires the link
   * itself (lib/auth/password-reset.ts).
   */
  "app/api/auth/reset-password/route.ts#POST",
  "app/api/health/route.ts#GET",
  "app/api/metrics/route.ts#GET",
  "app/api/vitals/route.ts#POST",
  /**
   * Phase 14b: REC Exam Browser spends its launch token here and receives
   * the sitting key. Unauthenticated by nature, like the two above it: the
   * application is a fresh Chromium that has just been handed a URL by the
   * operating system and holds no cookie. The launch token IS the
   * credential — minted for a signed-in candidate on the readiness page,
   * single-use, five minutes. Putting a session in front of it would mean
   * asking for a college password inside a window with no address bar,
   * which is the habit docs/EXAM-BROWSER.md §5 is written to avoid
   * teaching.
   */
  "app/api/exam/browser/exchange/route.ts#POST",
  /**
   * Phase 15a: REC Exam Browser reporting what its own window did. Not
   * reachable from the exam page and not opened by a session -- the
   * SIGNATURE is the credential, and here that is a stronger statement
   * than a cookie, not a weaker one. A cookie proves somebody is signed
   * in; an HMAC over this URL under the key of a sitting bound to a live
   * attempt proves the request came from the application holding that
   * sitting, which is the only thing worth proving about a signal whose
   * entire value is that the page cannot forge it. Requiring a session as
   * well would mean a candidate whose session expired mid-paper stopped
   * being observed.
   *
   * What stands in for a guard: the attempt is resolved from its own
   * binding and must be IN_PROGRESS with a sitting that has not ended;
   * the nonce is single-use and the timestamp must be inside the window;
   * the payload is a closed list of three kinds; every time is clamped
   * into the attempt; there is a ceiling per sitting; no counter moves,
   * so nothing here can end a paper; and every refusal is the same 204.
   */
  "app/api/exam/browser/signals/route.ts#POST",
  /**
   * Phase 14i: the REC Exam Browser installer. Unauthenticated for the
   * same reason the page that links to it is: a candidate setting up a
   * laptop the evening before a paper may be on a machine they have never
   * signed in from, and an installer behind a sign-in is an installer
   * fetched from somewhere else instead -- which defeats the only thing
   * publishing it was for, that the copy installed is one the department
   * can vouch for. What stands in for a session is the super-admin's
   * switch, read per request; a fixed list of platform keys, so nothing
   * from the request reaches a path; and a rate limit.
   */
  "app/api/exam-browser/download/[platform]/route.ts#GET",
  /**
   * Phase 16i: the two halves of signing in through REC Learning.
   * Unauthenticated by nature and for the same reason the password form
   * is -- these are what a person uses *instead* of having a session.
   *
   * What stands in for a guard, in the order the callback applies it:
   * three httpOnly cookies scoped to this path and good for ten minutes;
   * `state` compared before anything is exchanged; the code exchanged
   * over a back channel with the client secret, never through the
   * browser; the id_token's algorithm checked against a list of one, then
   * its signature against the provider's JWKS, and only THEN its claims
   * (issuer, audience, expiry, age, nonce); and a subject that must
   * already have a roster row -- a sign-in never creates an account.
   * `/start` mints three random values, sets cookies and touches nothing
   * the platform owns, which is why it is a GET from a page that ships no
   * JavaScript.
   */
  "app/api/auth/oidc/start/route.ts#GET",
  "app/api/auth/oidc/callback/route.ts#GET",
  /**
   * December 2026: the same two halves for Google, public for the same
   * reason and guarded in the same order. Two checks are added: the token's
   * email must be verified AND the account must belong to the college's own
   * Workspace, and the super-admin's switch is read by both routes.
   */
  "app/api/auth/google/start/route.ts#GET",
  "app/api/auth/google/callback/route.ts#GET",
  /**
   * Phase 16j: finishing a sign-in with a second factor. Unauthenticated
   * for the same reason `/api/auth/login` is -- the person using it has no
   * session and will not have one until it succeeds.
   *
   * What stands in for a guard is the CHALLENGE, and the reason there is no
   * half-signed-in session to guard instead is in
   * `lib/auth/second-factor.ts`: a correct password creates a
   * `SecondFactorChallenge` row and nothing else, so a guard that forgot to
   * check a second factor could not exist. The challenge is named by an
   * httpOnly cookie, lives five minutes, and carries an attempt count a
   * database trigger refuses to let fall.
   */
  "app/api/auth/second-factor/route.ts#POST",
  /**
   * The .seb file for a kiosk paper. Reachable with a signed-in session OR
   * with the readiness page's signed link token -- because "Open in Safe
   * Exam Browser" is a `seb://` link SEB fetches ITSELF, with no cookies,
   * and behind the session alone it was redirected to the sign-in page and
   * never opened an exam. What stands in for a guard without a session is
   * the token (`lib/exam/seb-config-link.ts`): an HMAC over the paper and an
   * expiry four hours out, so it opens one paper's settings for one
   * afternoon. The file itself is a start URL and browser settings -- no
   * questions, answers or keys, which the exposure sweep holds it to.
   */
  "app/api/exam/seb-config/[slug]/route.ts#GET",
  /**
   * The same file for a practice problem an admin set to Safe Exam Browser
   * (December 2026), for the same reason: SEB fetches it itself, without
   * cookies. The token is minted under its own label
   * (`problemSebConfigToken`), so it opens one problem's settings and
   * never a paper's; and the route serves only a published problem whose
   * lockdown is SEB.
   */
  "app/api/problems/seb-config/[slug]/route.ts#GET",
  /**
   * December 2026: where Safe Exam Browser starts, before it has a session.
   * What stands in for a guard is the one-time code a signed-in student's
   * press minted: single use, five minutes, one paper or problem, cancelled by
   * signing out, and spent only by a request carrying the Config Key of the
   * settings file above (`lib/exam/seb-launch.ts`). Without a good code the
   * route only redirects to the page, which guards itself.
   */
  "app/api/exam/seb-start/[slug]/route.ts#GET",
  "app/api/problems/seb-start/[slug]/route.ts#GET",
] as const);

export type StaffCapabilityKey = (typeof STAFF_CAPABILITIES)[number]["key"];
export type PlacementCapabilityKey = (typeof PLACEMENT_CAPABILITIES)[number]["key"];
export type MentorCapabilityKey = (typeof MENTOR_CAPABILITIES)[number]["key"];
export type SelfServiceCapabilityKey = (typeof SELF_SERVICE_CAPABILITIES)[number]["key"];
export type CapabilityKey =
  | SuperAdminCapabilityKey
  | StaffCapabilityKey
  | PlacementCapabilityKey
  | MentorCapabilityKey
  | SelfServiceCapabilityKey;
export type CapabilityTier = "super-admin" | "staff" | "placement" | "mentor" | "self-service";

export const CAPABILITIES: readonly Capability<CapabilityKey>[] = Object.freeze([
  ...SUPER_ADMIN_CAPABILITIES,
  ...(STAFF_CAPABILITIES as readonly Capability<StaffCapabilityKey>[]),
  ...(PLACEMENT_CAPABILITIES as readonly Capability<PlacementCapabilityKey>[]),
  ...(MENTOR_CAPABILITIES as readonly Capability<MentorCapabilityKey>[]),
  ...(SELF_SERVICE_CAPABILITIES as readonly Capability<SelfServiceCapabilityKey>[]),
]);

const BY_KEY: ReadonlyMap<string, Capability<CapabilityKey>> = new Map(CAPABILITIES.map((c) => [c.key, c]));
const TIER: ReadonlyMap<string, CapabilityTier> = new Map([
  ...SUPER_ADMIN_CAPABILITIES.map((c) => [c.key, "super-admin"] as const),
  ...STAFF_CAPABILITIES.map((c) => [c.key, "staff"] as const),
  ...PLACEMENT_CAPABILITIES.map((c) => [c.key, "placement"] as const),
  ...MENTOR_CAPABILITIES.map((c) => [c.key, "mentor"] as const),
  ...SELF_SERVICE_CAPABILITIES.map((c) => [c.key, "self-service"] as const),
]);

/** Does `role` hold capability `key`? Unknown keys are never held. */
export function roleHas(role: Role, key: CapabilityKey): boolean {
  return BY_KEY.get(key)?.roles.includes(role) ?? false;
}

/** Alias of roleHas. */
export const can = roleHas;

/** Which tier a capability belongs to. */
export function capabilityTier(key: CapabilityKey): CapabilityTier {
  const tier = TIER.get(key);
  if (!tier) throw new Error(`unknown capability ${key}`);
  return tier;
}

/** Every role with the capability keys it holds (in CAPABILITIES order). */
export function capabilityMatrix(): Readonly<Record<Role, readonly CapabilityKey[]>> {
  const matrix = {} as Record<Role, readonly CapabilityKey[]>;
  for (const role of ROLES) {
    matrix[role] = Object.freeze(CAPABILITIES.filter((c) => c.roles.includes(role)).map((c) => c.key));
  }
  return Object.freeze(matrix);
}

/**
 * The matrix as a Markdown table: one row per capability, one column per
 * role. docs/SECURITY.md carries exactly this between its
 * `capability-matrix` markers (a test compares them; RECX_UPDATE_DOCS=1
 * rewrites the doc).
 */
export function capabilityMatrixMarkdown(): string {
  const bound = (c: Capability) =>
    c.arrives
      ? `arrives in Phase ${c.arrives.phase}`
      : [
          c.actions.length ? `${c.actions.length} action${c.actions.length === 1 ? "" : "s"}` : "",
          c.routes?.length ? `${c.routes.length} route${c.routes.length === 1 ? "" : "s"}` : "",
          c.pages?.length ? `${c.pages.length} page${c.pages.length === 1 ? "" : "s"}` : "",
        ]
          .filter(Boolean)
          .join(", ");
  const lines = [
    `| Capability | Tier | ${ROLES.join(" | ")} | Bound to |`,
    `| --- | --- | ${ROLES.map(() => ":---:").join(" | ")} | --- |`,
    ...CAPABILITIES.map(
      (c) =>
        `| \`${c.key}\` | ${capabilityTier(c.key)} | ${ROLES.map((r) => (c.roles.includes(r) ? "yes" : "-")).join(" | ")} | ${bound(c)} |`,
    ),
  ];
  const list = (refs: readonly string[]) => refs.map((r) => `\`${r}\``).join(", ");
  return [
    ...lines,
    "",
    `Not capabilities: ${SUPER_ADMIN_SUPPORTING_ACTIONS.length} SUPER_ADMIN supporting actions (${list(SUPER_ADMIN_SUPPORTING_ACTIONS)}), ` +
      `${SUPER_ADMIN_SUPPORTING_PAGES.length} supporting pages (${list(SUPER_ADMIN_SUPPORTING_PAGES)}); ` +
      `impersonator only: ${list(IMPERSONATOR_ACTIONS)}; public: ${list([...PUBLIC_ACTIONS, ...PUBLIC_ROUTES])}.`,
  ].join("\n");
}

/** Every ActionRef the map knows, with the role set that may call it (public actions: none needed). */
export function actionRoles(): ReadonlyMap<ActionRef, readonly Role[]> {
  const out = new Map<ActionRef, readonly Role[]>();
  for (const capability of CAPABILITIES) {
    for (const action of capability.actions) out.set(action, capability.roles);
  }
  for (const action of SUPER_ADMIN_SUPPORTING_ACTIONS) out.set(action, SUPER_ONLY);
  return out;
}

"use server";

import { z } from "zod";
import type { BulkOutcome } from "@/lib/admin/bulk";
import { bulkIdsSchema, forEachRow } from "@/lib/admin/bulk-rows";
import { requireActionRole } from "@/lib/auth/guards";
import { listScopedStudents, requireAdminScopeAction, type StudentScope } from "@/lib/auth/scope";
import { runAction, type ActionResult } from "@/lib/errors";
import { archiveAnnouncement } from "@/server/actions/admin-announcements";
import { retireAptitudeQuestion, submitAptitudeQuestionForReview } from "@/server/actions/admin-aptitude";
import { setAssessmentResultsPublished, setAssessmentStatus } from "@/server/actions/admin-assessments";
import { addStudentToCohort, removeCohortMember } from "@/server/actions/admin-cohorts";
import { closeContest, publishContest, setContestArchived } from "@/server/actions/admin-contests";
import { enrollStudentsInCourse } from "@/server/actions/admin-courses";
import { enrollStudentsInPlan, setStudyPlanPublished } from "@/server/actions/admin-plans";
import { forceSignOutStudent } from "@/server/actions/admin-students";

/**
 * The bulk operations of the admin lists that are not problems or courses
 * (December 2026): students, sheets and tracks, announcements, assessments,
 * contests and the aptitude bank.
 *
 * Every one runs the existing single-row action per ticked row
 * (lib/admin/bulk-rows.ts), so its guard, its rules, its AdminScope check
 * and its audit row are the ones that action already has. Publishing
 * announcements is left out on purpose: each one notifies a whole audience,
 * and that action is rate-limited for the same reason.
 */

const STAFF = ["ADMIN", "SUPER_ADMIN"] as const;
const idSchema = z.string().trim().min(1).max(64);

// ── Students ────────────────────────────────────────────────────────────

const cohortSchema = z.object({ userIds: bulkIdsSchema, cohortId: idSchema }).strict();

export async function bulkAddToCohort(input: z.input<typeof cohortSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = cohortSchema.parse(input);
    return forEachRow(data.userIds, (userId) => addStudentToCohort({ cohortId: data.cohortId, userId }));
  }, "bulkAddToCohort");
}

export async function bulkRemoveFromCohort(input: z.input<typeof cohortSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = cohortSchema.parse(input);
    return forEachRow(data.userIds, async (userId) => {
      const result = await removeCohortMember({ cohortId: data.cohortId, userId });
      return result.ok && !result.data.removed ? { ok: false, error: "Not in that cohort." } : result;
    });
  }, "bulkRemoveFromCohort");
}

/**
 * Enrolling takes roll numbers, many at once, in one audited step: turn the
 * ticked ids into the roll numbers of the ones in scope, enrol those, and
 * report the rest.
 */
async function enrollByIds(
  scope: StudentScope,
  userIds: readonly string[],
  enroll: (identifiers: string) => Promise<ActionResult<unknown>>,
): Promise<BulkOutcome> {
  const students = await listScopedStudents(scope, { id: { in: [...userIds] } }, userIds.length);
  const found = new Set<string>(students.map((s) => s.scopedId));
  const failed = userIds.filter((id) => !found.has(id)).map((id) => ({ id, message: "Not a student in your scope." }));
  if (students.length === 0) return { done: 0, failed };
  const result = await enroll(students.map((s) => s.collegeId).join("\n"));
  if (result.ok) return { done: students.length, failed };
  return { done: 0, failed: [...failed, ...students.map((s) => ({ id: s.scopedId as string, message: result.error }))] };
}

const inCourseSchema = z.object({ userIds: bulkIdsSchema, courseId: idSchema }).strict();

export async function bulkEnrollInCourse(input: z.input<typeof inCourseSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const { scope } = await requireAdminScopeAction();
    const data = inCourseSchema.parse(input);
    return enrollByIds(scope, data.userIds, (identifiers) =>
      enrollStudentsInCourse({ courseId: data.courseId, by: { kind: "list", identifiers } }),
    );
  }, "bulkEnrollInCourse");
}

const inPlanSchema = z.object({ userIds: bulkIdsSchema, planId: idSchema }).strict();

export async function bulkEnrollInPlan(input: z.input<typeof inPlanSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    const { scope } = await requireAdminScopeAction();
    const data = inPlanSchema.parse(input);
    return enrollByIds(scope, data.userIds, (identifiers) =>
      enrollStudentsInPlan({ planId: data.planId, by: { kind: "list", identifiers } }),
    );
  }, "bulkEnrollInPlan");
}

const signOutSchema = z.object({ userIds: bulkIdsSchema, reason: z.string().trim().min(5).max(500) }).strict();

export async function bulkSignOutStudents(input: z.input<typeof signOutSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = signOutSchema.parse(input);
    return forEachRow(data.userIds, (userId) => forceSignOutStudent({ userId, reason: data.reason }));
  }, "bulkSignOutStudents");
}

// ── Sheets and tracks ───────────────────────────────────────────────────

const plansSchema = z.object({ planIds: bulkIdsSchema, published: z.boolean() }).strict();

export async function bulkSetPlansPublished(input: z.input<typeof plansSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = plansSchema.parse(input);
    return forEachRow(data.planIds, (planId) => setStudyPlanPublished({ planId, published: data.published }));
  }, "bulkSetPlansPublished");
}

// ── Announcements ───────────────────────────────────────────────────────

const announcementsSchema = z.object({ ids: bulkIdsSchema }).strict();

export async function bulkArchiveAnnouncements(input: z.input<typeof announcementsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireAdminScopeAction();
    const data = announcementsSchema.parse(input);
    return forEachRow(data.ids, (id) => archiveAnnouncement({ id }));
  }, "bulkArchiveAnnouncements");
}

// ── Assessments ─────────────────────────────────────────────────────────

const assessmentStatusSchema = z
  .object({ assessmentIds: bulkIdsSchema, to: z.enum(["PUBLISHED", "OPEN", "CLOSED", "ARCHIVED"]) })
  .strict();

export async function bulkSetAssessmentStatus(input: z.input<typeof assessmentStatusSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = assessmentStatusSchema.parse(input);
    return forEachRow(data.assessmentIds, (assessmentId) => setAssessmentStatus({ assessmentId, to: data.to }));
  }, "bulkSetAssessmentStatus");
}

const resultsSchema = z.object({ assessmentIds: bulkIdsSchema, published: z.boolean() }).strict();

export async function bulkSetAssessmentResults(input: z.input<typeof resultsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = resultsSchema.parse(input);
    return forEachRow(data.assessmentIds, (assessmentId) => setAssessmentResultsPublished({ assessmentId, published: data.published }));
  }, "bulkSetAssessmentResults");
}

// ── Contests ────────────────────────────────────────────────────────────

const contestsSchema = z.object({ contestIds: bulkIdsSchema }).strict();

export async function bulkPublishContests(input: z.input<typeof contestsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = contestsSchema.parse(input);
    return forEachRow(data.contestIds, (contestId) => publishContest({ contestId }));
  }, "bulkPublishContests");
}

export async function bulkCloseContests(input: z.input<typeof contestsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = contestsSchema.parse(input);
    return forEachRow(data.contestIds, (contestId) => closeContest({ contestId }));
  }, "bulkCloseContests");
}

const contestsArchiveSchema = contestsSchema.extend({ archived: z.boolean() }).strict();

export async function bulkSetContestsArchived(
  input: z.input<typeof contestsArchiveSchema>,
): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = contestsArchiveSchema.parse(input);
    return forEachRow(data.contestIds, (contestId) => setContestArchived({ contestId, archived: data.archived }));
  }, "bulkSetContestsArchived");
}

// ── Aptitude bank ───────────────────────────────────────────────────────

const questionsSchema = z.object({ questionIds: bulkIdsSchema }).strict();

export async function bulkSubmitAptitudeQuestions(input: z.input<typeof questionsSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = questionsSchema.parse(input);
    return forEachRow(data.questionIds, (questionId) => submitAptitudeQuestionForReview({ questionId }));
  }, "bulkSubmitAptitudeQuestions");
}

const retireSchema = z.object({ questionIds: bulkIdsSchema, reason: z.string().trim().min(10).max(500) }).strict();

export async function bulkRetireAptitudeQuestions(input: z.input<typeof retireSchema>): Promise<ActionResult<BulkOutcome>> {
  return runAction(async () => {
    await requireActionRole(...STAFF);
    const data = retireSchema.parse(input);
    return forEachRow(data.questionIds, (questionId) => retireAptitudeQuestion({ questionId, reason: data.reason }));
  }, "bulkRetireAptitudeQuestions");
}

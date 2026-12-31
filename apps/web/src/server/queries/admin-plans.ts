import "server-only";
import type { AccountStatus, Difficulty, ProblemStatus, StudyPlanKind } from "@recx/db";
import { db } from "@/lib/db";
import { scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { enrolledWhere, type EnrolledFilters, type EnrolledList } from "@/lib/admin/enrolled-filters";
import { enrolledList } from "@/server/queries/admin-enrolled";

/**
 * Read side of /admin/sheets and /admin/tracks. Plans are college-wide
 * content (no audience, no scope on the plan itself); the enrolment figures
 * shown to an admin count only the students in their scope.
 */

export interface AdminPlanRow {
  id: string;
  slug: string;
  title: string;
  published: boolean;
  seedManaged: boolean;
  enrollmentMode: "SELF" | "STAFF";
  itemsTotal: number;
  sections: number;
  sortOrder: number;
  updatedAt: Date;
  enrolledInScope: number;
  completedInScope: number;
}

async function enrolmentCounts(scope: StudentScope, planIds: string[]) {
  if (planIds.length === 0) return { enrolled: new Map<string, number>(), completed: new Map<string, number>() };
  const [enrolled, completed] = await Promise.all([
    db.studyPlanEnrollment.groupBy({
      by: ["planId"],
      where: { planId: { in: planIds }, user: scopedStudentWhere(scope) },
      _count: { _all: true },
    }),
    db.studyPlanEnrollment.groupBy({
      by: ["planId"],
      where: { planId: { in: planIds }, completedAt: { not: null }, user: scopedStudentWhere(scope) },
      _count: { _all: true },
    }),
  ]);
  return {
    enrolled: new Map(enrolled.map((g) => [g.planId, g._count._all])),
    completed: new Map(completed.map((g) => [g.planId, g._count._all])),
  };
}

export async function listPlansForAdmin(kind: StudyPlanKind, scope: StudentScope): Promise<AdminPlanRow[]> {
  const plans = await db.studyPlan.findMany({
    where: { kind },
    orderBy: [{ sortOrder: "asc" }, { title: "asc" }],
    select: {
      id: true,
      slug: true,
      title: true,
      published: true,
      seedManaged: true,
      enrollmentMode: true,
      itemsTotal: true,
      sortOrder: true,
      updatedAt: true,
      _count: { select: { sections: true } },
    },
  });
  const counts = await enrolmentCounts(
    scope,
    plans.map((p) => p.id),
  );
  return plans.map(({ _count, ...p }) => ({
    ...p,
    sections: _count.sections,
    enrolledInScope: counts.enrolled.get(p.id) ?? 0,
    completedInScope: counts.completed.get(p.id) ?? 0,
  }));
}

export interface AdminPlanItem {
  id: string;
  sortOrder: number;
  problemId: string;
  displayCode: string;
  title: string;
  difficulty: Difficulty;
  status: ProblemStatus;
}

export interface AdminPlanSection {
  id: string;
  title: string;
  sortOrder: number;
  /** Hidden from students (sheets only): not shown to them and not counted. */
  hidden: boolean;
  items: AdminPlanItem[];
}

export interface AdminPlanDetail {
  id: string;
  slug: string;
  kind: StudyPlanKind;
  title: string;
  description: string;
  published: boolean;
  seedManaged: boolean;
  enrollmentMode: "SELF" | "STAFF";
  itemsTotal: number;
  sortOrder: number;
  updatedAt: Date;
  sections: AdminPlanSection[];
  enrolledInScope: number;
  completedInScope: number;
}

export interface PlanSectionOption {
  readonly kind: StudyPlanKind;
  readonly planId: string;
  readonly planTitle: string;
  readonly sectionId: string;
  readonly sectionTitle: string;
}

/** Every section of every sheet and track staff may edit, for "add to a sheet" pickers. A seed-managed plan is read-only, so not offered. */
export async function listPlanSectionOptions(): Promise<PlanSectionOption[]> {
  const sections = await db.studyPlanSection.findMany({
    where: { plan: { seedManaged: false } },
    orderBy: [{ plan: { kind: "asc" } }, { plan: { title: "asc" } }, { sortOrder: "asc" }],
    take: 2_000,
    select: { id: true, title: true, plan: { select: { id: true, title: true, kind: true } } },
  });
  return sections.map((s) => ({
    kind: s.plan.kind,
    planId: s.plan.id,
    planTitle: s.plan.title,
    sectionId: s.id,
    sectionTitle: s.title,
  }));
}

/** The sheets staff enrol students on, for "enroll on a sheet" pickers. */
export async function listStaffSheetOptions(): Promise<Array<{ id: string; title: string }>> {
  return db.studyPlan.findMany({
    where: { kind: "SHEET", enrollmentMode: "STAFF", seedManaged: false },
    orderBy: { title: "asc" },
    take: 1_000,
    select: { id: true, title: true },
  });
}

/** The plan with its sections and items, or null when it does not exist or is of another kind. */
export async function getPlanForEdit(
  id: string,
  kind: StudyPlanKind,
  scope: StudentScope,
): Promise<AdminPlanDetail | null> {
  const plan = await db.studyPlan.findFirst({
    where: { id, kind },
    select: {
      id: true,
      slug: true,
      kind: true,
      title: true,
      description: true,
      published: true,
      seedManaged: true,
      enrollmentMode: true,
      itemsTotal: true,
      sortOrder: true,
      updatedAt: true,
      sections: {
        orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
        select: {
          id: true,
          title: true,
          sortOrder: true,
          hidden: true,
          items: {
            orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
            select: {
              id: true,
              sortOrder: true,
              problemId: true,
              problem: { select: { displayCode: true, title: true, difficulty: true, status: true } },
            },
          },
        },
      },
    },
  });
  if (!plan) return null;
  const counts = await enrolmentCounts(scope, [plan.id]);
  return {
    ...plan,
    sections: plan.sections.map((s) => ({
      id: s.id,
      title: s.title,
      sortOrder: s.sortOrder,
      hidden: s.hidden,
      items: s.items.map((i) => ({
        id: i.id,
        sortOrder: i.sortOrder,
        problemId: i.problemId,
        displayCode: i.problem.displayCode,
        title: i.problem.title,
        difficulty: i.problem.difficulty,
        status: i.problem.status,
      })),
    })),
    enrolledInScope: counts.enrolled.get(plan.id) ?? 0,
    completedInScope: counts.completed.get(plan.id) ?? 0,
  };
}

export interface PickableProblem {
  displayCode: string;
  title: string;
  difficulty: Difficulty;
}

/** Published problems an admin may add to a plan (the picker's reference list). */
export async function listPickableProblems(): Promise<PickableProblem[]> {
  return db.problem.findMany({
    where: { status: "PUBLISHED", liveVersionId: { not: null }, visibility: { not: "COURSE" } },
    orderBy: { displayCode: "asc" },
    take: 1000,
    select: { displayCode: true, title: true, difficulty: true },
  });
}

export interface PlanEnrollee {
  userId: string;
  collegeId: string;
  name: string;
  batchYear: number | null;
  departmentCode: string | null;
  section: string | null;
  status: AccountStatus;
  itemsDone: number;
  itemsTotal: number;
  completed: boolean;
  enrolledAt: Date;
}

export interface PlanEnrolleeList extends EnrolledList {
  readonly rows: readonly PlanEnrollee[];
}

/**
 * One page of the students enrolled on a plan that match the filters, by
 * roll number, in the viewer's scope only. Students outside the scope are
 * neither listed nor counted here (the header's figures already count only
 * the scope).
 */
export async function listPlanEnrollees(scope: StudentScope, planId: string, wanted: EnrolledFilters): Promise<PlanEnrolleeList> {
  const list = await enrolledList(scope, { planId }, wanted);
  const { filters } = list;
  const rows = await db.studyPlanEnrollment.findMany({
    where: { planId, user: scopedStudentWhere(scope, enrolledWhere(filters)) },
    orderBy: { user: { collegeId: "asc" } },
    skip: (filters.page - 1) * filters.pageSize,
    take: filters.pageSize,
    select: {
      itemsDone: true,
      itemsTotal: true,
      completedAt: true,
      enrolledAt: true,
      user: {
        select: {
          id: true,
          collegeId: true,
          firstName: true,
          lastName: true,
          batchYear: true,
          departmentCode: true,
          section: true,
          status: true,
        },
      },
    },
  });
  return {
    ...list,
    rows: rows.map((r) => ({
      userId: r.user.id,
      collegeId: r.user.collegeId,
      name: `${r.user.firstName} ${r.user.lastName}`.trim(),
      batchYear: r.user.batchYear,
      departmentCode: r.user.departmentCode,
      section: r.user.section,
      status: r.user.status,
      itemsDone: r.itemsDone,
      itemsTotal: r.itemsTotal,
      completed: r.completedAt !== null,
      enrolledAt: r.enrolledAt,
    })),
  };
}

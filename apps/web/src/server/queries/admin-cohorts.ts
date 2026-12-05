import "server-only";
import type { AccountStatus } from "@recx/db";
import { db } from "@/lib/db";
import { ACTIVE_STUDENT_STATUSES, scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { cohortKey } from "@/lib/admin/cohort";

/**
 * /admin/cohorts: class cohorts are derived from the LMS-owned User columns
 * (batchYear, departmentCode, section) — there is no model for a class.
 * Named cohorts (December 2026) are the NamedCohort model, below. Two
 * groupBy queries over the [batchYear, departmentCode, section] index, both
 * inside the viewer's scope.
 */

export interface CohortRow {
  /** "2027.CSE.A", or null when the students lack a batch or department. */
  key: string | null;
  batchYear: number | null;
  departmentCode: string | null;
  section: string | null;
  total: number;
  /** ACTIVE + SOFT_RESTRICTED. */
  current: number;
  byStatus: Partial<Record<AccountStatus, number>>;
  activeLast7Days: number;
}

const tupleKey = (r: { batchYear: number | null; departmentCode: string | null; section: string | null }) =>
  `${r.batchYear ?? ""}|${r.departmentCode ?? ""}|${r.section ?? ""}`;

export async function listCohorts(scope: StudentScope, now = new Date()): Promise<CohortRow[]> {
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [byStatus, active] = await Promise.all([
    db.user.groupBy({
      by: ["batchYear", "departmentCode", "section", "status"],
      where: scopedStudentWhere(scope),
      _count: { _all: true },
    }),
    db.user.groupBy({
      by: ["batchYear", "departmentCode", "section"],
      where: scopedStudentWhere(scope, {
        lastActiveAt: { gte: since },
        status: { in: [...ACTIVE_STUDENT_STATUSES] },
      }),
      _count: { _all: true },
    }),
  ]);
  const rows = new Map<string, CohortRow>();
  for (const g of byStatus) {
    const k = tupleKey(g);
    const row =
      rows.get(k) ??
      ({
        key: cohortKey(g),
        batchYear: g.batchYear,
        departmentCode: g.departmentCode,
        section: g.section,
        total: 0,
        current: 0,
        byStatus: {},
        activeLast7Days: 0,
      } satisfies CohortRow);
    row.total += g._count._all;
    row.byStatus[g.status] = (row.byStatus[g.status] ?? 0) + g._count._all;
    if ((ACTIVE_STUDENT_STATUSES as readonly AccountStatus[]).includes(g.status)) row.current += g._count._all;
    rows.set(k, row);
  }
  for (const g of active) {
    const row = rows.get(tupleKey(g));
    if (row) row.activeLast7Days = g._count._all;
  }
  return [...rows.values()].sort(
    (a, b) =>
      (b.batchYear ?? 0) - (a.batchYear ?? 0) ||
      (a.departmentCode ?? "~").localeCompare(b.departmentCode ?? "~") ||
      (a.section ?? "~").localeCompare(b.section ?? "~"),
  );
}

// ── Named cohorts (December 2026) ──────────────────────────────────────────
//
// Groups an admin names and fills from any classes. The cohort itself is
// college-wide; its MEMBERS are read inside the viewer's scope, like every
// staff read of a student. A count of the members outside it is shown as a
// number and nothing more, so a department admin knows the cohort is wider
// than what they see.

export interface NamedCohortRow {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  /** Members the viewer's scope covers. */
  readonly membersInScope: number;
  /** Every member, in scope or not. */
  readonly membersTotal: number;
  /** Papers set for it. */
  readonly assessments: number;
  readonly createdAt: Date;
}

export async function listNamedCohorts(scope: StudentScope): Promise<NamedCohortRow[]> {
  const [cohorts, inScope] = await Promise.all([
    db.namedCohort.findMany({
      orderBy: { nameKey: "asc" },
      take: 500,
      select: {
        id: true,
        name: true,
        description: true,
        createdAt: true,
        _count: { select: { members: true, audiences: true } },
      },
    }),
    db.namedCohortMember.groupBy({
      by: ["cohortId"],
      where: { user: scopedStudentWhere(scope) },
      _count: { _all: true },
    }),
  ]);
  const visible = new Map(inScope.map((g) => [g.cohortId, g._count._all]));
  return cohorts.map((c) => ({
    id: c.id,
    name: c.name,
    description: c.description,
    membersInScope: visible.get(c.id) ?? 0,
    membersTotal: c._count.members,
    assessments: c._count.audiences,
    createdAt: c.createdAt,
  }));
}

/** Every cohort's id and name, for the pickers on an assessment and a student. */
export async function listNamedCohortOptions(): Promise<Array<{ id: string; name: string }>> {
  return db.namedCohort.findMany({ orderBy: { nameKey: "asc" }, take: 500, select: { id: true, name: true } });
}

export interface NamedCohortMemberRow {
  readonly userId: string;
  readonly collegeId: string;
  readonly name: string;
  readonly status: AccountStatus;
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
  readonly addedAt: Date;
}

export interface NamedCohortDetail extends NamedCohortRow {
  /** In-scope members, by roll number; at most MEMBER_PAGE of them. */
  readonly members: readonly NamedCohortMemberRow[];
  readonly truncated: boolean;
  readonly papers: ReadonlyArray<{ id: string; title: string; status: string; opensAt: Date }>;
}

export const MEMBER_PAGE = 1000;

export async function getNamedCohort(scope: StudentScope, cohortId: string): Promise<NamedCohortDetail | null> {
  const cohort = await db.namedCohort.findUnique({
    where: { id: cohortId },
    select: {
      id: true,
      name: true,
      description: true,
      createdAt: true,
      _count: { select: { members: true, audiences: true } },
      audiences: {
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { assessment: { select: { id: true, title: true, status: true, opensAt: true } } },
      },
    },
  });
  if (!cohort) return null;
  const [members, inScope] = await Promise.all([
    db.namedCohortMember.findMany({
      where: { cohortId, user: scopedStudentWhere(scope) },
      orderBy: { user: { collegeId: "asc" } },
      take: MEMBER_PAGE + 1,
      select: {
        addedAt: true,
        user: {
          select: {
            id: true,
            collegeId: true,
            firstName: true,
            lastName: true,
            status: true,
            batchYear: true,
            departmentCode: true,
            section: true,
          },
        },
      },
    }),
    db.namedCohortMember.count({ where: { cohortId, user: scopedStudentWhere(scope) } }),
  ]);
  return {
    id: cohort.id,
    name: cohort.name,
    description: cohort.description,
    createdAt: cohort.createdAt,
    membersInScope: inScope,
    membersTotal: cohort._count.members,
    assessments: cohort._count.audiences,
    members: members.slice(0, MEMBER_PAGE).map((m) => ({
      userId: m.user.id,
      collegeId: m.user.collegeId,
      name: `${m.user.firstName} ${m.user.lastName}`.trim(),
      status: m.user.status,
      batchYear: m.user.batchYear,
      departmentCode: m.user.departmentCode,
      section: m.user.section,
      addedAt: m.addedAt,
    })),
    truncated: members.length > MEMBER_PAGE,
    papers: cohort.audiences.map((a) => ({
      id: a.assessment.id,
      title: a.assessment.title,
      status: a.assessment.status,
      opensAt: a.assessment.opensAt,
    })),
  };
}

/** The named cohorts one in-scope student is in (their admin page). */
export async function namedCohortsOfStudent(
  scope: StudentScope,
  userId: string,
): Promise<Array<{ id: string; name: string; addedAt: Date }>> {
  const rows = await db.namedCohortMember.findMany({
    where: { user: scopedStudentWhere(scope, { id: userId }) },
    orderBy: { cohort: { nameKey: "asc" } },
    select: { addedAt: true, cohort: { select: { id: true, name: true } } },
  });
  return rows.map((r) => ({ id: r.cohort.id, name: r.cohort.name, addedAt: r.addedAt }));
}

import type { Prisma } from "@recx/db";

/**
 * Who an assessment is set for (December 2026: named cohorts), in ONE place.
 *
 * A paper's audience is said two ways, and every reader must hear both:
 *
 *   1. The three columns on Assessment (audienceBatchYear,
 *      audienceDepartmentCode, audienceSection): one class, a null meaning
 *      every value of that dimension. All three null is everybody. Every
 *      paper made before named cohorts says its audience this way.
 *   2. AssessmentAudience rows: any number of targets, each a named cohort
 *      or a class. A candidate who matches ANY row may sit the paper.
 *
 * With no rows, the columns decide, exactly as they always have. With rows,
 * the rows decide -- and the columns too, if one is still set, as one more
 * class (saving an audience clears them, so that is only ever a paper
 * caught half-way). "Everybody" is: no rows and no column set.
 *
 * The student list (server/queries/assessments.ts), the start check
 * (lib/exam/start.ts), the staff attendance roster and the inactivity
 * sweep's SQL (packages/db/src/inactivity.ts) all ask this same question;
 * the first three through this module, so they cannot disagree about who
 * was invited.
 *
 * Pure: no database access, type-only imports. Client components import
 * `describeAudience` from here.
 */

/** One class: batch, department, section; a null means every value. */
export interface ClassTarget {
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
}

/** An AssessmentAudience row as read. */
export interface AudienceRow extends ClassTarget {
  readonly cohortId: string | null;
}

export interface PaperAudience {
  /** The three Assessment columns. */
  readonly legacy: ClassTarget;
  /** AssessmentAudience rows. */
  readonly rows: readonly AudienceRow[];
}

/** What a paper's audience comes to, once both ways of saying it are read. */
export interface ResolvedAudience {
  readonly everyone: boolean;
  readonly cohortIds: readonly string[];
  readonly classes: readonly ClassTarget[];
}

export interface AudienceMember {
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
}

function isClassSet(c: ClassTarget): boolean {
  return c.batchYear !== null || c.departmentCode !== null || c.section !== null;
}

export function resolveAudience(paper: PaperAudience): ResolvedAudience {
  const cohortIds: string[] = [];
  const classes: ClassTarget[] = [];
  if (isClassSet(paper.legacy)) classes.push(paper.legacy);
  for (const row of paper.rows) {
    if (row.cohortId !== null) {
      if (!cohortIds.includes(row.cohortId)) cohortIds.push(row.cohortId);
    } else if (isClassSet(row)) {
      classes.push({ batchYear: row.batchYear, departmentCode: row.departmentCode, section: row.section });
    }
  }
  return { everyone: paper.rows.length === 0 && classes.length === 0, cohortIds, classes };
}

/** A null dimension matches every value; a set one must be equal. */
export function classMatches(target: ClassTarget, member: AudienceMember): boolean {
  if (target.batchYear !== null && target.batchYear !== member.batchYear) return false;
  if (target.departmentCode !== null && target.departmentCode !== member.departmentCode) return false;
  if (target.section !== null && target.section !== member.section) return false;
  return true;
}

/**
 * May this student sit the paper? `memberOf` is the set of the paper's
 * cohorts the student is in (the caller asks the database only about the
 * paper's own cohorts, never for a student's whole list).
 */
export function audienceMatches(
  paper: PaperAudience,
  member: AudienceMember,
  memberOf: ReadonlySet<string>,
): boolean {
  const resolved = resolveAudience(paper);
  if (resolved.everyone) return true;
  if (resolved.cohortIds.some((id) => memberOf.has(id))) return true;
  return resolved.classes.some((c) => classMatches(c, member));
}

/**
 * The same question as a WHERE on Assessment, for one student: the papers
 * whose audience includes them. Doing it in SQL means a paper set for
 * somebody else is never loaded in the first place.
 */
export function assessmentsForStudentWhere(student: {
  readonly id: string;
  readonly batchYear: number | null;
  readonly departmentCode: string | null;
  readonly section: string | null;
}): Prisma.AssessmentWhereInput {
  const legacyMatches: Prisma.AssessmentWhereInput[] = [
    { OR: [{ audienceBatchYear: null }, { audienceBatchYear: student.batchYear }] },
    { OR: [{ audienceDepartmentCode: null }, { audienceDepartmentCode: student.departmentCode }] },
    { OR: [{ audienceSection: null }, { audienceSection: student.section }] },
  ];
  return {
    OR: [
      // No targets: the columns decide (all null = everybody).
      { AND: [{ audienceTargets: { none: {} } }, ...legacyMatches] },
      // A column still set counts as one more class.
      {
        AND: [
          { OR: [{ audienceBatchYear: { not: null } }, { audienceDepartmentCode: { not: null } }] },
          ...legacyMatches,
        ],
      },
      // A target matches: a cohort they are in, or their class.
      {
        audienceTargets: {
          some: {
            OR: [
              { cohortId: { not: null }, cohort: { members: { some: { userId: student.id } } } },
              {
                cohortId: null,
                AND: [
                  { OR: [{ batchYear: null }, { batchYear: student.batchYear }] },
                  { OR: [{ departmentCode: null }, { departmentCode: student.departmentCode }] },
                  { OR: [{ section: null }, { section: student.section }] },
                ],
              },
            ],
          },
        },
      },
    ],
  };
}

/**
 * The same question as a WHERE on AptitudeQuiz (December 2026). A quiz has
 * no audience columns, so its rows are the whole answer: none is everybody.
 */
export function quizzesForStudentWhere(student: AudienceMember & { readonly id: string }): Prisma.AptitudeQuizWhereInput {
  return {
    OR: [
      { audience: { none: {} } },
      {
        audience: {
          some: {
            OR: [
              { cohortId: { not: null }, cohort: { members: { some: { userId: student.id } } } },
              {
                cohortId: null,
                AND: [
                  { OR: [{ batchYear: null }, { batchYear: student.batchYear }] },
                  { OR: [{ departmentCode: null }, { departmentCode: student.departmentCode }] },
                  { OR: [{ section: null }, { section: student.section }] },
                ],
              },
            ],
          },
        },
      },
    ],
  };
}

/**
 * The same question as a WHERE on User: everybody a paper is set for. The
 * caller wraps it in its own filters (the reader's AdminScope, the account
 * statuses that count).
 */
export function invitedStudentsWhere(paper: PaperAudience): Prisma.UserWhereInput {
  const resolved = resolveAudience(paper);
  if (resolved.everyone) return {};
  const any: Prisma.UserWhereInput[] = resolved.classes.map((c) => ({
    ...(c.batchYear === null ? {} : { batchYear: c.batchYear }),
    ...(c.departmentCode === null ? {} : { departmentCode: c.departmentCode }),
    ...(c.section === null ? {} : { section: c.section }),
  }));
  if (resolved.cohortIds.length > 0) {
    any.push({ namedCohortMemberships: { some: { cohortId: { in: [...resolved.cohortIds] } } } });
  }
  return { OR: any };
}

/** "2027 · CSE · A", "CSE · every batch", "Batch 2027 · every department". */
export function describeClass(c: ClassTarget): string {
  const parts: string[] = [];
  if (c.batchYear !== null) parts.push(String(c.batchYear));
  if (c.departmentCode !== null) parts.push(c.departmentCode);
  if (c.section !== null) parts.push(`Section ${c.section}`);
  if (c.batchYear === null) parts.push("every batch");
  else if (c.departmentCode === null) parts.push("every department");
  return parts.join(" · ");
}

/** The audience in words, one entry per target; ["Everyone"] when it is everybody. */
export function describeAudience(
  resolved: ResolvedAudience,
  cohortNames: ReadonlyMap<string, string>,
): string[] {
  if (resolved.everyone) return ["Everyone"];
  return [
    ...resolved.cohortIds.map((id) => `Cohort: ${cohortNames.get(id) ?? "(deleted cohort)"}`),
    ...resolved.classes.map((c) => `Class: ${describeClass(c)}`),
  ];
}

import "server-only";
import { db } from "@/lib/db";
import { scopedStudentWhere, type StudentScope } from "@/lib/auth/scope";
import { NO_VALUE, enrolledWhere, hasEnrolledFilters, type EnrolledFilters, type EnrolledList } from "@/lib/admin/enrolled-filters";
import { pageCount } from "@/components/problems/catalog-filters";

/** What a list is of: a course's students, or a sheet's. */
export type EnrolledIn = { readonly courseId: string } | { readonly planId: string };

/** Every value once, in order, with "none" last. */
function choices(values: ReadonlyArray<string | null>): string[] {
  const present = [...new Set(values)];
  const named = present.filter((v): v is string => v !== null).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return present.includes(null) ? [...named, NO_VALUE] : named;
}

/**
 * How many in-scope students are enrolled and match, which classes they are
 * in, and the page to read. The rows themselves are each list's own query.
 */
export async function enrolledList(scope: StudentScope, where: EnrolledIn, filters: EnrolledFilters): Promise<EnrolledList> {
  const enrolment = "courseId" in where ? { courseEnrollments: { some: where } } : { enrollments: { some: where } };
  const [groups, matching] = await Promise.all([
    db.user.groupBy({
      by: ["batchYear", "departmentCode", "section"],
      where: scopedStudentWhere(scope, enrolment),
      _count: { _all: true },
    }),
    hasEnrolledFilters(filters)
      ? db.user.count({ where: scopedStudentWhere(scope, { AND: [enrolment, enrolledWhere(filters)] }) })
      : null,
  ]);
  const enrolled = groups.reduce((sum, g) => sum + g._count._all, 0);
  const total = matching ?? enrolled;
  const pages = pageCount(total, filters.pageSize);
  return {
    filters: { ...filters, page: Math.min(filters.page, pages) },
    enrolled,
    total,
    pageCount: pages,
    classes: {
      batches: choices(groups.map((g) => (g.batchYear === null ? null : String(g.batchYear)))),
      departments: choices(groups.map((g) => g.departmentCode)),
      sections: choices(groups.map((g) => g.section)),
    },
  };
}

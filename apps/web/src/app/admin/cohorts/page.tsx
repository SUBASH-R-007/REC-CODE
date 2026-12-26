import type { Metadata } from "next";
import Link from "@/components/link";
import { Layers } from "lucide-react";
import { Card, CardHeader, EmptyState } from "@recx/design";
import { describeScope, requireAdminScopePage } from "@/lib/auth/scope";
import { formatCohort } from "@/lib/admin/cohort";
import { listCohorts, listNamedCohorts } from "@/server/queries/admin-cohorts";
import { CreateNamedCohortForm } from "@/components/admin/cohorts/named-cohort-forms";
import { AdminPageHeader, TableFrame, TBODY_ROW, TD, TH, THEAD_ROW } from "@/components/admin/admin-ui";

export const metadata: Metadata = { title: "Cohorts" };

function studentsHref(c: { batchYear: number | null; departmentCode: string | null; section: string | null }): string {
  const p = new URLSearchParams();
  if (c.batchYear !== null) p.set("batch", String(c.batchYear));
  if (c.departmentCode !== null) p.set("dept", c.departmentCode);
  p.set("section", c.section ?? "-");
  return `/admin/students?${p.toString()}`;
}

/**
 * Cohorts, two kinds:
 *
 *   - Named cohorts (December 2026): groups an admin names and fills from
 *     any classes; a student may be in any number, and an assessment can
 *     be set for chosen cohorts alone.
 *   - Classes: batch, department and section as REC Learning records them,
 *     in the viewer's scope. Each links to its students and its report.
 */
export default async function AdminCohortsPage() {
  const { scope } = await requireAdminScopePage();
  const [cohorts, named] = await Promise.all([listCohorts(scope), listNamedCohorts(scope)]);

  return (
    <>
      <AdminPageHeader
        title="Cohorts"
        description={`Named cohorts are groups you make from any classes; a student can be in many. Classes come from REC Learning. Scope: ${describeScope(scope)}.`}
      />

      <Card className="mb-6 overflow-hidden">
        <CardHeader
          title="Named cohorts"
          subtitle="Groups such as “Placement batch 1”. Set an assessment for them under the paper's “Who sits it”."
        />
        <div className="px-5 pb-5 pt-3">
          <CreateNamedCohortForm />
        </div>
        {named.length === 0 ? (
          <p className="px-5 pb-5 text-sm text-text-secondary">No named cohorts yet.</p>
        ) : (
          <div className="pb-4">
            <TableFrame label="Named cohorts">
              <table className="w-full text-sm">
                <caption className="sr-only">Named cohorts</caption>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>
                      Cohort
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Students in your scope
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      All students
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Assessments
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {named.map((c) => (
                    <tr key={c.id} className={TBODY_ROW}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        <Link href={`/admin/cohorts/${c.id}` as never} className="text-primary hover:underline">
                          {c.name}
                        </Link>
                        {c.description ? (
                          <span className="block text-xs font-normal text-text-secondary">{c.description}</span>
                        ) : null}
                      </th>
                      <td className={`${TD} text-right tabular-nums`}>{c.membersInScope}</td>
                      <td className={`${TD} text-right tabular-nums`}>{c.membersTotal}</td>
                      <td className={`${TD} text-right tabular-nums`}>{c.assessments}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          </div>
        )}
      </Card>

      <Card className="overflow-hidden">
        <CardHeader title="Classes" subtitle="Batch, department and section, from REC Learning." />
        {cohorts.length === 0 ? (
          <EmptyState
            icon={<Layers className="h-6 w-6" />}
            title="No classes yet"
            description="Classes appear once students in your scope are imported."
          />
        ) : (
          <div className="pb-4 pt-3">
            <TableFrame label="Classes">
              <table className="w-full text-sm">
                <caption className="sr-only">Classes in your scope</caption>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>
                      Class
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Current students
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Active in 7 days
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      All accounts
                    </th>
                    <th scope="col" className={TH}>
                      <span className="sr-only">Links</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cohorts.map((c) => (
                    <tr key={`${c.batchYear}|${c.departmentCode}|${c.section}`} className={TBODY_ROW}>
                      <th scope="row" className={`${TD} text-left font-medium`}>
                        {formatCohort(c)}
                      </th>
                      <td className={`${TD} text-right tabular-nums`}>{c.current}</td>
                      <td className={`${TD} text-right tabular-nums`}>
                        {c.activeLast7Days}
                        {c.current > 0 ? (
                          <span className="text-text-secondary"> ({Math.round((100 * c.activeLast7Days) / c.current)}%)</span>
                        ) : null}
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>{c.total}</td>
                      <td className={`${TD} whitespace-nowrap text-right`}>
                        <Link href={studentsHref(c) as never} className="font-medium text-primary hover:underline">
                          Students<span className="sr-only"> in {formatCohort(c)}</span>
                        </Link>
                        {c.key ? (
                          <>
                            <span aria-hidden className="px-1.5 text-muted">
                              ·
                            </span>
                            <Link
                              href={`/admin/reports?cohort=${encodeURIComponent(c.key)}` as never}
                              className="font-medium text-primary hover:underline"
                            >
                              Report<span className="sr-only"> for {formatCohort(c)}</span>
                            </Link>
                          </>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          </div>
        )}
      </Card>
    </>
  );
}

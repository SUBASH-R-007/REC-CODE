import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, Card, CardHeader } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { formatCampusDateTime } from "@/lib/help/copy";
import { getNamedCohort, MEMBER_PAGE } from "@/server/queries/admin-cohorts";
import {
  AccountStatusBadge,
  AdminPageHeader,
  TableFrame,
  TBODY_ROW,
  TD,
  TH,
  THEAD_ROW,
  formatDate,
} from "@/components/admin/admin-ui";
import {
  AddClassToCohortForm,
  AddCohortMembersForm,
  DeleteNamedCohortForm,
  EditNamedCohortForm,
  RemoveCohortMemberButton,
} from "@/components/admin/cohorts/named-cohort-forms";

export const metadata: Metadata = { title: "Cohort" };

type Params = Promise<{ id: string }>;

/**
 * One named cohort (December 2026): its students in the viewer's scope, the
 * papers set for it, and the ways to fill, rename or delete it. Members
 * outside the viewer's scope are counted and never listed.
 */
export default async function AdminNamedCohortPage({ params }: { params: Params }) {
  const { scope } = await requireAdminScopePage();
  const { id } = await params;
  const cohort = await getNamedCohort(scope, id);
  if (!cohort) notFound();
  const hidden = cohort.membersTotal - cohort.membersInScope;

  return (
    <>
      <AdminPageHeader
        title={cohort.name}
        back={{ href: "/admin/cohorts", label: "All cohorts" }}
        description={
          cohort.description ??
          `${cohort.membersInScope} ${cohort.membersInScope === 1 ? "student" : "students"} in your scope.`
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Add students by roll number or email" />
          <div className="px-5 pb-5 pt-3">
            <AddCohortMembersForm cohortId={cohort.id} />
          </div>
        </Card>
        <Card>
          <CardHeader title="Add a whole class" />
          <div className="px-5 pb-5 pt-3">
            <AddClassToCohortForm cohortId={cohort.id} />
          </div>
        </Card>
      </div>

      <Card className="mt-6 overflow-hidden">
        <CardHeader
          title={`Students (${cohort.membersInScope})`}
          subtitle={
            hidden > 0
              ? `${hidden} more ${hidden === 1 ? "student is" : "students are"} in this cohort outside your scope, and not listed.`
              : "A student can be in any number of cohorts."
          }
        />
        {cohort.members.length === 0 ? (
          <p className="px-5 pb-5 pt-2 text-sm text-text-secondary">Nobody in your scope is in this cohort yet.</p>
        ) : (
          <div className="pb-4 pt-3">
            <TableFrame label="Students in this cohort">
              <table className="w-full text-sm">
                <caption className="sr-only">Students in this cohort, in your scope</caption>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>
                      Roll number
                    </th>
                    <th scope="col" className={TH}>
                      Name
                    </th>
                    <th scope="col" className={TH}>
                      Class
                    </th>
                    <th scope="col" className={TH}>
                      Status
                    </th>
                    <th scope="col" className={TH}>
                      Added
                    </th>
                    <th scope="col" className={TH}>
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {cohort.members.map((m) => (
                    <tr key={m.userId} className={TBODY_ROW}>
                      <th scope="row" className={`${TD} text-left font-mono text-xs`}>
                        <Link href={`/admin/students/${m.userId}` as never} className="text-primary hover:underline">
                          {m.collegeId}
                        </Link>
                      </th>
                      <td className={TD}>{m.name}</td>
                      <td className={TD}>
                        {[m.batchYear, m.departmentCode, m.section].filter((v) => v !== null).join(" · ") || "—"}
                      </td>
                      <td className={TD}>
                        <AccountStatusBadge status={m.status} />
                      </td>
                      <td className={TD}>{formatDate(m.addedAt)}</td>
                      <td className={`${TD} text-right`}>
                        <RemoveCohortMemberButton cohortId={cohort.id} userId={m.userId} label={m.name || m.collegeId} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
            {cohort.truncated ? (
              <p className="px-5 pt-3 text-xs text-text-secondary">
                Showing the first {MEMBER_PAGE} by roll number.
              </p>
            ) : null}
          </div>
        )}
      </Card>

      <Card className="mt-6">
        <CardHeader
          title={`Assessments set for it (${cohort.assessments})`}
          subtitle="Change who sits a paper on the paper's own page, under “Who sits it”."
        />
        {cohort.papers.length === 0 ? (
          <p className="px-5 pb-5 pt-2 text-sm text-text-secondary">No assessment is set for this cohort.</p>
        ) : (
          <ul className="space-y-2 px-5 pb-5 pt-3 text-sm">
            {cohort.papers.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2">
                <Link href={`/admin/assessments/${p.id}` as never} className="font-medium text-primary hover:underline">
                  {p.title}
                </Link>
                <Badge>{p.status}</Badge>
                <span className="text-text-secondary">opens {formatCampusDateTime(p.opensAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="Rename" />
          <div className="px-5 pb-5 pt-3">
            <EditNamedCohortForm cohortId={cohort.id} name={cohort.name} description={cohort.description} />
          </div>
        </Card>
        <Card>
          <CardHeader
            title="Delete"
            subtitle="Removes every student from it. Not possible while an assessment is set for it."
          />
          <div className="px-5 pb-5 pt-3">
            <DeleteNamedCohortForm cohortId={cohort.id} name={cohort.name} />
          </div>
        </Card>
      </div>
    </>
  );
}

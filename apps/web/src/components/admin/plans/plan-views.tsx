import Link from "@/components/link";
import { ExternalLink, ListChecks, Lock } from "lucide-react";
import type { StudyPlanKind } from "@recx/db";
import { ButtonLink, Card, CardBody, CardHeader, DifficultyBadge, EmptyState } from "@recx/design";
import type { AdminPlanDetail, AdminPlanRow, PickableProblem, PlanEnrolleeList } from "@/server/queries/admin-plans";
import { PLAN_KINDS, planHref } from "@/components/plans/kinds";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { BulkPlansBar } from "@/components/admin/bulk/list-bars";
import { SelectionProvider } from "@/components/admin/bulk/selection";
import { EnrolledFilterForm, EnrolledHeading, EnrolledPages, EnrolledSummary } from "@/components/admin/enrolled-list";
import { DuplicatePlanForm } from "@/components/admin/plans/duplicate-plan";
import { ADMIN_PLAN_PATH, PlanIndex, PlanStateBadges } from "@/components/admin/plans/plan-index";
import { AccountStatusBadge, TableFrame, TBODY_ROW, TD, TH, THEAD_ROW, formatDate } from "@/components/admin/admin-ui";
import { ItemPicker } from "@/components/admin/plans/item-picker";
import {
  EnrollByListForm,
  EnrollClassForm,
  EnrollCohortForm,
  EnrollmentModeForm,
  UnenrollStudentButton,
} from "@/components/admin/plans/plan-enrollment";
import { PlanMetaForm } from "@/components/admin/plans/plan-meta-form";
import { PlanStatusPanel } from "@/components/admin/plans/plan-status-panel";
import { SectionEditor } from "@/components/admin/plans/section-editor";

/**
 * The three plan screens shared by /admin/sheets and /admin/tracks (the
 * route fixes the kind). Each page.tsx runs its own guard and fetches; these
 * only render.
 */

export function PlanIndexView({ kind, plans }: { kind: StudyPlanKind; plans: AdminPlanRow[] }) {
  const cfg = PLAN_KINDS[kind];
  return (
    <>
      <AdminPageHeader
        title={cfg.title}
        description={`College-wide ${cfg.noun}s students see at ${cfg.basePath}. Enrolment figures count only your students.`}
        actions={<ButtonLink href={`${ADMIN_PLAN_PATH[kind]}/new`}>New {cfg.noun}</ButtonLink>}
      />
      <SelectionProvider rows={plans.map((p) => ({ id: p.id, label: p.title }))}>
        <div className="mb-4">
          <BulkPlansBar noun={cfg.noun} />
        </div>
        <Card className="overflow-hidden">
          {plans.length === 0 ? (
            <EmptyState
              icon={<ListChecks className="h-6 w-6" />}
              title={`No ${cfg.noun}s yet`}
              description={`Create a ${cfg.noun}, add sections and published problems, then publish it.`}
            />
          ) : (
            <div className="pb-4 pt-3">
              <PlanIndex kind={kind} plans={plans} noun={cfg.noun} />
            </div>
          )}
        </Card>
      </SelectionProvider>
    </>
  );
}

export function PlanNewView({ kind }: { kind: StudyPlanKind }) {
  const cfg = PLAN_KINDS[kind];
  return (
    <>
      <AdminPageHeader
        title={`New ${cfg.noun}`}
        back={{ href: ADMIN_PLAN_PATH[kind], label: cfg.title }}
        description={`A new ${cfg.noun} starts unpublished. Add sections and problems, then publish it.`}
      />
      <Card className="p-5">
        <PlanMetaForm mode="create" kind={kind} noun={cfg.noun} />
      </Card>
    </>
  );
}

/** What a sheet's page needs for enrolment; a track's page passes nothing. */
export interface PlanEnrollmentData {
  enrollees: PlanEnrolleeList;
  cohorts: ReadonlyArray<{ id: string; name: string }>;
}

export function PlanEditView({
  plan,
  problems,
  enrollment,
}: {
  plan: AdminPlanDetail;
  problems: PickableProblem[];
  enrollment?: PlanEnrollmentData;
}) {
  const cfg = PLAN_KINDS[plan.kind];
  const locked = plan.seedManaged;
  const staffEnrolled = plan.enrollmentMode === "STAFF";
  /** Problems in sections hidden from students: not in itemsTotal, which counts what students see. */
  const hiddenItems = plan.sections.filter((s) => s.hidden).reduce((n, s) => n + s.items.length, 0);
  return (
    <>
      <AdminPageHeader
        title={plan.title}
        back={{ href: ADMIN_PLAN_PATH[plan.kind], label: cfg.title }}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <PlanStateBadges published={plan.published} seedManaged={plan.seedManaged} staffEnrolled={staffEnrolled} />
            <span className="tabular-nums">
              {plan.itemsTotal} {plan.itemsTotal === 1 ? "problem" : "problems"}
              {hiddenItems > 0 ? ` (+${hiddenItems} in hidden sections)` : null} · {plan.enrolledInScope} of your students enrolled ·{" "}
              {plan.completedInScope} completed
            </span>
            {plan.published ? (
              <Link
                href={planHref(plan.kind, plan.slug) as never}
                className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden />
                View as a student
              </Link>
            ) : null}
          </span>
        }
        actions={
          <PlanStatusPanel
            planId={plan.id}
            published={plan.published}
            seedManaged={plan.seedManaged}
            itemsTotal={plan.itemsTotal}
            noun={cfg.noun}
          />
        }
      />
      {locked ? (
        <p role="note" className="mb-6 flex items-start gap-2 rounded-xl border border-info/30 bg-info-subtle px-4 py-3 text-sm text-info">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          Managed by the seed, so read-only here. Detach it from the seed to edit it.
        </p>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-5">
        <div className="space-y-6 lg:col-span-3">
          <Card>
            <CardHeader
              title="Sections and problems"
              subtitle={
                plan.kind === "SHEET"
                  ? "Students see the sections in this order. Hide a section to keep it from them until you show it."
                  : "Students see the sections in this order."
              }
            />
            <div className="px-5 pb-5 pt-4">
              <SectionEditor
                planId={plan.id}
                disabled={locked}
                sections={plan.sections}
                canHide={plan.kind === "SHEET"}
              />
            </div>
          </Card>
        </div>
        <div className="space-y-6 lg:col-span-2">
          <Card>
            <CardHeader title="Add problems" />
            <div className="px-5 pb-5 pt-4">
              <ItemPicker planId={plan.id} disabled={locked} sections={plan.sections.map((s) => ({ id: s.id, title: s.title }))} />
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer font-medium text-text-secondary">
                  Published problems ({problems.length})
                </summary>
                <ul className="scroll-thin mt-2 max-h-72 space-y-1 overflow-y-auto pr-1" tabIndex={0} aria-label="Published problems">
                  {problems.map((p) => (
                    <li key={p.displayCode} className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        <span className="font-mono text-xs">{p.displayCode}</span> {p.title}
                      </span>
                      <DifficultyBadge difficulty={p.difficulty} />
                    </li>
                  ))}
                </ul>
              </details>
            </div>
          </Card>
          {plan.kind === "SHEET" && enrollment ? (
            <Card>
              <CardHeader title="Enrollment" subtitle="Who puts students on this sheet." />
              <div className="px-5 pb-5 pt-4">
                <EnrollmentModeForm planId={plan.id} mode={plan.enrollmentMode} disabled={locked} />
              </div>
            </Card>
          ) : null}
          <Card>
            <CardHeader title="Details" />
            <div className="px-5 pb-5 pt-4">
              <PlanMetaForm
                mode="edit"
                kind={plan.kind}
                planId={plan.id}
                noun={cfg.noun}
                disabled={locked}
                initial={{
                  slug: plan.slug,
                  title: plan.title,
                  description: plan.description,
                  sortOrder: String(plan.sortOrder),
                }}
              />
            </div>
          </Card>
          <Card>
            <CardHeader title="Duplicate" />
            <div className="px-5 pb-5 pt-4">
              <DuplicatePlanForm planId={plan.id} title={plan.title} noun={cfg.noun} path={ADMIN_PLAN_PATH[plan.kind]} />
            </div>
          </Card>
        </div>
      </div>
      {plan.kind === "SHEET" && enrollment && staffEnrolled ? (
        <StaffEnrollmentSection planId={plan.id} disabled={locked} {...enrollment} />
      ) : null}
    </>
  );
}

/** A staff-enrolled sheet: the ways to enrol students, and who is on it (in the viewer's scope). */
function StaffEnrollmentSection({
  planId,
  disabled,
  enrollees,
  cohorts,
}: PlanEnrollmentData & { planId: string; disabled: boolean }) {
  const path = `${ADMIN_PLAN_PATH.SHEET}/${planId}`;
  return (
    <section aria-labelledby="sheet-enrol-heading" className="mt-6 space-y-6">
      <h2 id="sheet-enrol-heading" className="font-display text-lg font-semibold tracking-tight">
        Enroll students
      </h2>
      {disabled ? null : (
        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader title="By roll number or email" />
            <div className="px-5 pb-5 pt-3">
              <EnrollByListForm planId={planId} />
            </div>
          </Card>
          <Card>
            <CardHeader title="A whole class" />
            <div className="px-5 pb-5 pt-3">
              <EnrollClassForm planId={planId} />
            </div>
          </Card>
          <Card>
            <CardHeader title="A named cohort" />
            <div className="px-5 pb-5 pt-3">
              <EnrollCohortForm planId={planId} cohorts={cohorts} />
            </div>
          </Card>
        </div>
      )}
      <Card className="overflow-hidden">
        <CardHeader
          title={<EnrolledHeading>Enrolled students ({enrollees.enrolled.toLocaleString("en-IN")})</EnrolledHeading>}
          subtitle="Students in your scope, by roll number. Removing a student keeps their solved problems."
        />
        {enrollees.enrolled === 0 ? (
          <p className="px-5 pb-5 pt-2 text-sm text-text-secondary">Nobody in your scope is enrolled yet.</p>
        ) : (
          <CardBody className="space-y-4">
            <EnrolledFilterForm path={path} list={enrollees} />
            <EnrolledSummary path={path} list={enrollees} />
          </CardBody>
        )}
        {enrollees.rows.length === 0 ? null : (
          <div className="pb-4">
            <TableFrame label="Students enrolled in this sheet">
              <table className="relative w-full text-sm">
                <caption className="sr-only">
                  Students enrolled in this sheet, in your scope, page {enrollees.filters.page} of {enrollees.pageCount}
                </caption>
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
                      Progress
                    </th>
                    <th scope="col" className={TH}>
                      Status
                    </th>
                    <th scope="col" className={TH}>
                      Enrolled
                    </th>
                    <th scope="col" className={TH}>
                      <span className="sr-only">Remove</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {enrollees.rows.map((e) => (
                    <tr key={e.userId} className={TBODY_ROW}>
                      <th scope="row" className={`${TD} text-left font-mono text-xs`}>
                        <Link href={`/admin/students/${e.userId}` as never} className="text-primary hover:underline">
                          {e.collegeId}
                        </Link>
                      </th>
                      <td className={TD}>{e.name}</td>
                      <td className={TD}>
                        {[e.batchYear, e.departmentCode, e.section].filter((v) => v !== null).join(" · ") || "—"}
                      </td>
                      <td className={`${TD} tabular-nums`}>
                        {e.itemsDone} / {e.itemsTotal}
                        {e.completed ? <span className="ml-1.5 text-success">Completed</span> : null}
                      </td>
                      <td className={TD}>
                        <AccountStatusBadge status={e.status} />
                      </td>
                      <td className={`${TD} tabular-nums`}>{formatDate(e.enrolledAt)}</td>
                      <td className={`${TD} text-right`}>
                        {disabled ? null : <UnenrollStudentButton planId={planId} userId={e.userId} label={e.collegeId} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          </div>
        )}
        {enrollees.pageCount > 1 ? (
          <CardBody>
            <EnrolledPages path={path} list={enrollees} />
          </CardBody>
        ) : null}
      </Card>
    </section>
  );
}

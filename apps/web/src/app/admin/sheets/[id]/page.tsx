import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { parseEnrolledFilters } from "@/lib/admin/enrolled-filters";
import { getPlanForEdit, listPickableProblems, listPlanEnrollees } from "@/server/queries/admin-plans";
import { listNamedCohortOptions } from "@/server/queries/admin-cohorts";
import { PlanEditView } from "@/components/admin/plans/plan-views";

export const metadata: Metadata = { title: "Edit sheet" };

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Edit one sheet. A plan of the other kind, or an unknown id, is a 404. */
export default async function AdminEditSheetPage({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const { scope } = await requireAdminScopePage();
  const { id } = await params;
  const [plan, problems, enrollees, cohorts] = await Promise.all([
    getPlanForEdit(id, "SHEET", scope),
    listPickableProblems(),
    listPlanEnrollees(scope, id, parseEnrolledFilters(await searchParams)),
    listNamedCohortOptions(),
  ]);
  if (!plan) notFound();
  return <PlanEditView plan={plan} problems={problems} enrollment={{ enrollees, cohorts }} />;
}

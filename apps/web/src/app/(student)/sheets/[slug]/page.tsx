import type { Metadata } from "next";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { getCurrentUser } from "@/lib/auth/session";
import { getPublishedPlanMeta } from "@/components/plans/data";
import { isPlanSlug } from "@/components/plans/kinds";
import { PlanDetailView } from "@/components/plans/plan-detail";

type Params = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { slug } = await params;
  // Unpublished plans, and staff-enrolled sheets the viewer is not on, do
  // not leak their titles through metadata.
  const viewer = await getCurrentUser();
  const plan = isPlanSlug(slug) ? await getPublishedPlanMeta(slug, viewer?.id ?? null) : null;
  return { title: plan ? plan.title : "Study plan not found" };
}

export default async function SheetsPlanPage({ params }: Params) {
  const user = await requireStudentSectionPage("sheets");
  const { slug } = await params;
  return <PlanDetailView kind="SHEET" slug={slug} userId={user.id} />;
}

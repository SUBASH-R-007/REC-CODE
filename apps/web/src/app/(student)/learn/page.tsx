import type { Metadata } from "next";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { PlanIndex } from "@/components/plans/plan-index";

export const metadata: Metadata = { title: "Learning tracks" };

export default async function LearnPage() {
  const user = await requireStudentSectionPage("learn");
  return <PlanIndex kind="TRACK" userId={user.id} />;
}

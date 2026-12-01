import type { Metadata } from "next";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { PlanIndex } from "@/components/plans/plan-index";

export const metadata: Metadata = { title: "Sheets" };

export default async function SheetsPage() {
  const user = await requireStudentSectionPage("sheets");
  return <PlanIndex kind="SHEET" userId={user.id} />;
}

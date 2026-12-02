import { requireStudentSectionPage } from "@/lib/student-tabs";

/** A super-admin can hide this section from students (/super/settings/tabs); hidden, it answers 404 to them. */
export default async function PlacementSectionLayout({ children }: { children: React.ReactNode }) {
  await requireStudentSectionPage("placement");
  return <>{children}</>;
}

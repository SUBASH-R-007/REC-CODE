import { requireStudentSectionPage } from "@/lib/student-tabs";

/** A super-admin can hide this section from students (/super/settings/tabs); hidden, it answers 404 to them. */
export default async function CoursesSectionLayout({ children }: { children: React.ReactNode }) {
  await requireStudentSectionPage("courses");
  return <>{children}</>;
}

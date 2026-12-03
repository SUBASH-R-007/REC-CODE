import type { Metadata } from "next";
import { Card, CardBody, CardHeader } from "@recx/design";
import { formatCampusTime } from "@recx/shared";
import { STUDENT_SECTIONS, STUDENT_TABS_SETTING_KEY, parseStudentTabsSetting, type StudentSectionKey } from "@recx/shared/student-tabs";
import { requireSuperAdminPage } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { StudentTabsForm } from "@/components/super/student-tabs-form";
import { PageHeader } from "@/components/super/ui";

export const metadata: Metadata = { title: "Student tabs · Super-admin" };

/**
 * `/super/settings/tabs` — which sections students see. A hidden section
 * leaves the student sidebar, bottom bar, search and dashboard, and its pages
 * and actions refuse students. Staff still see everything.
 */
export default async function SuperStudentTabsPage() {
  await requireSuperAdminPage();
  const row = await db.platformSetting.findUnique({
    where: { key: STUDENT_TABS_SETTING_KEY },
    select: { value: true, updatedAt: true },
  });
  const { hidden } = parseStudentTabsSetting(row?.value);
  const sections = STUDENT_SECTIONS.map((s) => ({
    key: s.key as StudentSectionKey,
    label: s.label,
    description: s.description,
    routes: [...s.routes],
    requires: (s.requires as StudentSectionKey | null) ?? null,
  }));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Student tabs"
        description="Choose which sections students can see. Hiding Problems also hides Contests, Sheets, Learn, Revision and Bookmarks. Dashboard, Assessments, Profile and Notifications are always shown."
      />
      <Card>
        <CardHeader
          title="Sections"
          subtitle={row ? `Saved ${formatCampusTime(row.updatedAt)}` : "Never saved: every section is shown."}
        />
        <CardBody>
          <StudentTabsForm sections={sections} hidden={[...hidden]} />
        </CardBody>
      </Card>
    </div>
  );
}

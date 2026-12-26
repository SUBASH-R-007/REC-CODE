import type { Metadata } from "next";
import Link from "@/components/link";
import { BookOpenCheck } from "lucide-react";
import { Card, CardBody, CardHeader, EmptyState } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { listAdminCourses } from "@/server/queries/admin-courses";
import { AdminPageHeader, TableFrame, TBODY_ROW, TD, TH, THEAD_ROW, formatDate } from "@/components/admin/admin-ui";
import { CreateCourseForm } from "@/components/admin/courses/course-forms";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { BulkCoursesBar } from "@/components/admin/courses/bulk-courses";
import { CourseStatusBadge } from "@/components/admin/courses/course-badges";

export const metadata: Metadata = { title: "Courses" };

/** Every course; enrolment figures count the viewer's students only. */
export default async function AdminCoursesPage() {
  const { scope } = await requireAdminScopePage();
  const courses = await listAdminCourses(scope);
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Courses"
        description="Topics of learning material, quizzes and coding problems that staff enrol students in. Students cannot enrol themselves."
      />
      <SelectionProvider rows={courses.map((c) => ({ id: c.id, label: c.title }))}>
        <BulkCoursesBar />
        <Card>
          <CardHeader title="All courses" />
          {courses.length === 0 ? (
            <CardBody>
              <EmptyState icon={<BookOpenCheck className="h-7 w-7" aria-hidden />} title="No courses yet" description="Create the first one below." />
            </CardBody>
          ) : (
            <TableFrame label="Courses">
              <table className="w-full min-w-[44rem] text-sm">
                <caption className="sr-only">Every course</caption>
                <thead>
                  <tr className={THEAD_ROW}>
                    <th scope="col" className={TH}>
                      <SelectAllRows label="Select every course" />
                    </th>
                    <th scope="col" className={TH}>
                      Title
                    </th>
                    <th scope="col" className={TH}>
                      State
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Topics
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Items
                    </th>
                    <th scope="col" className={`${TH} text-right`}>
                      Your students enrolled
                    </th>
                    <th scope="col" className={TH}>
                      Updated
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {courses.map((c) => (
                    <tr key={c.id} className={TBODY_ROW}>
                      <td className={TD}>
                        <SelectRow id={c.id} />
                      </td>
                      <th scope="row" className={`${TD} text-left font-normal`}>
                        <Link href={`/admin/courses/${c.id}` as never} className="font-medium hover:text-primary hover:underline">
                          {c.title}
                        </Link>
                        <span className="block font-mono text-xs text-text-secondary">{c.slug}</span>
                      </th>
                      <td className={TD}>
                        <CourseStatusBadge status={c.status} />
                      </td>
                      <td className={`${TD} text-right tabular-nums`}>{c.topics}</td>
                      <td className={`${TD} text-right tabular-nums`}>{c.items}</td>
                      <td className={`${TD} text-right tabular-nums`}>
                        <Link href={`/admin/courses/${c.id}/students` as never} className="hover:text-primary hover:underline">
                          {c.enrolled}
                        </Link>
                      </td>
                      <td className={TD}>{formatDate(c.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableFrame>
          )}
        </Card>
      </SelectionProvider>
      <Card>
        <CardHeader title="New course" subtitle="It starts as a draft only staff can see." />
        <CardBody>
          <CreateCourseForm />
        </CardBody>
      </Card>
    </div>
  );
}

import type { Metadata } from "next";
import { Badge, EmptyState } from "@recx/design";
import { ListChecks } from "lucide-react";
import { requirePageRole } from "@/lib/auth/guards";
import { listMockPatternsForAdmin } from "@/server/queries/admin-aptitude";
import { MockRestrictedToggle, MockVisibilityToggle } from "@/components/admin/aptitude/mock-visibility-toggle";
import { AptitudeTabs } from "@/components/admin/aptitude/aptitude-tabs";
import { AdminPageHeader, TBODY_ROW, TD, TH, THEAD_ROW, TableFrame } from "@/components/admin/admin-ui";

export const metadata: Metadata = { title: "Full mocks" };

const minutes = (seconds: number) => Math.round(seconds / 60);

/**
 * `/admin/aptitude/mocks` — which full mocks students see (December 2026).
 *
 * No mock reaches a student until an admin adds it here. Each row says
 * whether today's published bank can fill the paper, because a mock the bank
 * cannot fill is one every student is told "cannot be prepared" — so the
 * button refuses it, and the reason is on the page before anyone presses it.
 */
export default async function AdminMockPatternsPage() {
  await requirePageRole("ADMIN", "SUPER_ADMIN");
  const patterns = await listMockPatternsForAdmin();
  const shown = patterns.filter((pattern) => pattern.visibleToStudents).length;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Full mocks"
        description={`${shown} of ${patterns.length} shown to students. A mock is hidden until you show it; hiding one stops new sittings, and a sitting already under way still finishes.`}
      />
      <AptitudeTabs active="mocks" />

      {patterns.length === 0 ? (
        <EmptyState
          icon={<ListChecks aria-hidden="true" />}
          title="No mocks yet"
          description="Mock patterns are added by the content script; none has been loaded on this server."
        />
      ) : (
        <TableFrame label="Full mocks">
          <table className="w-full text-sm">
            <caption className="sr-only">Every full mock, and whether students see it</caption>
            <thead className={THEAD_ROW}>
              <tr>
                <th className={TH}>Mock</th>
                <th className={TH}>Paper</th>
                <th className={TH}>Sittings</th>
                <th className={TH}>Students</th>
                <th className={TH}>
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {patterns.map((pattern) => (
                <tr key={pattern.id} className={TBODY_ROW}>
                  <td className={TD}>
                    <p className="font-medium">{pattern.name}</p>
                    <p className="text-xs text-muted">{pattern.funnelLabel}</p>
                    {pattern.fillProblem ? (
                      <p className="mt-1 max-w-md text-xs text-warning">
                        The bank cannot fill this yet. {pattern.fillProblem}
                      </p>
                    ) : null}
                  </td>
                  <td className={TD}>
                    {pattern._count.sections} section{pattern._count.sections === 1 ? "" : "s"},{" "}
                    {pattern.totalQuestions} questions, {minutes(pattern.totalTimeSec)} min
                  </td>
                  <td className={TD}>{pattern._count.attempts}</td>
                  <td className={TD}>
                    {pattern.status !== "PUBLISHED" ? (
                      <Badge tone="default">{pattern.status.toLowerCase()}</Badge>
                    ) : pattern.visibleToStudents ? (
                      <Badge tone="success">Shown</Badge>
                    ) : (
                      <Badge tone="default">Hidden</Badge>
                    )}
                    {pattern.restricted ? (
                      <div className="mt-1">
                        <Badge tone="warning">Restricted mode</Badge>
                      </div>
                    ) : null}
                  </td>
                  <td className={TD}>
                    {pattern.status === "PUBLISHED" ? (
                      <div className="flex flex-col items-start gap-2 whitespace-nowrap">
                        <MockVisibilityToggle
                          patternId={pattern.id}
                          visible={pattern.visibleToStudents}
                          disabled={!pattern.visibleToStudents && pattern.fillProblem !== null}
                        />
                        <MockRestrictedToggle patternId={pattern.id} restricted={pattern.restricted} />
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      )}
    </div>
  );
}

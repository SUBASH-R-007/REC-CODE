import Link from "@/components/link";
import { VerdictBadge } from "@recx/design";
import { displayFor } from "@/lib/judge/view";
import type { AdminSubmissionRow } from "@/server/queries/admin-submissions";
import { TableFrame, TBODY_ROW, TD, TH, THEAD_ROW, formatDateTime } from "@/components/admin/admin-ui";

export const ORIGIN_LABEL: Readonly<Record<string, string>> = {
  PRACTICE: "Practice",
  CONTEST: "Contest",
  ASSESSMENT: "Assessment",
  CUSTOM_RUN: "Custom run",
};

/** Submissions as metadata; the code is one click away, on its own audited page. */
export function SubmissionTable({
  rows,
  caption,
  current,
}: {
  rows: readonly AdminSubmissionRow[];
  caption: string;
  /** The submission being read: marked, not linked, and the student column is dropped. */
  current?: string;
}) {
  return (
    <TableFrame label={caption}>
      <table className="w-full min-w-[44rem] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className={THEAD_ROW}>
            <th scope="col" className={TH}>
              When
            </th>
            {current ? null : (
              <>
                <th scope="col" className={TH}>
                  Student
                </th>
                <th scope="col" className={TH}>
                  Problem
                </th>
              </>
            )}
            <th scope="col" className={TH}>
              Result
            </th>
            <th scope="col" className={`${TH} text-right`}>
              Tests
            </th>
            <th scope="col" className={TH}>
              Language
            </th>
            <th scope="col" className={TH}>
              Where
            </th>
            <th scope="col" className={TH}>
              <span className="sr-only">Code</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} className={TBODY_ROW} aria-current={s.id === current ? "true" : undefined}>
              <td className={`${TD} whitespace-nowrap`}>{formatDateTime(s.createdAt)}</td>
              {current ? null : (
                <>
                  <td className={TD}>
                    <Link href={`/admin/students/${s.student.id}` as never} className="font-medium hover:text-primary hover:underline">
                      {s.student.name}
                    </Link>
                    <span className="block font-mono text-xs text-text-secondary">{s.student.collegeId}</span>
                  </td>
                  <td className={TD}>
                    <span className="block font-mono text-xs">{s.problem.displayCode}</span>
                    <span className="block max-w-56 truncate text-xs text-text-secondary">{s.problem.title}</span>
                  </td>
                </>
              )}
              <td className={TD}>
                <VerdictBadge verdict={displayFor(s.status, s.verdict)} size="sm" />
              </td>
              <td className={`${TD} text-right tabular-nums`}>
                {s.passedCases}/{s.totalCases}
              </td>
              <td className={`${TD} whitespace-nowrap`}>{s.languageLabel}</td>
              <td className={TD}>{ORIGIN_LABEL[s.origin] ?? s.origin}</td>
              <td className={`${TD} whitespace-nowrap text-right`}>
                {s.id === current ? (
                  <span className="text-xs text-text-secondary">Shown above</span>
                ) : (
                  <Link href={`/admin/submissions/${s.id}` as never} prefetch={false} className="font-medium text-primary hover:underline">
                    View code<span className="sr-only">{` by ${s.student.name}, ${formatDateTime(s.createdAt)}`}</span>
                  </Link>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableFrame>
  );
}

import type { Metadata } from "next";
import Link from "@/components/link";
import { FileCode2 } from "lucide-react";
import { Button, Card, EmptyState, Input, Label, Select } from "@recx/design";
import { LANGUAGE_KEYS, VERDICTS, VERDICT_LABEL } from "@recx/shared";
import { describeScope, requireAdminScopePage } from "@/lib/auth/scope";
import { listStudentSubmissions, parseSubmissionFilters, SUBMISSION_ORIGINS, type SubmissionFilters } from "@/server/queries/admin-submissions";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { ORIGIN_LABEL, SubmissionTable } from "@/components/admin/submissions/submission-table";

export const metadata: Metadata = { title: "Submissions" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function href(f: SubmissionFilters, page: number): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...f, page })) {
    if (value !== undefined && !(key === "page" && value === 1)) params.set(key, String(value));
  }
  const query = params.toString();
  return query ? `/admin/submissions?${query}` : "/admin/submissions";
}

/** Every submission by a student in the viewer's scope, filtered from the URL. The code is on each one's own page. */
export default async function AdminSubmissionsPage({ searchParams }: { searchParams: SearchParams }) {
  const { scope } = await requireAdminScopePage();
  const f = parseSubmissionFilters(await searchParams);
  const { rows, hasNext } = await listStudentSubmissions(scope, f);
  const filtered = Object.entries(f).some(([key, value]) => key !== "page" && value !== undefined);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Submissions"
        description={`What your students handed in, newest first. Scope: ${describeScope(scope)}. Opening a submission's code is recorded in the audit log.`}
      />
      <Card className="p-5">
        <form method="get" action="/admin/submissions" role="search" aria-label="Filter submissions" className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <Label htmlFor="submissions-q">Student</Label>
              <Input id="submissions-q" name="q" defaultValue={f.q ?? ""} maxLength={100} placeholder="Roll number, email or name" autoComplete="off" />
            </div>
            <div>
              <Label htmlFor="submissions-problem">Problem</Label>
              <Input id="submissions-problem" name="problem" defaultValue={f.problem ?? ""} maxLength={100} placeholder="Code or title" autoComplete="off" />
            </div>
            <div>
              <Label htmlFor="submissions-verdict">Result</Label>
              <Select id="submissions-verdict" name="verdict" defaultValue={f.verdict ?? ""}>
                <option value="">Any result</option>
                {VERDICTS.map((v) => (
                  <option key={v} value={v}>
                    {VERDICT_LABEL[v]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="submissions-language">Language</Label>
              <Select id="submissions-language" name="language" defaultValue={f.language ?? ""}>
                <option value="">Any language</option>
                {LANGUAGE_KEYS.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="submissions-origin">Where</Label>
              <Select id="submissions-origin" name="origin" defaultValue={f.origin ?? ""}>
                <option value="">Anywhere</option>
                {SUBMISSION_ORIGINS.map((o) => (
                  <option key={o} value={o}>
                    {ORIGIN_LABEL[o]}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <Label htmlFor="submissions-from">From</Label>
              <Input id="submissions-from" name="from" type="date" defaultValue={f.from ?? ""} />
            </div>
            <div>
              <Label htmlFor="submissions-to">To</Label>
              <Input id="submissions-to" name="to" type="date" defaultValue={f.to ?? ""} />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
            {filtered ? (
              <Link href="/admin/submissions" className="text-sm text-primary underline-offset-2 hover:underline">
                Clear
              </Link>
            ) : null}
          </div>
        </form>
      </Card>
      <Card className="overflow-hidden">
        {rows.length === 0 ? (
          <EmptyState
            icon={<FileCode2 className="h-6 w-6" />}
            title={filtered ? "No submissions match" : "No submissions yet"}
            description={filtered ? "Change or clear the filters." : "Nobody in your scope has submitted anything."}
          />
        ) : (
          <div className="pb-4 pt-3">
            <SubmissionTable rows={rows} caption="Submissions by students in your scope" />
          </div>
        )}
      </Card>
      {f.page > 1 || hasNext ? (
        <nav aria-label="Submission pages" className="flex items-center justify-between text-sm">
          {f.page > 1 ? (
            <Link href={href(f, f.page - 1) as never} className="text-primary hover:underline">
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="tabular-nums text-text-secondary">Page {f.page}</span>
          {hasNext ? (
            <Link href={href(f, f.page + 1) as never} className="text-primary hover:underline">
              Older →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </div>
  );
}

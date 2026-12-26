import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge, ButtonLink, Card, CardBody, CardHeader, VerdictBadge } from "@recx/design";
import { displayFor } from "@/lib/judge/view";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { getStudentSubmission } from "@/server/queries/admin-submissions";
import { AdminPageHeader, formatDateTime } from "@/components/admin/admin-ui";
import { CodeButtons } from "@/components/admin/submissions/code-buttons";
import { ORIGIN_LABEL, SubmissionTable } from "@/components/admin/submissions/submission-table";
import { SourceView } from "@/components/workspace/source-view";

export const metadata: Metadata = { title: "Submitted code" };

type Params = Promise<{ id: string }>;

const EXTENSION: Readonly<Record<string, string>> = {
  c: "c",
  cpp: "cpp",
  csharp: "cs",
  go: "go",
  java: "java",
  javascript: "js",
  kotlin: "kt",
  python: "py",
  rust: "rs",
  sql: "sql",
  typescript: "ts",
};

/** One in-scope submission: its result, the code, and the student's other attempts. Opening it is audited. */
export default async function AdminSubmissionPage({ params }: { params: Params }) {
  const { user, scope } = await requireAdminScopePage();
  const { id } = await params;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) notFound();
  const s = await getStudentSubmission(user.id, scope, id);
  if (!s) notFound();
  const facts: ReadonlyArray<readonly [string, string]> = [
    ["Submitted", formatDateTime(s.createdAt)],
    ["Language", s.languageLabel],
    ["Tests passed", `${s.passedCases} of ${s.totalCases}`],
    ...(s.maxScore !== null ? ([["Score", `${s.score ?? 0} of ${s.maxScore}`]] as const) : []),
    ["Slowest test", s.maxTimeMs === null ? "—" : `${s.maxTimeMs} ms`],
    ["Most memory", s.maxMemoryKb === null ? "—" : `${Math.round(s.maxMemoryKb / 102.4) / 10} MB`],
    ["Problem revision", String(s.revision)],
  ];
  const fileName = `${s.student.collegeId}-${s.problem.displayCode}.${EXTENSION[s.editorLanguage] ?? "txt"}`;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={`${s.student.name} · ${s.problem.title}`}
        back={{ href: "/admin/submissions", label: "All submissions" }}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            <Link href={`/admin/students/${s.student.id}` as never} className="font-mono text-primary hover:underline">
              {s.student.collegeId}
            </Link>
            <span className="font-mono">{s.problem.displayCode}</span>
            <VerdictBadge verdict={displayFor(s.status, s.verdict)} size="sm" />
            <Badge tone="default">{ORIGIN_LABEL[s.origin] ?? s.origin}</Badge>
          </span>
        }
        actions={
          <ButtonLink href={`/admin/problems/${s.problem.id}`} variant="outline" size="sm">
            Open the problem
          </ButtonLink>
        }
      />
      <Card>
        <CardBody>
          <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs font-medium uppercase tracking-wide text-muted">{label}</dt>
                <dd className="tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </CardBody>
      </Card>

      <section aria-labelledby="submitted-code" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="submitted-code" className="font-display text-lg font-semibold">
            Submitted code
          </h2>
          {s.source !== null ? <CodeButtons source={s.source} fileName={fileName} /> : null}
        </div>
        {s.source !== null ? (
          <>
            <SourceView source={s.source} language={s.editorLanguage} label={`Code submitted by ${s.student.name}, ${s.languageLabel}`} />
            {s.cut ? <p className="text-xs text-warning">Only the first part of this very long program is shown.</p> : null}
          </>
        ) : (
          <p className="text-sm text-text-secondary">The code of this submission has been archived and is no longer in the database.</p>
        )}
      </section>

      {s.compileOutput ? (
        <section aria-labelledby="compile-output" className="space-y-2">
          <h2 id="compile-output" className="font-display text-lg font-semibold">
            Compiler output
          </h2>
          <pre tabIndex={0} aria-label="Compiler output" className="scroll-thin max-h-72 overflow-auto rounded-xl border border-border bg-surface p-3 text-xs">
            {s.compileOutput}
          </pre>
        </section>
      ) : null}

      <Card className="overflow-hidden">
        <CardHeader title="Attempts at this problem" subtitle={`By ${s.student.name}, newest first.`} />
        <div className="pb-4 pt-3">
          <SubmissionTable rows={s.attempts} caption={`Attempts by ${s.student.name}`} current={s.id} />
        </div>
      </Card>
    </div>
  );
}

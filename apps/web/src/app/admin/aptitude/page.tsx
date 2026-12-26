import type { Metadata } from "next";
import Link from "@/components/link";
import { ListChecks } from "lucide-react";
import { Badge, Button, ButtonLink, EmptyState } from "@recx/design";
import { APTITUDE_AREA_LABEL, type AptitudeArea, type AptitudeTopic } from "@recx/shared";
import { requirePageRole } from "@/lib/auth/guards";
import {
  APTITUDE_FILTER_OPTIONS,
  listAptitudeQuestions,
} from "@/server/queries/admin-aptitude";
import { editableAptitudeQuizOptions } from "@/server/queries/admin-aptitude-quizzes";
import { AptitudeTabs } from "@/components/admin/aptitude/aptitude-tabs";
import { BulkAptitudeBar } from "@/components/admin/bulk/list-bars";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { AdminPageHeader, TBODY_ROW, TD, TH, THEAD_ROW, TableFrame, formatDateTime } from "@/components/admin/admin-ui";

export const metadata: Metadata = { title: "Aptitude bank" };

type SearchParams = Promise<{
  area?: string | string[];
  topic?: string | string[];
  status?: string | string[];
  difficulty?: string | string[];
  kind?: string | string[];
  use?: string | string[];
  q?: string | string[];
  page?: string | string[];
}>;

const one = (value: string | string[] | undefined): string | undefined =>
  (Array.isArray(value) ? value[0] : value)?.trim() || undefined;

/**
 * `/admin/aptitude` — the question bank (Phase 7d).
 *
 * PAGED at 50, never a full render. SPEC §7: "Do not render 5,000 DOM rows.
 * Virtualise." The bank is sized at ~2,000 questions, and the sibling this
 * copies (`/admin/problems`) already settled the shape.
 *
 * Reads go through `server/queries/admin-aptitude.ts`, because an `/admin`
 * page may not import `@/lib/db` at all (`tests/repo/admin-scope.test.ts`
 * R9). The list carries no worked explanations: 50 rows is 50 rows, not 50
 * essays, and the one page that shows a key shows one question.
 *
 * How many published questions each topic has is on the Topics tab, which is
 * also where practice in a topic is hidden or restricted.
 */
export default async function AdminAptitudePage({ searchParams }: { searchParams: SearchParams }) {
  const actor = await requirePageRole("ADMIN", "SUPER_ADMIN");
  const params = await searchParams;

  const area = one(params.area);
  const topic = one(params.topic);
  const status = one(params.status);
  const difficulty = APTITUDE_FILTER_OPTIONS.difficulties.find((d) => d === one(params.difficulty));
  const kind = APTITUDE_FILTER_OPTIONS.kinds.find((k) => k === one(params.kind));
  const use = (["practice", "quiz"] as const).find((u) => u === one(params.use));
  const list = await listAptitudeQuestions({
    ...(area && APTITUDE_FILTER_OPTIONS.areas.includes(area as AptitudeArea) ? { area: area as AptitudeArea } : {}),
    ...(topic && APTITUDE_FILTER_OPTIONS.topics.some((t) => t.topic === topic)
      ? { topic: topic as AptitudeTopic }
      : {}),
    ...(status && (APTITUDE_FILTER_OPTIONS.statuses as readonly string[]).includes(status)
      ? { status: status as "DRAFT" }
      : {}),
    ...(difficulty ? { difficulty } : {}),
    ...(kind ? { kind } : {}),
    ...(use ? { use } : {}),
    ...(one(params.q) ? { q: one(params.q)! } : {}),
    page: Number(one(params.page) ?? "1") || 1,
  });
  const quizzes = await editableAptitudeQuizOptions();
  // A retired question has nothing left to change. Publishing is offered to a
  // super admin only (problems.lifecycle); the action checks again.
  const selectable = list.rows
    .filter((row) => row.status !== "RETIRED")
    .map((row) => ({ id: row.id, label: `${row.displayCode} (${row.status.toLowerCase().replace("_", " ")})` }));

  const link = (next: Record<string, string | undefined>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ area, topic, status, difficulty, kind, use, q: one(params.q), ...next })) {
      if (value) query.set(key, value);
    }
    const qs = query.toString();
    return qs.length > 0 ? `/admin/aptitude?${qs}` : "/admin/aptitude";
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Aptitude bank"
        description={`${list.total} question${list.total === 1 ? "" : "s"}. Published wording cannot change; retire a wrong question and add a new one.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href="/admin/aptitude/new" size="sm">
              New question
            </ButtonLink>
            <ButtonLink href="/admin/aptitude/import" size="sm" variant="secondary">
              Import a CSV
            </ButtonLink>
            {/* A plain anchor, not a Link: this is a download, and the route
                answers with Content-Disposition: attachment so a browser
                never renders an answer key inline. */}
            <a
              href="/api/admin/aptitude/export"
              download
              className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm font-medium"
            >
              Export the bank
            </a>
          </div>
        }
      />
      <AptitudeTabs active="questions" />

      <form className="flex flex-wrap items-end gap-3" method="get" action="/admin/aptitude">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Search</span>
          <input
            type="search"
            name="q"
            defaultValue={one(params.q) ?? ""}
            placeholder="A code or words from the question"
            className="h-9 w-64 rounded-md border border-border bg-surface px-3 text-sm"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Area</span>
          <select name="area" defaultValue={area ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Every area</option>
            {APTITUDE_FILTER_OPTIONS.areas.map((value) => (
              <option key={value} value={value}>
                {APTITUDE_AREA_LABEL[value]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Topic</span>
          <select name="topic" defaultValue={topic ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Every topic</option>
            {APTITUDE_FILTER_OPTIONS.topics.map((entry) => (
              <option key={entry.topic} value={entry.topic}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Status</span>
          <select name="status" defaultValue={status ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Every status</option>
            {APTITUDE_FILTER_OPTIONS.statuses.map((value) => (
              <option key={value} value={value}>
                {value.toLowerCase().replace("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Level</span>
          <select name="difficulty" defaultValue={difficulty ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Every level</option>
            {APTITUDE_FILTER_OPTIONS.difficulties.map((value) => (
              <option key={value} value={value}>
                {value.toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Kind</span>
          <select name="kind" defaultValue={kind ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Every kind</option>
            {APTITUDE_FILTER_OPTIONS.kinds.map((value) => (
              <option key={value} value={value}>
                {value.toLowerCase().replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-text-secondary">Used for</span>
          <select name="use" defaultValue={use ?? ""} className="h-9 rounded-md border border-border bg-surface px-2 text-sm">
            <option value="">Anything</option>
            <option value="practice">practice and quizzes</option>
            <option value="quiz">quizzes only</option>
          </select>
        </label>
        <Button type="submit" size="sm" variant="secondary">
          Filter
        </Button>
      </form>

      {list.rows.length === 0 ? (
        <EmptyState
          icon={<ListChecks aria-hidden="true" />}
          title="No questions match"
          description="Nothing matches those filters. Import a CSV or write a question."
        />
      ) : (
        <SelectionProvider rows={selectable}>
          <BulkAptitudeBar canPublish={actor.role === "SUPER_ADMIN"} quizzes={quizzes} />
          <TableFrame label="Aptitude questions">
            <table className="w-full text-sm">
              <caption className="sr-only">Every aptitude question in the bank that matches the filters</caption>
              <thead>
                <tr className={THEAD_ROW}>
                  <th className={TH}>
                    <SelectAllRows label="Select every question on this page that is not retired" />
                  </th>
                  <th className={TH}>Code</th>
                  <th className={TH}>Topic</th>
                  <th className={TH}>Kind and level</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Working</th>
                  <th className={TH}>Served</th>
                  <th className={TH}>Accuracy</th>
                  <th className={TH}>Updated</th>
                </tr>
              </thead>
              <tbody>
                {list.rows.map((row) => (
                  <tr key={row.id} className={TBODY_ROW}>
                    <td className={TD}>
                      <SelectRow id={row.id} />
                    </td>
                    <td className={TD}>
                      <Link href={`/admin/aptitude/${row.id}`} className="font-medium text-primary underline">
                        {row.displayCode}
                      </Link>
                    </td>
                    <td className={TD}>
                      <div>{row.topicLabel}</div>
                      <div className="text-xs text-muted">{APTITUDE_AREA_LABEL[row.area]}</div>
                    </td>
                    <td className={TD}>
                      <div>{row.kind.toLowerCase().replaceAll("_", " ")}</div>
                      <div className="text-xs text-muted">{row.difficulty.toLowerCase()}</div>
                    </td>
                    <td className={TD}>
                      <Badge tone={row.status === "PUBLISHED" ? "success" : row.status === "RETIRED" ? "default" : "info"}>
                        {row.status.toLowerCase().replace("_", " ")}
                      </Badge>
                      {row.quizOnly ? <div className="mt-1 text-xs text-muted">quizzes only</div> : null}
                    </td>
                    <td className={TD}>
                      {/* The explanation is mandatory at publish, so a draft with
                          none is a draft that cannot be published yet. */}
                      {row.hasExplanation ? (
                        <span className="text-text-secondary">Written</span>
                      ) : (
                        <span className="text-warning">Missing</span>
                      )}
                    </td>
                    <td className={TD}>{row.timesServed}</td>
                    <td className={TD}>
                      {row.accuracyPercent === null ? (
                        <span className="text-muted">—</span>
                      ) : (
                        <span>{row.accuracyPercent}%</span>
                      )}
                    </td>
                    <td className={TD}>{formatDateTime(row.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableFrame>
        </SelectionProvider>
      )}

      {list.pageCount > 1 ? (
        <nav className="flex items-center gap-3 text-sm" aria-label="Pages">
          {list.page > 1 ? (
            <Link href={link({ page: String(list.page - 1) })} className="text-primary underline">
              Previous
            </Link>
          ) : null}
          <span className="text-text-secondary">
            Page {list.page} of {list.pageCount}
          </span>
          {list.page < list.pageCount ? (
            <Link href={link({ page: String(list.page + 1) })} className="text-primary underline">
              Next
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}

import type { Metadata } from "next";
import Link from "@/components/link";
import { EyeOff, FilePlus2, GraduationCap, Lock, Upload } from "lucide-react";
import { ButtonLink, Card, cn, DifficultyBadge, EmptyState, Input, Select } from "@recx/design";
import { TOPICS, TOPIC_LABEL } from "@recx/shared";
import { REVIEW_STAGE_LABEL, REVIEW_STAGES } from "@recx/shared/authoring";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { PROBLEM_VISIBILITIES } from "@/lib/problems/visibility";
import { listCourseTopicOptions } from "@/server/queries/admin-courses";
import { listPlanSectionOptions } from "@/server/queries/admin-plans";
import { listAdminProblems, parseStage, PROBLEM_PAGE_SIZES } from "@/server/queries/admin-problems";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { BulkProblemsBar } from "@/components/admin/problems/bulk-problems";
import { StageBadge } from "@/components/admin/problems/stage-badge";
import { VisibilityToggle } from "@/components/admin/problems/draft-forms";

export const metadata: Metadata = { title: "Problems" };

/** The marker on a problem whose student access an admin locked (December 2026). */
const LOCKDOWN_LABEL = {
  RESTRICTED: "Restricted mode",
  SEB: "Safe Exam Browser",
  RECX: "REC Exam Browser",
} as const;

const LOCKDOWNS = ["NONE", "RESTRICTED", "SEB", "RECX"] as const;

const VISIBILITY_LABEL = { PUBLIC: "Shown to students", HIDDEN: "Hidden from students", COURSE: "Course only" } as const;

/** The value if it is one of the allowed ones, else null (a hand-typed URL is a filter not applied). */
function oneOf<T extends string>(allowed: readonly T[], value: string): T | null {
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

const DATE = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * Problem authoring: every problem with its live revision and open draft,
 * filterable by review stage (the review queue), title, difficulty, topic,
 * who can see it and how it opens. Ticked rows can be changed together
 * (December 2026).
 */
export default async function AdminProblemsPage({ searchParams }: { searchParams: SearchParams }) {
  const { user } = await requireAdminScopePage();
  const params = await searchParams;
  const stage = parseStage(first(params.stage));
  const q = first(params.q).slice(0, 100);
  const rawDifficulty = first(params.difficulty);
  const difficulty = rawDifficulty === "EASY" || rawDifficulty === "MEDIUM" || rawDifficulty === "HARD" ? rawDifficulty : null;
  const visibility = oneOf(PROBLEM_VISIBILITIES, first(params.visibility));
  const lockdown = oneOf(LOCKDOWNS, first(params.lockdown));
  const topic = oneOf(TOPICS, first(params.topic));
  const size = Number(first(params.size)) || PROBLEM_PAGE_SIZES[0];
  const page = Number(first(params.page)) || 1;
  const [list, courseTopics, planSections] = await Promise.all([
    listAdminProblems({ id: user.id, role: user.role }, { stage, q, difficulty, visibility, lockdown, topic, page, size }),
    listCourseTopicOptions(),
    listPlanSectionOptions(),
  ]);
  const filtered = Boolean(stage || q || difficulty || visibility || lockdown || topic);
  const pageHref = (n: number) => {
    const sp = new URLSearchParams();
    if (stage) sp.set("stage", stage);
    if (q) sp.set("q", q);
    if (difficulty) sp.set("difficulty", difficulty);
    if (visibility) sp.set("visibility", visibility);
    if (lockdown) sp.set("lockdown", lockdown);
    if (topic) sp.set("topic", topic);
    if (size !== PROBLEM_PAGE_SIZES[0]) sp.set("size", String(size));
    sp.set("page", String(n));
    return `/admin/problems?${sp.toString()}`;
  };
  const queue = [
    { stage: "DRAFT", label: "Drafts", count: list.queue.draft },
    { stage: "IN_REVIEW", label: "Waiting for review", count: list.queue.inReview },
    { stage: "APPROVED", label: "Approved, not published", count: list.queue.approved },
    { stage: "PUBLISHED", label: "Published", count: list.queue.published },
    { stage: "RETIRED", label: "Retired", count: list.queue.retired },
  ] as const;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Problems</h1>
          <p className="mt-1 text-sm text-text-secondary">
            Author, review, validate and publish. Tick problems in the list to change many at once.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink href="/admin/problems/import" variant="outline">
            <Upload className="h-4 w-4" aria-hidden />
            Import
          </ButtonLink>
          <ButtonLink href="/admin/problems/new">
            <FilePlus2 className="h-4 w-4" aria-hidden />
            New problem
          </ButtonLink>
        </div>
      </div>

      <nav aria-label="Review queue">
        <ul className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {queue.map((item) => (
            <li key={item.stage}>
              <Link
                href={`/admin/problems?stage=${item.stage}`}
                aria-current={stage === item.stage ? "page" : undefined}
                className={cn(
                  "block rounded-2xl border bg-surface p-4 shadow-card hover:border-primary/40",
                  // The current queue: a heavier border and a "Showing" line, not colour alone.
                  stage === item.stage ? "border-2 border-primary" : "border-border",
                )}
              >
                <span className="block text-xs font-medium uppercase tracking-wide text-muted">{item.label}</span>
                <span className="mt-1 block font-display text-2xl font-bold tabular-nums">{item.count}</span>
                {stage === item.stage ? <span className="mt-1 block text-xs font-semibold text-primary">Showing</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <form method="get" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 lg:items-end" role="search" aria-label="Filter problems">
        <div>
          <label htmlFor="problems-q" className="mb-1.5 block text-sm font-medium text-text">
            Search
          </label>
          <Input id="problems-q" name="q" defaultValue={q} placeholder="Title, slug or REC code" maxLength={100} />
        </div>
        <div>
          <label htmlFor="problems-stage" className="mb-1.5 block text-sm font-medium text-text">
            Stage
          </label>
          <Select id="problems-stage" name="stage" defaultValue={stage ?? ""}>
            <option value="">Any stage</option>
            {REVIEW_STAGES.filter((s) => s !== "SUPERSEDED").map((s) => (
              <option key={s} value={s}>
                {REVIEW_STAGE_LABEL[s]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="problems-difficulty" className="mb-1.5 block text-sm font-medium text-text">
            Difficulty
          </label>
          <Select id="problems-difficulty" name="difficulty" defaultValue={difficulty ?? ""}>
            <option value="">Any difficulty</option>
            <option value="EASY">Easy</option>
            <option value="MEDIUM">Medium</option>
            <option value="HARD">Hard</option>
          </Select>
        </div>
        <div>
          <label htmlFor="problems-topic" className="mb-1.5 block text-sm font-medium text-text">
            Topic
          </label>
          <Select id="problems-topic" name="topic" defaultValue={topic ?? ""}>
            <option value="">Any topic</option>
            {TOPICS.map((t) => (
              <option key={t} value={t}>
                {TOPIC_LABEL[t]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="problems-visibility" className="mb-1.5 block text-sm font-medium text-text">
            Who can see it
          </label>
          <Select id="problems-visibility" name="visibility" defaultValue={visibility ?? ""}>
            <option value="">Any</option>
            {PROBLEM_VISIBILITIES.map((v) => (
              <option key={v} value={v}>
                {VISIBILITY_LABEL[v]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="problems-lockdown" className="mb-1.5 block text-sm font-medium text-text">
            How it opens
          </label>
          <Select id="problems-lockdown" name="lockdown" defaultValue={lockdown ?? ""}>
            <option value="">Any</option>
            {LOCKDOWNS.map((l) => (
              <option key={l} value={l}>
                {l === "NONE" ? "Normal (any browser)" : LOCKDOWN_LABEL[l]}
              </option>
            ))}
          </Select>
        </div>
        <div>
          <label htmlFor="problems-size" className="mb-1.5 block text-sm font-medium text-text">
            Rows per page
          </label>
          <Select id="problems-size" name="size" defaultValue={String(size)}>
            {PROBLEM_PAGE_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </Select>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            className="h-10 rounded-xl border border-border-strong bg-surface px-4 text-sm font-medium text-text hover:bg-primary-subtle"
          >
            Filter
          </button>
          {filtered ? (
            <Link href="/admin/problems" className="text-sm text-primary underline-offset-2 hover:underline">
              Clear
            </Link>
          ) : null}
        </div>
      </form>

      <SelectionProvider rows={list.rows.map((p) => ({ id: p.id, label: `${p.displayCode} ${p.title}` }))}>
        <BulkProblemsBar targets={{ courseTopics, planSections }} canRetire={user.role === "SUPER_ADMIN"} />
        {list.rows.length === 0 ? (
          <EmptyState title="No problems match" description="Change the filters, create a problem, or import a package." />
        ) : (
          <Card className="p-0">
            <div role="region" tabIndex={0} aria-label="Problems" className="overflow-x-auto">
              <table className="w-full min-w-[50rem] text-sm">
                <caption className="sr-only">
                  Problems, page {list.page} of {list.pageCount} ({list.total} in all)
                </caption>
                <thead className="text-left text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th scope="col" className="py-3 pl-4">
                      <SelectAllRows label="Select every problem on this page" />
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Problem
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Difficulty
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Live
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Open revision
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Updated
                    </th>
                    <th scope="col" className="px-4 py-3">
                      Students
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {list.rows.map((p) => (
                    <tr key={p.id} className="border-t border-border">
                      <td className="py-3 pl-4 align-top">
                        <SelectRow id={p.id} />
                      </td>
                      <td className="px-4 py-3">
                        <Link href={`/admin/problems/${p.id}`} className="font-medium text-text hover:text-primary hover:underline">
                          {p.title}
                        </Link>
                        <div className="font-mono text-xs text-muted">
                          {p.displayCode} · {p.slug}
                        </div>
                        {p.lockdown !== "NONE" ? (
                          <span className="mt-1 inline-flex items-center gap-1 rounded-full bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary">
                            <Lock className="h-3 w-3" aria-hidden />
                            {LOCKDOWN_LABEL[p.lockdown]}
                          </span>
                        ) : null}
                        {p.visibility === "HIDDEN" ? (
                          <span className="mt-1 ml-1 inline-flex items-center gap-1 rounded-full bg-warning-subtle px-2 py-0.5 text-xs font-medium text-warning">
                            <EyeOff className="h-3 w-3" aria-hidden />
                            Hidden from students
                          </span>
                        ) : p.visibility === "COURSE" ? (
                          <span className="mt-1 ml-1 inline-flex items-center gap-1 rounded-full bg-primary-subtle px-2 py-0.5 text-xs font-medium text-primary">
                            <GraduationCap className="h-3 w-3" aria-hidden />
                            Course only
                          </span>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <DifficultyBadge difficulty={p.difficulty} />
                      </td>
                      <td className="px-4 py-3">
                        {p.status === "RETIRED" ? (
                          <StageBadge stage="RETIRED" />
                        ) : p.liveRevision !== null ? (
                          <span className="tabular-nums">Revision {p.liveRevision}</span>
                        ) : (
                          <span className="text-muted">Not published</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {p.open ? (
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span className="tabular-nums">r{p.open.revision}</span>
                            <StageBadge stage={p.open.stage} />
                          </span>
                        ) : (
                          <span className="text-muted">None</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-text-secondary">{DATE.format(p.updatedAt)}</td>
                      <td className="px-4 py-3">
                        {p.visibility === "COURSE" ? (
                          <Link href={`/admin/problems/${p.id}`} className="text-xs text-text-secondary hover:text-primary hover:underline">
                            Change
                          </Link>
                        ) : (
                          <VisibilityToggle problemId={p.id} hidden={p.visibility === "HIDDEN"} title={p.title} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </SelectionProvider>

      {list.pageCount > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-between text-sm">
          {list.page > 1 ? <Link href={pageHref(list.page - 1)}>← Previous</Link> : <span />}
          <span className="text-text-secondary tabular-nums">
            Page {list.page} of {list.pageCount}
          </span>
          {list.page < list.pageCount ? <Link href={pageHref(list.page + 1)}>Next →</Link> : <span />}
        </nav>
      )}
    </div>
  );
}

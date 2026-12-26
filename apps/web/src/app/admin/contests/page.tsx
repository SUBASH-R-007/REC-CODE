import type { Metadata } from "next";
import Link from "@/components/link";
import { Badge, ButtonLink, EmptyState } from "@recx/design";
import { requirePageRole } from "@/lib/auth/guards";
import { formatCampusDateTime } from "@/lib/help/copy";
import { KIND_LABEL, adminContestState, adminStateTone, formatDuration } from "@/components/contests/model";
import { BulkContestsBar } from "@/components/admin/bulk/list-bars";
import { SelectAllRows, SelectionProvider, SelectRow } from "@/components/admin/bulk/selection";
import { listAdminContests } from "@/server/queries/admin-contests";

export const metadata: Metadata = { title: "Contests" };

const TD = "px-3 py-2";

/**
 * Every contest, drafts included (staff see what students cannot), with the
 * archived ones on their own tab. Creating
 * a college-wide contest is SUPER_ADMIN only, which the action enforces;
 * this page offers the button to both and lets the action explain.
 */
export default async function AdminContestsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requirePageRole("ADMIN", "SUPER_ADMIN");
  const archived = (await searchParams).show === "archived";
  const contests = await listAdminContests(archived);

  return (
    <div>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-text">Contests</h1>
          <p className="mt-2 max-w-2xl text-text-secondary">
            A contest pins each problem at its published revision, so editing a problem later never changes what a
            contest asked or rescores anybody.
          </p>
        </div>
        <ButtonLink href="/admin/contests/new">New contest</ButtonLink>
      </header>

      <nav aria-label="Which contests" className="mt-6 flex gap-2 text-sm">
        {(
          [
            ["Current", "/admin/contests", !archived],
            ["Archived", "/admin/contests?show=archived", archived],
          ] as const
        ).map(([label, href, current]) => (
          <Link
            key={label}
            href={href}
            aria-current={current ? "page" : undefined}
            className={
              current
                ? "rounded-xl bg-primary px-3 py-2 font-medium text-primary-fg"
                : "rounded-xl border border-border px-3 py-2 text-text hover:bg-elevated"
            }
          >
            {label}
          </Link>
        ))}
      </nav>

      {contests.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            title={archived ? "No archived contests" : "No contests here"}
            description={
              archived
                ? "A contest that is over can be archived from its page or from the list."
                : "Create one, add its problems, then publish it so students can register."
            }
          />
        </div>
      ) : (
        <SelectionProvider key={String(archived)} rows={contests.map((c) => ({ id: c.id, label: c.title }))}>
          <div className="mt-6">
            <BulkContestsBar archived={archived} />
          </div>
          <div role="region" tabIndex={0} aria-label="Contests" className="mt-4 overflow-x-auto rounded-xl border border-border">
            <table className="min-w-full text-left text-sm">
              <caption className="sr-only">{archived ? "Archived contests" : "Current contests"}, latest start first</caption>
              <thead className="bg-elevated text-text-secondary">
                <tr>
                  <th scope="col" className={TD}>
                    <SelectAllRows label="Select every contest on this page" />
                  </th>
                  <th scope="col" className={TD}>
                    Contest
                  </th>
                  <th scope="col" className={TD}>
                    Status
                  </th>
                  <th scope="col" className={TD}>
                    Starts
                  </th>
                  <th scope="col" className={TD}>
                    Length
                  </th>
                  <th scope="col" className={TD}>
                    Problems
                  </th>
                  <th scope="col" className={TD}>
                    Registered
                  </th>
                </tr>
              </thead>
              <tbody>
                {contests.map((c) => (
                  <tr key={c.id} className="border-t border-border">
                    <td className={TD}>
                      <SelectRow id={c.id} />
                    </td>
                    <td className={TD}>
                      <Link className="text-primary underline-offset-2 hover:underline" href={`/admin/contests/${c.id}`}>
                        {c.title}
                      </Link>
                      <span className="block text-xs text-text-secondary">
                        {KIND_LABEL[c.kind]} · {c.isRated ? "rated" : "unrated"} ·{" "}
                        {c.visibility === "PUBLIC" ? "whole college" : "cohort"}
                      </span>
                    </td>
                    <td className={TD}>
                      <Badge tone={adminStateTone(adminContestState(c))}>{adminContestState(c)}</Badge>
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>{formatCampusDateTime(c.startsAt)}</td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {formatDuration(Math.round((c.endsAt.getTime() - c.startsAt.getTime()) / 60_000))}
                    </td>
                    <td className={`${TD} font-mono tabular-nums`}>{c.problems}</td>
                    <td className={`${TD} font-mono tabular-nums`}>{c.registrations}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SelectionProvider>
      )}
    </div>
  );
}

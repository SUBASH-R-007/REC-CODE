import type { Metadata } from "next";
import { Badge, Card, CardBody, CardHeader, EmptyState } from "@recx/design";
import {
  DEFAULT_INACTIVITY_POLICY,
  RESTRICTION_STAGE_ADMIN_LABEL,
  formatCampusTime,
  stageForCountedDays,
} from "@recx/shared";
import { requireSuperAdminPage } from "@/lib/auth/guards";
import { activeInactivityPolicies, inactivityPolicyVersions } from "@/server/queries/super-inactivity";
import { AutoDisableSwitch } from "@/components/super/auto-disable-switch";
import { EnforceSwitch } from "@/components/super/enforce-switch";
import { InactivityPolicyForm } from "@/components/super/inactivity-policy-form";
import { InactivityMasterSwitch } from "@/components/super/inactivity-master-switch";
import { PageHeader } from "@/components/super/ui";

export const metadata: Metadata = { title: "Inactivity policy · Super-admin" };

/**
 * `/super/settings/inactivity` — the thresholds, and the argument about them
 * (Phase 8b).
 *
 * SPEC §5 Phase 8 is titled "Inactivity as a policy engine, not a kill
 * switch", and the paragraph at the top of this page is that title argued
 * rather than asserted. It is product copy on purpose: the person who can
 * turn on automatic disabling reads the case against it on the same screen as
 * the switch, every time, and so does the next person who inherits the job.
 *
 * The page leads with what the live policy actually DOES to a student at each
 * rung, in days, because a table of four numbers tells a super-admin nothing
 * about the consequence they are choosing.
 */
export default async function SuperInactivityPage() {
  await requireSuperAdminPage();
  const [versions, active] = await Promise.all([inactivityPolicyVersions(), activeInactivityPolicies()]);
  const global = active.find((policy) => policy.batchYear === null && policy.departmentCode === null) ?? null;
  const live = global ?? active[0] ?? null;

  const scopeOf = (policy: { batchYear: number | null; departmentCode: string | null }) =>
    policy.batchYear === null && policy.departmentCode === null
      ? "Everyone"
      : [policy.batchYear ?? "every batch", policy.departmentCode ?? "every department"].join(" · ");

  return (
    <div className="space-y-8">
      <PageHeader
        title="Inactivity policy"
        description={
          <>
            What happens when a student stops practising.
          </>
        }
      />

      {/* Trial-run request: the whole ruleset on or off, first on the page. */}
      <Card>
        <CardHeader title="Inactivity rules" subtitle="One switch for every live policy." />
        <CardBody>
          <InactivityMasterSwitch
            live={active.length}
            enforcing={active.filter((policy) => policy.enforceEnabled).length}
          />
        </CardBody>
      </Card>

      {/* The "why", verbatim from docs/RUNBOOK.md §2. Not a comment, not a
          tooltip: the argument has to be where the decision is made. */}
      <Card>
        <CardHeader title="What this is for" />
        <CardBody className="space-y-3 text-sm">
          <p>
            Inactivity is made <strong>visible to a person who can help</strong>, not punished. The most the job does
            on its own is a pause that one solved problem undoes; automatic closing is off unless you turn it on.
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="What the live policy does"
          subtitle={live ? `Version ${live.version} · ${scopeOf(live)}` : "No policy is live"}
        />
        <CardBody>
          {live === null ? (
            <EmptyState
              title="No policy is live"
              description="The nightly job does nothing until a policy is live. Draft one below."
            />
          ) : (
            <div className="overflow-x-auto">
              {/* Phase 12w. Said before the ladder, because the ladder is
                  hypothetical while this is off and a reader who missed that
                  would read the table as a list of things happening tonight. */}
              {live.enforceEnabled ? null : (
                <p className="mb-4 rounded-lg border border-info/40 bg-info-subtle p-3 text-sm">
                  <strong>Report-only.</strong> Nobody is nudged, paused or told anything yet. See the report on the
                  scheduled jobs page.
                </p>
              )}
              <table className="w-full min-w-[34rem] border-collapse text-sm">
                <caption className="sr-only">What happens at each number of counted inactive days</caption>
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                    <th scope="col" className="py-2 pr-3">Counted days</th>
                    <th scope="col" className="py-2 pr-3">Stage</th>
                    <th scope="col" className="py-2">What the student notices</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    { days: live.nudgeAfterDays, says: "A nudge on the dashboard. Nothing else changes." },
                    { days: live.warnAfterDays, says: "The student is told, and so is their mentor." },
                    {
                      days: live.softRestrictAfterDays,
                      says: "Off the public leaderboard, no contest entry, no new XP on the boards. Signing in, reading problems, solving and sitting a scheduled assessment all still work.",
                    },
                    {
                      days: live.disableAfterDays,
                      says: live.autoDisableEnabled
                        ? "The account is closed by the nightly job."
                        : "Never reached: automatic disabling is switched off.",
                    },
                  ]
                    .filter((row) => row.days !== null)
                    .map((row) => (
                      <tr key={row.days} className="border-b border-border last:border-0">
                        <td className="py-2 pr-3 font-medium">{row.days}</td>
                        <td className="py-2 pr-3">
                          <Badge
                            tone={
                              stageForCountedDays(live, row.days!) === "DISABLED"
                                ? "danger"
                                : stageForCountedDays(live, row.days!) === "SOFT_RESTRICTED"
                                  ? "warning"
                                  : "info"
                            }
                          >
                            {RESTRICTION_STAGE_ADMIN_LABEL[stageForCountedDays(live, row.days!)]}
                          </Badge>
                        </td>
                        <td className="py-2">{row.says}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              <p className="mt-3 text-xs text-muted">
                Grace: {live.graceDays} day{live.graceDays === 1 ? "" : "s"} after a student is told before the next
                rung. A day counts as active with {live.minActivityPerDay} submission
                {live.minActivityPerDay === 1 ? "" : "s"} or solve{live.minActivityPerDay === 1 ? "" : "s"}.
                {live.excludeNonWorkingDays ? " Non-working days are skipped." : " Non-working days still count."}
                {live.excludeApprovedLeave ? " Approved leave is skipped." : " Approved leave still counts."}
              </p>
            </div>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Draft a new version"
          subtitle="Saving writes a new version; existing versions never change."
        />
        <CardBody>
          <InactivityPolicyForm seed={live ?? undefined} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Does the job act, or only report?"
          subtitle="Every policy starts report-only."
        />
        <CardBody>
          {live === null ? (
            <p className="text-sm text-text-secondary">
              No policy is live. Draft one first; it starts report-only.
            </p>
          ) : (
            <EnforceSwitch
              version={live.version}
              enabled={live.enforceEnabled}
              autoDisableEnabled={live.autoDisableEnabled}
              disableAfterDays={live.disableAfterDays}
            />
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Automatic disabling" />
        <CardBody>
          {live === null ? (
            <p className="text-sm text-text-secondary">
              No policy is live. Draft one first; automatic disabling starts off.
            </p>
          ) : (
            <AutoDisableSwitch
              version={live.version}
              enabled={live.autoDisableEnabled}
              disableAfterDays={live.disableAfterDays}
            />
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Every version"
          subtitle="Nothing here is ever deleted."
        />
        <CardBody>
          {versions.length === 0 ? (
            <EmptyState
              title="No versions yet"
              description={`Nothing drafted yet. Defaults: nudge ${DEFAULT_INACTIVITY_POLICY.nudgeAfterDays}, warn ${DEFAULT_INACTIVITY_POLICY.warnAfterDays}, pause ${DEFAULT_INACTIVITY_POLICY.softRestrictAfterDays}, with automatic disabling off.`}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] border-collapse text-sm">
                <caption className="sr-only">Every policy version written, newest first</caption>
                <thead>
                  <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-muted">
                    <th scope="col" className="py-2 pr-3">Version</th>
                    <th scope="col" className="py-2 pr-3">Scope</th>
                    <th scope="col" className="py-2 pr-3">Ladder</th>
                    <th scope="col" className="py-2 pr-3">Acts</th>
                    <th scope="col" className="py-2 pr-3">Auto-close</th>
                    <th scope="col" className="py-2">Written</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map((policy) => (
                    <tr key={policy.version} className="border-b border-border last:border-0">
                      <td className="py-2 pr-3 font-mono text-xs">
                        {policy.version}
                        {policy.isActive ? (
                          <Badge tone="success" className="ml-2">
                            live
                          </Badge>
                        ) : null}
                      </td>
                      <td className="py-2 pr-3">{scopeOf(policy)}</td>
                      <td className="py-2 pr-3 font-mono text-xs">
                        {[policy.nudgeAfterDays, policy.warnAfterDays, policy.softRestrictAfterDays, policy.disableAfterDays]
                          .map((days) => days ?? "—")
                          .join(" / ")}
                      </td>
                      <td className="py-2 pr-3">
                        {/* In words, never colour alone. */}
                        {policy.enforceEnabled ? (
                          <Badge tone="warning">acts</Badge>
                        ) : (
                          <span className="text-muted">reports only</span>
                        )}
                      </td>
                      <td className="py-2 pr-3">
                        {policy.autoDisableEnabled ? <Badge tone="danger">on</Badge> : <span className="text-muted">off</span>}
                      </td>
                      <td className="py-2 text-xs text-muted">{formatCampusTime(policy.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

import type { Metadata } from "next";
import { Card, CardBody, CardHeader } from "@recx/design";
import {
  AI_DAILY_LIMIT,
  AI_HELPER_SETTING_KEY,
  AI_MODEL_PRESETS,
  AI_PROVIDER_LABEL,
  AI_PROVIDER_NOTE,
  HINT_POLICY,
  formatCampusTime,
} from "@recx/shared";
import { countCollegeAsksToday } from "@/lib/ai/ask";
import { getAiRuntime } from "@/lib/ai/settings";
import { foldAiUsage } from "@/lib/ai/usage";
import { requireSuperAdminPage } from "@/lib/auth/guards";
import { db } from "@/lib/db";
import { AiHelperForm } from "@/components/super/ai-helper-form";
import { Notice, PageHeader } from "@/components/super/ui";

export const metadata: Metadata = { title: "AI helper · Super-admin" };

/**
 * `/super/settings/ai` — the assistant, and the switch that stops it.
 *
 * The page leads with what the helper actually does to a student, because a
 * dropdown of model names tells a super-admin nothing about the thing they
 * are turning on. Two facts belong above the form and nowhere else: a
 * student's draft code leaves the college when this is on, and a solve that
 * followed an answer stops counting as unassisted evidence of readiness.
 */
const AI_PROVIDERS_NOTE_LIST = (Object.keys(AI_PROVIDER_NOTE) as (keyof typeof AI_PROVIDER_NOTE)[]).map((provider) => ({
  provider,
  note: AI_PROVIDER_NOTE[provider],
}));

export default async function SuperAiPage() {
  await requireSuperAdminPage();
  const [runtime, row] = await Promise.all([
    getAiRuntime(),
    db.platformSetting.findUnique({
      where: { key: AI_HELPER_SETTING_KEY },
      select: { updatedAt: true },
    }),
  ]);
  const now = new Date();
  const since = new Date(now.getTime() - 30 * 86_400_000);
  const [asked, failed, students, usage, today] = await Promise.all([
    db.aiAssist.count({ where: { failed: false, askedAt: { gte: since } } }),
    db.aiAssist.count({ where: { failed: true, askedAt: { gte: since } } }),
    db.aiAssist.findMany({
      where: { failed: false, askedAt: { gte: since } },
      distinct: ["userId"],
      select: { userId: true },
    }),
    /**
     * Which models answered, and which failed (Phase 15g).
     *
     * A super-admin may now name any model, which is only half a decision
     * without a way to see what the last one did. `AiAssist.modelId` has
     * recorded the model that answered since Phase 12b and nothing read it
     * back; with a closed catalogue of four that was almost information,
     * and with a free field it is the feedback loop. It also survives the
     * switch: the row from the model that was in use last week is still
     * here next to the new one.
     */
    db.aiAssist.groupBy({
      by: ["modelId", "failed"],
      where: { askedAt: { gte: since } },
      _count: { _all: true },
      _max: { askedAt: true },
    }),
    // The day's spend against the ceiling (Phase 15j). The same count the
    // student path uses, so the page and the refusal cannot disagree.
    countCollegeAsksToday(now),
  ]);
  const collegeLeft = Math.max(0, runtime.setting.dailyPerCollege - today);

  const models = foldAiUsage(
    usage.map((row) => ({
      modelId: row.modelId,
      failed: row.failed,
      count: row._count._all,
      lastAt: row._max.askedAt,
    })),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="AI helper"
        description="Lets a student ask for help on a practice problem. Never in contests or assessments."
      />

      {runtime.misconfiguration ? (
        <Notice tone="warning" title="The assistant cannot answer yet">
          {runtime.misconfiguration} Until that is fixed the helper is invisible to students, whatever this page says.
        </Notice>
      ) : null}

      <Card>
        <CardHeader title="How it works" />
        <CardBody className="space-y-3 text-sm">
          <p>
            It points at the bug or the missing idea and never writes more than three lines of code; longer code is
            removed from its answers.
          </p>
          <p>
            <strong>A student&apos;s own draft code leaves the college when this is on.</strong> Each question sends
            the problem statement, the draft, the last verdict and the failed sample — never hidden tests or who the
            student is.
          </p>
          <p>
            <strong>Using it makes a later first solve assisted</strong>, which earns assisted XP and does not count
            towards readiness.
          </p>
          <p>
            It unlocks after one judged submission or {HINT_POLICY.tier2.activeMinutes} minutes on the problem. Each
            student gets {AI_DAILY_LIMIT.min}–{AI_DAILY_LIMIT.max} questions a day, and the college ceiling below pauses
            it for everybody until midnight IST.
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Settings"
          subtitle={
            row
              ? `Saved ${formatCampusTime(row.updatedAt)}`
              : "Never saved. Defaults shown; the assistant is off."
          }
        />
        <CardBody>
          <AiHelperForm initial={runtime.setting} endpoints={runtime.endpoints} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="The model"
          subtitle="Any model the provider publishes."
        />
        <CardBody className="space-y-3 text-sm">
          <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-[auto_1fr]">
            <dt className="font-medium">In use</dt>
            <dd>
              {runtime.model ? (
                <>
                  <span className="font-mono text-xs">{runtime.model.id}</span>{" "}
                  <span className="text-text-secondary">via {AI_PROVIDER_LABEL[runtime.setting.provider]}</span>
                  {runtime.model.baseUrl ? (
                    <span className="text-text-secondary"> at {runtime.model.baseUrl}</span>
                  ) : null}
                </>
              ) : (
                <span className="text-text-secondary">Nothing this deployment can reach — see above.</span>
              )}
            </dd>
            <dt className="font-medium">Addresses allowed</dt>
            <dd className="text-text-secondary">
              {runtime.endpoints.length > 0 ? (
                <span className="font-mono text-xs">{runtime.endpoints.join(", ")}</span>
              ) : (
                "None. Set AI_BASE_URL on the server (comma-separated) to allow an OpenAI-compatible endpoint."
              )}
            </dd>
          </dl>
          <p className="text-text-secondary">
            The API key and the allowed addresses (<code className="font-mono text-xs">AI_BASE_URL</code>) are set on
            the server, not here.
          </p>
          <ul className="space-y-2">
            {AI_PROVIDERS_NOTE_LIST.map(({ provider, note }) => (
              <li key={provider}>
                <span className="font-medium">{AI_PROVIDER_LABEL[provider]}</span>{" "}
                <span className="text-text-secondary">{note}</span>
              </li>
            ))}
          </ul>
          <p className="text-text-secondary">
            Suggested, not required:{" "}
            {AI_MODEL_PRESETS.map((preset) => preset.label).join(", ")}.
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Today"
          subtitle="Resets at midnight IST."
        />
        <CardBody>
          <p className="text-sm">
            <strong>
              {today} of {runtime.setting.dailyPerCollege}
            </strong>{" "}
            questions answered across the college today.{" "}
            {collegeLeft === 0 ? (
              <span className="text-warning">
                Used up until midnight IST. Raise the ceiling above to resume today.
              </span>
            ) : (
              <span className="text-text-secondary">{collegeLeft} left before it rests for the day.</span>
            )}
          </p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="The last 30 days" subtitle="Counts by model, never the questions." />
        <CardBody>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-3">
            <div>
              <dt className="inline font-medium">Answered </dt>
              <dd className="inline">{asked}</dd>
            </div>
            <div>
              <dt className="inline font-medium">Failed </dt>
              <dd className="inline">{failed}</dd>
            </div>
            <div>
              <dt className="inline font-medium">Students who asked </dt>
              <dd className="inline">{students.length}</dd>
            </div>
          </dl>

          {models.length > 0 ? (
            <table className="mt-4 w-full text-left text-sm">
              <caption className="sr-only">
                Questions answered and failed in the last 30 days, by the model that answered
              </caption>
              <thead>
                <tr className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <th scope="col" className="py-1 pr-4 font-medium">
                    Model
                  </th>
                  <th scope="col" className="py-1 pr-4 font-medium">
                    Answered
                  </th>
                  <th scope="col" className="py-1 pr-4 font-medium">
                    Failed
                  </th>
                  <th scope="col" className="py-1 font-medium">
                    Last asked
                  </th>
                </tr>
              </thead>
              <tbody>
                {models.map((model) => (
                  <tr key={model.modelId} className="border-b border-border/50 last:border-0">
                    <th scope="row" className="py-1 pr-4 font-mono text-xs font-normal">
                      {model.modelId}
                    </th>
                    <td className="py-1 pr-4">{model.answered}</td>
                    <td className="py-1 pr-4">{model.failed}</td>
                    <td className="py-1 text-text-secondary">
                      {model.lastAt ? formatCampusTime(model.lastAt) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="mt-4 text-text-secondary">
              Nobody has asked yet.
            </p>
          )}
        </CardBody>
      </Card>
    </div>
  );
}

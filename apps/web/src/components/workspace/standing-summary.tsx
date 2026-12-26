"use client";

import { useEffect, useState } from "react";
import { ProgressBar } from "@recx/design";
import type { MetricSummary, StandingSummary } from "@recx/shared";

/**
 * "Beats 78% on time, 64% on memory", under an accepted practice verdict.
 *
 * The population, the floor and the arithmetic are Phase 17's
 * (`@recx/shared/solution-standing`); the distribution behind these two
 * numbers is on the submission page. This is the part a student should not
 * have to open another page for.
 */

function MetricTile({ heading, metric, bestNote }: { heading: string; metric: MetricSummary; bestNote: string }) {
  return (
    <div className="space-y-1.5 rounded-xl border border-border bg-background p-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-muted">{heading}</dt>
      <dd className="space-y-1.5">
        <p className="text-sm text-text-secondary">
          Beats{" "}
          <span className="font-display text-xl font-bold tracking-tight text-text tabular-nums">{metric.percent}%</span>{" "}
          of students
        </p>
        <div aria-hidden>
          <ProgressBar value={metric.percent} size="sm" label={heading} />
        </div>
        {metric.best && <p className="text-xs text-success">{bestNote}</p>}
      </dd>
    </div>
  );
}

/** The rendering alone, so it can be tested without a request. */
export function StandingSummaryView({ standing, language }: { standing: StandingSummary; language: string }) {
  if (!standing.ranked) {
    return (
      <p className="text-sm text-text-secondary">
        You will see how many students your time and memory beat once {standing.needed} other students have solved this
        in {language}. So far, {standing.peers === 0 ? "nobody else has" : `${standing.peers} ${standing.peers === 1 ? "has" : "have"}`}.
      </p>
    );
  }
  return (
    <div className="space-y-2">
      <dl className="grid gap-3 sm:grid-cols-2">
        <MetricTile heading="Time" metric={standing.time} bestNote="Nobody in this comparison is faster." />
        <MetricTile heading="Memory" metric={standing.space} bestNote="Nobody in this comparison uses less." />
      </dl>
      <p className="text-xs text-text-secondary">
        Compared with the fastest accepted solution of each of the {standing.peers} other students who solved this in{" "}
        {language}. It does not change your score or XP.
      </p>
    </div>
  );
}

/**
 * Fetches once per submission. A failure shows nothing: the verdict above is
 * the answer, and an error message about a decoration would only cast doubt
 * on it.
 */
export function StandingPanel({ submissionId, languageLabel }: { submissionId: string; languageLabel: string }) {
  const [loaded, setLoaded] = useState<{ id: string; standing: StandingSummary | null } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/submissions/${encodeURIComponent(submissionId)}/standing`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { standing: StandingSummary | null };
        setLoaded({ id: submissionId, standing: body.standing });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [submissionId]);

  // The previous submission's numbers must never sit under a new verdict.
  if (loaded === null || loaded.id !== submissionId || loaded.standing === null) return null;
  return <StandingSummaryView standing={loaded.standing} language={languageLabel.split(" (")[0] ?? languageLabel} />;
}

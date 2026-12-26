"use client";

import { useEffect, useId, useState } from "react";
import { Clock, MemoryStick } from "lucide-react";
import { ProgressBar, cn } from "@recx/design";
import type { MetricSummary, StandingBand, StandingSummary } from "@recx/shared";
import { formatMemoryKb, formatTimeMs } from "@/lib/judge/view";

/**
 * Under an accepted practice verdict: a Time card and a Memory card, each
 * with this run's reading and the share of students it beats, and the
 * distribution of whichever card is selected.
 *
 * The population, the floor and the arithmetic are Phase 17's
 * (`@recx/shared/solution-standing`). The submission page has the same
 * distribution as a table with its counts, beside the best and the middle
 * reading and the measured growth.
 */

type Metric = "time" | "space";

const METRICS: Readonly<
  Record<Metric, { heading: string; icon: typeof Clock; format: (value: number) => string; bestNote: string; measure: string }>
> = {
  time: {
    heading: "Time",
    icon: Clock,
    format: formatTimeMs,
    bestNote: "Nobody in this comparison is faster.",
    // The line above the cards shows the slowest single test, so the two
    // time figures have to be told apart in words.
    measure: "Time here is the CPU total over every test.",
  },
  space: {
    heading: "Memory",
    icon: MemoryStick,
    format: formatMemoryKb,
    bestNote: "Nobody in this comparison uses less.",
    measure: "Memory is the peak of any one test.",
  },
};

function MetricCard({
  metric,
  summary,
  selected,
  controls,
  onSelect,
}: {
  metric: Metric;
  summary: MetricSummary;
  selected: boolean;
  controls: string;
  onSelect: () => void;
}) {
  const { heading, icon: Icon, format } = METRICS[metric];
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-controls={controls}
      onClick={onSelect}
      className={cn(
        "rounded-xl border p-3 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/40",
        selected ? "border-primary bg-primary-subtle" : "border-border bg-background hover:border-border-strong",
      )}
    >
      <span className="flex items-center gap-1.5 text-sm text-text-secondary">
        <Icon className="h-4 w-4" aria-hidden />
        {heading}
      </span>
      <span className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-display text-xl font-bold tracking-tight text-text">{format(summary.mine)}</span>
        <span className="text-sm text-text-secondary">
          Beats <span className="font-display text-xl font-bold tracking-tight text-text">{summary.percent}%</span>
        </span>
      </span>
    </button>
  );
}

const students = (count: number) => `${count} ${count === 1 ? "student" : "students"}`;

function rangeOf(band: StandingBand, format: (value: number) => string): string {
  const from = format(band.from);
  const to = format(band.to);
  return from === to ? from : `${from} – ${to}`;
}

/**
 * How the students are spread, one column per band, with the column this run
 * falls in filled and named. Hovering a column reads it out on the line
 * above the plot, which otherwise describes the student's own.
 *
 * The plot is hidden from a screen reader and the same numbers follow it as
 * a table, so nothing here is available to a pointer alone.
 */
function Distribution({ metric, summary }: { metric: Metric; summary: MetricSummary }) {
  const { heading, format, bestNote, measure } = METRICS[metric];
  const [hovered, setHovered] = useState<number | null>(null);
  const { bands } = summary;
  const total = bands.reduce((sum, band) => sum + band.count, 0);
  const tallest = Math.max(...bands.map((band) => band.count), 1);
  const share = (count: number) => Math.round((count / Math.max(total, 1)) * 100);
  const mineAt = bands.findIndex((band) => band.mine);
  const shown = bands[hovered ?? mineAt];

  return (
    <div className="space-y-2 rounded-xl border border-border bg-background p-3">
      <p className="text-sm text-text-secondary" aria-hidden>
        {shown && (
          <>
            <span className="font-semibold text-text">{rangeOf(shown, format)}</span>: {students(shown.count)} (
            {share(shown.count)}%)
          </>
        )}
      </p>

      <div aria-hidden className="pt-5" onPointerLeave={() => setHovered(null)}>
        <div className="relative flex h-32 items-end border-b border-border-strong">
          {/* One gridline, at the height of the tallest column. */}
          <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-border" />
          <span className="pointer-events-none absolute -top-5 right-0 text-xs text-muted tabular-nums">
            {share(tallest)}% of students
          </span>
          {bands.map((band, k) => (
            // The whole slot is the hover target, so a short column is as easy to reach as a tall one.
            <div
              key={k}
              data-band={k}
              onPointerEnter={() => setHovered(k)}
              className={cn("flex h-full flex-1 items-end justify-center px-px", hovered === k && "bg-primary-subtle")}
            >
              <div
                className={cn("relative w-full max-w-6 rounded-t", band.mine ? "bg-primary" : "bg-border-strong")}
                style={{ height: band.count === 0 ? 0 : `max(3px, ${(band.count / tallest) * 100}%)` }}
              >
                {band.mine && (
                  <span className="absolute bottom-full left-1/2 mb-0.5 -translate-x-1/2 text-xs font-semibold text-text">
                    You
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
        <div className="mt-1 flex justify-between text-xs text-muted tabular-nums">
          <span>{format(bands[0]?.from ?? summary.mine)}</span>
          {bands.length > 1 && <span>{format(bands[bands.length >> 1]!.from)}</span>}
          {bands.length > 1 && <span>{format(bands[bands.length - 1]!.to)}</span>}
        </div>
      </div>

      <table className="sr-only">
        <caption>{heading} of every student compared, with your group marked</caption>
        <thead>
          <tr>
            <th scope="col">{heading}</th>
            <th scope="col">Students</th>
          </tr>
        </thead>
        <tbody>
          {bands.map((band, k) => (
            <tr key={k}>
              <th scope="row">{rangeOf(band, format)}</th>
              <td>
                {band.count}
                {band.mine ? " (yours)" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="text-xs text-text-secondary">
        {summary.best && <span className="font-medium text-text">{bestNote} </span>}
        {measure}
      </p>
    </div>
  );
}

/** The rendering alone, so it can be tested without a request. */
export function StandingSummaryView({ standing, language }: { standing: StandingSummary; language: string }) {
  const [metric, setMetric] = useState<Metric>("time");
  const chartId = useId();

  if (!standing.ranked) {
    return (
      <div className="space-y-2 rounded-xl border border-border bg-background p-3">
        <p className="text-sm text-text-secondary">
          You will see how many students your time and memory beat once {standing.needed} other students have solved
          this in {language}. So far,{" "}
          {standing.peers === 0 ? "nobody else has" : `${standing.peers} ${standing.peers === 1 ? "has" : "have"}`}.
        </p>
        <div aria-hidden>
          <ProgressBar value={standing.peers} max={standing.needed} size="sm" label="Students so far" />
        </div>
      </div>
    );
  }
  return (
    <section aria-label="Compared with other students" className="space-y-3">
      <div className="grid grid-cols-2 gap-3">
        {(["time", "space"] as const).map((key) => (
          <MetricCard
            key={key}
            metric={key}
            summary={standing[key]}
            selected={metric === key}
            controls={chartId}
            onSelect={() => setMetric(key)}
          />
        ))}
      </div>
      <div id={chartId}>
        {/* Keyed, so a hovered column of one metric is not read as the other's. */}
        <Distribution key={metric} metric={metric} summary={standing[metric]} />
      </div>
      <p className="text-xs text-text-secondary">
        Compared with the fastest accepted solution of each of the {standing.peers} other students who solved this in{" "}
        {language}. It does not change your score or XP.
      </p>
    </section>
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
  return (
    <StandingSummaryView
      key={submissionId}
      standing={loaded.standing}
      language={languageLabel.split(" (")[0] ?? languageLabel}
    />
  );
}

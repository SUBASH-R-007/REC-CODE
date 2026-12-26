"use client";

import { useMemo, useState } from "react";
import Link from "@/components/link";
import { Lock, Search } from "lucide-react";
import { Input, ProgressBar, cn } from "@recx/design";

export interface TopicRow {
  readonly slug: string;
  readonly label: string;
  readonly available: number;
  readonly done: number;
  readonly wrong: number;
  readonly accuracyPercent: number | null;
  readonly restricted: boolean;
}

/** The hub's topics, by area, with a search box; each says how far this student has got. */
export function TopicList({
  areas,
}: {
  areas: ReadonlyArray<{ readonly area: string; readonly label: string; readonly topics: readonly TopicRow[] }>;
}) {
  const [query, setQuery] = useState("");
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return areas.map((a) => ({ ...a, topics: a.topics.filter((t) => t.label.toLowerCase().includes(q)) })).filter((a) => a.topics.length > 0);
  }, [areas, query]);

  return (
    <div className="space-y-4">
      <div className="relative max-w-sm">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" aria-hidden />
        <Input type="search" aria-label="Find a topic" placeholder="Find a topic" value={query} onChange={(e) => setQuery(e.target.value)} className="pl-9" />
      </div>
      {shown.length === 0 ? <p className="text-sm text-text-secondary">No topic matches that.</p> : null}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        {shown.map((area) => (
          <section key={area.area} className="space-y-1 rounded-2xl border border-border bg-surface p-3">
            <div className="flex items-center justify-between gap-2 px-2 py-1">
              <h3 className="text-sm font-semibold">{area.label}</h3>
              <Link href={`/aptitude/practice?area=${area.area}`} className="shrink-0 whitespace-nowrap text-xs font-medium text-primary hover:underline">
                Mix them<span className="sr-only"> ({area.label})</span>
              </Link>
            </div>
            <ul>
              {area.topics.map((t) =>
                t.available === 0 ? (
                  <li key={t.slug} className="flex min-h-11 items-center justify-between gap-2 px-2 text-sm text-muted">
                    <span>{t.label}</span>
                    <span className="shrink-0 whitespace-nowrap text-xs">none yet</span>
                  </li>
                ) : (
                  <li key={t.slug}>
                    <Link href={`/aptitude/${t.slug}`} className="block space-y-1.5 rounded-xl px-2 py-2 hover:bg-elevated">
                      <span className="flex items-center justify-between gap-2 text-sm">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className="truncate">{t.label}</span>
                          {t.restricted ? (
                            <>
                              <Lock className="h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                              <span className="sr-only">(restricted mode)</span>
                            </>
                          ) : null}
                        </span>
                        <span className="shrink-0 text-xs text-text-secondary">
                          {t.done}/{t.available}
                          {t.accuracyPercent === null ? null : (
                            <span className={cn("ml-2 font-medium", t.accuracyPercent < 50 ? "text-warning" : "text-text")}>{t.accuracyPercent}%</span>
                          )}
                        </span>
                      </span>
                      <ProgressBar value={t.done} max={t.available} size="sm" label={`${t.label}: questions tried`} />
                    </Link>
                  </li>
                ),
              )}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

"use client";

import { createContext, useContext, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ActionResult } from "@/lib/errors";
import { BULK_CHUNK, type BulkFailure, type BulkOutcome } from "@/lib/admin/bulk";

/**
 * Tick rows on an admin list and do one thing to all of them (December
 * 2026). The table stays a server component: these are small client islands
 * that share one selection through context.
 *
 *   <SelectionProvider rows={…}>
 *     <…Bar />                       a BulkBar with the page's operations
 *     <table> … <SelectAllRows /> … <SelectRow id={…} /> … </table>
 *   </SelectionProvider>
 *
 * "Select all" means every selectable row on THIS page, which is what the
 * person can see.
 */

export interface SelectableRow {
  readonly id: string;
  /** What the row is called in a checkbox's name and in a failure list. */
  readonly label: string;
}

interface Selection {
  readonly rows: readonly SelectableRow[];
  readonly selected: ReadonlySet<string>;
  readonly pending: boolean;
  readonly progress: { readonly at: number; readonly of: number } | null;
  readonly report: BulkReport | null;
  toggle(id: string, on: boolean): void;
  setAll(on: boolean): void;
  clear(): void;
  run(verb: string, act: (ids: string[]) => Promise<ActionResult<BulkOutcome>>, options?: RunOptions): void;
}

interface RunOptions {
  /** Rows per request; the default suits anything that is not a single statement. */
  readonly chunk?: number;
  readonly onDone?: () => void;
}

interface BulkReport {
  /** Past tense: "published", "hidden from students". */
  readonly verb: string;
  readonly done: number;
  readonly failed: ReadonlyArray<BulkFailure & { readonly label: string }>;
  /** The run stopped: this many ticked rows were never tried. */
  readonly untried: number;
  readonly error: string | null;
}

const SelectionContext = createContext<Selection | null>(null);

export function useSelection(): Selection {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("Bulk controls must sit inside <SelectionProvider>.");
  return value;
}

export function SelectionProvider({ rows, children }: { rows: readonly SelectableRow[]; children: React.ReactNode }) {
  const router = useRouter();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [progress, setProgress] = useState<Selection["progress"]>(null);
  const [report, setReport] = useState<BulkReport | null>(null);
  const [pending, start] = useTransition();

  // A row that left this page (filtered away, published) cannot stay ticked.
  const selected = useMemo(() => new Set(rows.filter((r) => ticked.has(r.id)).map((r) => r.id)), [rows, ticked]);

  const run: Selection["run"] = (verb, act, options = {}) => {
    const chunk = options.chunk ?? BULK_CHUNK;
    // Taken now: a chunk that finishes may already take its rows off the page.
    const picked = rows.filter((r) => selected.has(r.id));
    const labels = new Map(picked.map((r) => [r.id, r.label]));
    setReport(null);
    setProgress({ at: 0, of: picked.length });
    start(async () => {
      let done = 0;
      let tried = 0;
      let error: string | null = null;
      const failed: Array<BulkFailure & { label: string }> = [];
      for (let i = 0; i < picked.length; i += chunk) {
        const ids = picked.slice(i, i + chunk).map((r) => r.id);
        let result: ActionResult<BulkOutcome>;
        try {
          result = await act(ids);
        } catch {
          result = { ok: false, error: "The connection was lost. Reload the page to see what was changed." };
        }
        if (!result.ok) {
          error = result.error;
          break;
        }
        tried += ids.length;
        done += result.data.done;
        for (const f of result.data.failed) failed.push({ ...f, label: labels.get(f.id) ?? f.id });
        setProgress({ at: tried, of: picked.length });
      }
      setProgress(null);
      setReport({ verb, done, failed, untried: picked.length - tried, error });
      // Keep ticked what did not go through, so it can be tried another way.
      setTicked(new Set([...failed.map((f) => f.id), ...picked.slice(tried).map((r) => r.id)]));
      if (error === null) options.onDone?.();
      router.refresh();
    });
  };

  const value: Selection = {
    rows,
    selected,
    pending,
    progress,
    report,
    toggle: (id, on) =>
      setTicked((current) => {
        const next = new Set(current);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    setAll: (on) => setTicked(on ? new Set(rows.map((r) => r.id)) : new Set()),
    clear: () => setTicked(new Set()),
    run,
  };
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

const BOX = "h-4 w-4 accent-primary";

/** One row's checkbox; nothing for a row that cannot be ticked. */
export function SelectRow({ id }: { id: string }) {
  const { rows, selected, pending, toggle } = useSelection();
  const row = rows.find((r) => r.id === id);
  if (!row) return null;
  return (
    <input
      type="checkbox"
      className={BOX}
      aria-label={`Select ${row.label}`}
      checked={selected.has(id)}
      disabled={pending}
      onChange={(event) => toggle(id, event.target.checked)}
    />
  );
}

export function SelectAllRows({ label = "Select every row on this page" }: { label?: string }) {
  const { rows, selected, pending, setAll } = useSelection();
  if (rows.length === 0) return null;
  const all = selected.size === rows.length;
  return (
    <input
      type="checkbox"
      className={BOX}
      aria-label={label}
      checked={all}
      disabled={pending}
      ref={(element) => {
        if (element) element.indeterminate = selected.size > 0 && !all;
      }}
      onChange={(event) => setAll(event.target.checked)}
    />
  );
}

/**
 * The bar above a list: how many rows are ticked, the operations while any
 * are, the progress of a run, and what happened to each row.
 */
export function BulkBar({ noun, hint, children }: { noun: string; hint: string; children: React.ReactNode }) {
  const { rows, selected, pending, progress, report, clear } = useSelection();
  const count = selected.size;
  if (rows.length === 0 && report === null) return null;
  return (
    <section aria-label={`Change the selected ${noun}s`} className="space-y-3 rounded-2xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <p className="text-sm font-medium tabular-nums">{count === 0 ? hint : `${count} ${noun}${count === 1 ? "" : "s"} selected`}</p>
        {count > 0 && !pending ? (
          <button type="button" onClick={clear} className="text-sm text-primary underline">
            Clear selection
          </button>
        ) : null}
      </div>
      {count > 0 || pending ? (
        <fieldset disabled={pending} className="space-y-3">
          <legend className="sr-only">What to do with them</legend>
          {children}
        </fieldset>
      ) : null}
      <div role="status" className="space-y-1 text-sm empty:hidden">
        {progress ? (
          <p className="tabular-nums text-text-secondary">
            Working… {progress.at} of {progress.of}
          </p>
        ) : null}
        {report ? <Report report={report} noun={noun} /> : null}
      </div>
    </section>
  );
}

function Report({ report, noun }: { report: BulkReport; noun: string }) {
  const plural = (n: number) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  return (
    <>
      {report.done > 0 || (report.failed.length === 0 && report.error === null) ? (
        <p className="text-success">
          {plural(report.done)} {report.verb}.
        </p>
      ) : null}
      {report.error ? (
        <p className="text-danger">
          {report.error}
          {report.untried > 0 ? ` ${plural(report.untried)} not tried.` : ""}
        </p>
      ) : null}
      {report.failed.length > 0 ? (
        <>
          <p className="text-warning">{plural(report.failed.length)} left as before:</p>
          <ul className="scroll-thin max-h-48 list-disc space-y-0.5 overflow-y-auto pl-5 text-xs text-text-secondary">
            {report.failed.map((f) => (
              <li key={f.id}>
                <span className="font-medium">{f.label}</span>: {f.message}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );
}

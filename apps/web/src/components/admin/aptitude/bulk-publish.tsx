"use client";

import { createContext, useContext, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@recx/design";
import { publishSelectedAptitudeQuestions } from "@/server/actions/super-aptitude";

/**
 * Tick questions on the bank list and publish them together (December 2026).
 *
 * SUPER_ADMIN only: the page renders none of this for anybody else, and the
 * action checks again. Only an unpublished row (draft or in review) gets a
 * checkbox; "select all" means every such row on THIS page, which is what
 * the person can see. The publish button sits behind its own confirmation,
 * because publishing is irreversible for every question ticked.
 *
 * The table stays a server component: these are small client islands that
 * share one selection through context.
 */

type Selection = {
  readonly selectable: readonly string[];
  readonly selected: ReadonlySet<string>;
  toggle(id: string, on: boolean): void;
  setAll(on: boolean): void;
  clear(): void;
};

const SelectionContext = createContext<Selection | null>(null);

function useSelection(): Selection {
  const value = useContext(SelectionContext);
  if (!value) throw new Error("Bulk publish controls must sit inside <BulkPublishProvider>.");
  return value;
}

export function BulkPublishProvider({
  selectable,
  children,
}: {
  /** Ids of the unpublished questions on this page. */
  selectable: readonly string[];
  children: React.ReactNode;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // A row that left this page (published, filtered away) cannot stay ticked.
  const live = new Set([...selected].filter((id) => selectable.includes(id)));
  const value: Selection = {
    selectable,
    selected: live,
    toggle: (id, on) =>
      setSelected((current) => {
        const next = new Set(current);
        if (on) next.add(id);
        else next.delete(id);
        return next;
      }),
    setAll: (on) => setSelected(on ? new Set(selectable) : new Set()),
    clear: () => setSelected(new Set()),
  };
  return <SelectionContext.Provider value={value}>{children}</SelectionContext.Provider>;
}

export function SelectQuestion({ id, label }: { id: string; label: string }) {
  const { selected, toggle } = useSelection();
  return (
    <input
      type="checkbox"
      aria-label={`Select ${label}`}
      checked={selected.has(id)}
      onChange={(event) => toggle(id, event.target.checked)}
    />
  );
}

export function SelectAllQuestions() {
  const { selectable, selected, setAll } = useSelection();
  if (selectable.length === 0) return null;
  const all = selected.size === selectable.length;
  return (
    <input
      type="checkbox"
      aria-label="Select every unpublished question on this page"
      checked={all}
      ref={(element) => {
        if (element) element.indeterminate = selected.size > 0 && !all;
      }}
      onChange={(event) => setAll(event.target.checked)}
    />
  );
}

type Failure = { questionId: string; displayCode: string; message: string };

export function BulkPublishBar() {
  const router = useRouter();
  const { selectable, selected, clear } = useSelection();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ published: number; failed: Failure[] } | null>(null);
  const [pending, start] = useTransition();
  const count = selected.size;

  if (selectable.length === 0 && outcome === null) return null;

  return (
    <section
      aria-label="Publish selected questions"
      className="space-y-2 rounded-md border border-warning/30 p-4"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-sm font-medium">
          {count === 0
            ? "Tick unpublished questions below to publish them together."
            : `${count} question${count === 1 ? "" : "s"} selected`}
        </p>
        {count > 0 ? (
          <button type="button" onClick={clear} className="text-sm text-primary underline">
            Clear selection
          </button>
        ) : null}
      </div>
      {count > 0 ? (
        <>
          <p className="text-xs text-muted">
            Publishes without a second reviewer. Every other check still applies, and a question that fails one stays
            where it was, with its reason. Once published, students can be scored on a question and its wording,
            options and answer can never change.
          </p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
              className="mt-0.5"
            />
            <span>I have checked these questions, their answer keys and their worked explanations myself.</span>
          </label>
          <Button
            size="sm"
            variant="secondary"
            loading={pending}
            disabled={!checked}
            onClick={() => {
              setError(null);
              setOutcome(null);
              const questionIds = [...selected];
              start(async () => {
                const result = await publishSelectedAptitudeQuestions({ questionIds, confirm: true });
                if (result.ok) {
                  setOutcome(result.data);
                  setChecked(false);
                  clear();
                  router.refresh();
                } else setError(result.error ?? "That did not work.");
              });
            }}
          >
            Publish {count} selected
          </Button>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {outcome ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="text-success">
            Published {outcome.published} question{outcome.published === 1 ? "" : "s"}.
          </p>
          {outcome.failed.length > 0 ? (
            <>
              <p className="text-warning">{outcome.failed.length} not published:</p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-text-secondary">
                {outcome.failed.map((failure) => (
                  <li key={failure.questionId}>
                    {failure.displayCode}: {failure.message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

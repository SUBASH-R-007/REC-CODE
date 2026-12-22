"use client";

import { useState } from "react";
import { Button, Field, Input, Select } from "@recx/design";
import type { ActionResult } from "@/lib/errors";
import type { BulkOutcome } from "@/lib/admin/bulk";
import { BulkBar, useSelection } from "@/components/admin/bulk/selection";

/**
 * The operations of one list, described as data: pick one, fill in what it
 * needs, confirm if it cannot be taken back, apply. Every list page builds
 * its bar from this, so they all look and behave the same.
 */

export interface OperationInput {
  /** The value of the operation's own select, or "". */
  readonly choice: string;
  /** The typed reason or comment, trimmed, or "". */
  readonly text: string;
  /** The names of the ticked switches. */
  readonly flags: ReadonlySet<string>;
}

export interface Operation {
  readonly value: string;
  readonly label: string;
  readonly group: string;
  /** Shown under the controls once chosen. */
  readonly explain: string;
  /** Past tense, for the result line. */
  readonly done: string;
  readonly choice?: {
    readonly label: string;
    readonly options: ReadonlyArray<{ readonly value: string; readonly label: string; readonly group?: string }>;
    /** Said instead of the select when there is nothing to choose. */
    readonly empty: string;
  };
  readonly text?: { readonly label: string; readonly min: number; readonly max: number };
  readonly flags?: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  /** A statement the person must tick before Apply works. */
  readonly confirm?: string;
  readonly danger?: boolean;
  readonly chunk?: number;
  run(ids: string[], input: OperationInput): Promise<ActionResult<BulkOutcome>>;
}

export function OperationPicker({ noun, hint, operations }: { noun: string; hint: string; operations: readonly Operation[] }) {
  const { selected, pending, run } = useSelection();
  const [value, setValue] = useState("");
  const [choice, setChoice] = useState("");
  const [text, setText] = useState("");
  const [flags, setFlags] = useState<ReadonlySet<string>>(new Set());
  const [confirmed, setConfirmed] = useState(false);
  const op = operations.find((o) => o.value === value) ?? null;
  const groups = [...new Set(operations.map((o) => o.group))];

  const pick = (next: string) => {
    setValue(next);
    setChoice("");
    setText("");
    setFlags(new Set());
    setConfirmed(false);
  };

  const ready =
    op !== null &&
    (op.choice === undefined || choice !== "") &&
    (op.text === undefined || text.trim().length >= op.text.min) &&
    (op.confirm === undefined || confirmed);

  return (
    <BulkBar noun={noun} hint={hint}>
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[14rem]">
          <Field label="Action" htmlFor="bulk-operation">
            <Select id="bulk-operation" value={value} onChange={(e) => pick(e.target.value)}>
              <option value="">Choose what to do…</option>
              {groups.map((group) => (
                <optgroup key={group} label={group}>
                  {operations
                    .filter((o) => o.group === group)
                    .map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </Field>
        </div>
        {op?.choice ? (
          op.choice.options.length === 0 ? (
            <p className="pb-2 text-sm text-warning">{op.choice.empty}</p>
          ) : (
            <div className="min-w-[14rem] max-w-md flex-1">
              <Field label={op.choice.label} htmlFor="bulk-choice">
                <Select id="bulk-choice" value={choice} onChange={(e) => setChoice(e.target.value)}>
                  <option value="">Choose…</option>
                  <ChoiceOptions options={op.choice.options} />
                </Select>
              </Field>
            </div>
          )
        ) : null}
        {op?.text ? (
          <div className="min-w-[16rem] flex-1">
            <Field label={op.text.label} htmlFor="bulk-text">
              <Input id="bulk-text" value={text} maxLength={op.text.max} onChange={(e) => setText(e.target.value)} />
            </Field>
          </div>
        ) : null}
      </div>
      {op ? (
        <>
          <p className="text-xs text-text-secondary">{op.explain}</p>
          {op.flags?.map((flag) => (
            <label key={flag.name} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-primary"
                checked={flags.has(flag.name)}
                onChange={(e) => {
                  const next = new Set(flags);
                  if (e.target.checked) next.add(flag.name);
                  else next.delete(flag.name);
                  setFlags(next);
                }}
              />
              <span>{flag.label}</span>
            </label>
          ))}
          {op.confirm ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4 accent-primary"
                checked={confirmed}
                onChange={(e) => setConfirmed(e.target.checked)}
              />
              <span>{op.confirm}</span>
            </label>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant={op.danger ? "danger" : "primary"}
            loading={pending}
            disabled={!ready || selected.size === 0}
            onClick={() =>
              run(op.done, (ids) => op.run(ids, { choice, text: text.trim(), flags }), {
                ...(op.chunk ? { chunk: op.chunk } : {}),
                onDone: () => pick(""),
              })
            }
          >
            Apply to {selected.size} {noun}
            {selected.size === 1 ? "" : "s"}
          </Button>
        </>
      ) : null}
    </BulkBar>
  );
}

function ChoiceOptions({ options }: { options: ReadonlyArray<{ value: string; label: string; group?: string }> }) {
  const groups = [...new Set(options.map((o) => o.group))];
  return groups.map((group) => {
    const items = options
      .filter((o) => o.group === group)
      .map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ));
    return group === undefined ? (
      items
    ) : (
      <optgroup key={group} label={group}>
        {items}
      </optgroup>
    );
  });
}

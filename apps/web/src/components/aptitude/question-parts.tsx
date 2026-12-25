"use client";

import { useEffect, type RefObject } from "react";
import { cn } from "@recx/design";

/** The pieces every aptitude question is drawn from: practice, a quiz, and its review (December 2026). */

export const optionLetter = (index: number) => String.fromCharCode(65 + index);

export function PassagePanel({ passage }: { passage: { readonly title: string; readonly body: string } }) {
  return (
    <section
      // One region with a name, reachable from the question.
      role="region"
      aria-label={`Passage: ${passage.title}`}
      tabIndex={0}
      className="max-h-80 overflow-y-auto rounded-xl border border-border bg-surface p-4"
    >
      <h3 className="mb-2 text-sm font-semibold">{passage.title}</h3>
      <p className="whitespace-pre-wrap text-sm">{passage.body}</p>
    </section>
  );
}

export type OptionMark = "key" | "chosen-key" | "chosen-wrong" | null;

const MARK_TEXT = { key: "Correct answer", "chosen-key": "Your answer, correct", "chosen-wrong": "Your answer" } as const;
/** The same marks read by staff. */
const STAFF_MARK_TEXT = { key: "Correct answer", "chosen-key": "Their answer, correct", "chosen-wrong": "Their answer" } as const;

export function OptionList({
  name,
  options,
  chosen,
  single,
  disabled = false,
  onChoose,
  markOf = () => null,
  forStaff = false,
}: {
  name: string;
  options: readonly string[];
  chosen: readonly number[];
  single: boolean;
  disabled?: boolean;
  onChoose?: (index: number) => void;
  markOf?: (index: number) => OptionMark;
  forStaff?: boolean;
}) {
  return (
    <ul className="space-y-2">
      {options.map((option, index) => {
        const mark = markOf(index);
        const picked = chosen.includes(index);
        return (
          <li key={index}>
            <label
              className={cn(
                "flex min-h-11 items-start gap-3 rounded-xl border p-3 text-sm transition-colors",
                disabled ? "cursor-default" : "cursor-pointer hover:border-primary/50",
                mark === "key" || mark === "chosen-key"
                  ? "border-success/50 bg-success-subtle"
                  : mark === "chosen-wrong"
                    ? "border-danger/50 bg-danger-subtle"
                    : picked
                      ? "border-primary bg-primary-subtle"
                      : "border-border bg-surface",
              )}
            >
              <input
                type={single ? "radio" : "checkbox"}
                name={name}
                checked={picked}
                disabled={disabled}
                onChange={() => onChoose?.(index)}
                className="mt-1 h-4 w-4 shrink-0 accent-primary"
              />
              <span className="font-mono text-xs leading-5 text-text-secondary">{optionLetter(index)}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">{option}</span>
              {/* In words, never colour alone. */}
              {mark ? (
                <span className={cn("shrink-0 text-xs font-medium", mark === "chosen-wrong" ? "text-danger" : "text-success")}>{(forStaff ? STAFF_MARK_TEXT : MARK_TEXT)[mark]}</span>
              ) : null}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** Choose or unchoose one option: one answer replaces, several toggle. */
export function choose(chosen: readonly number[], index: number, single: boolean): number[] {
  if (single) return [index];
  return chosen.includes(index) ? chosen.filter((i) => i !== index) : [...chosen, index].sort((a, b) => a - b);
}

/** A typed number, or null while it is not one yet. Commas are how people write thousands. */
export function typedNumber(text: string): number | null {
  const cleaned = text.trim().replaceAll(",", "");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Keys that act on the question on screen. Ignored while typing, with a
 * modifier held, or while `root` is inert (restricted mode's cover is up).
 */
export function useQuestionKeys(root: RefObject<HTMLElement | null>, onKey: (key: string) => boolean): void {
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("textarea, select, input:not([type=radio]):not([type=checkbox]), [contenteditable=true]")) return;
      if (!root.current || root.current.closest("[inert]")) return;
      if (event.key === "Enter" && target?.closest("a, button")) return;
      if (onKey(event.key.toLowerCase())) event.preventDefault();
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, [root, onKey]);
}

/** Which option a key stands for: A to H, or 1 to 8. */
export function optionForKey(key: string, count: number): number | null {
  const index = /^[a-h]$/.test(key) ? key.charCodeAt(0) - 97 : /^[1-8]$/.test(key) ? Number(key) - 1 : -1;
  return index >= 0 && index < count ? index : null;
}

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * No dialog with a form of its own may be rendered inside another <form>.
 *
 * `ReasonDialog` (and any `Dialog` wrapping a <form>) renders a native
 * <dialog> in place, not in a portal. Put inside a page's <form>, its own
 * <form> becomes a nested form, which HTML does not allow: clicking the
 * dialog's confirm button submitted that inner form natively, as a GET that
 * reloaded the page, and its React onSubmit never ran. Nothing was saved and
 * no error appeared. That broke Save on /super/settings/ai, and the same
 * shape broke global rejudge, PII export, purge and the XP rules. The fix is
 * to render the dialog beside the form, in a fragment.
 *
 * A line-based scan, not a parser: it tracks <form> depth through each file
 * and fails on any dialog opened while the depth is above zero.
 */

const SRC = path.resolve(__dirname, "..", "src");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return tsxFiles(full);
    return full.endsWith(".tsx") ? [full] : [];
  });
}

function dialogsInsideForms(source: string): number[] {
  const found: number[] = [];
  let depth = 0;
  source.split("\n").forEach((line, i) => {
    if (/<(ReasonDialog|Dialog)(\s|>|$)/.test(line) && depth > 0) found.push(i + 1);
    depth += (line.match(/<form(\s|>|$)/g) ?? []).length;
    depth -= (line.match(/<\/form>/g) ?? []).length;
  });
  return found;
}

describe("dialogs are never rendered inside a <form>", () => {
  it("finds the shape it is looking for", () => {
    const nested = ["<form", '  onSubmit={() => {}}', ">", "  {open && (", "    <ReasonDialog", "  )}", "</form>"].join("\n");
    expect(dialogsInsideForms(nested)).toEqual([5]);
    const beside = ["<>", "  <form>", "  </form>", "  {open && <ReasonDialog />}", "</>"].join("\n");
    expect(dialogsInsideForms(beside)).toEqual([]);
  });

  it("holds for every component and page", () => {
    const offenders = tsxFiles(SRC).flatMap((file) =>
      dialogsInsideForms(readFileSync(file, "utf8")).map((line) => `${path.relative(SRC, file)}:${line}`),
    );
    expect(offenders).toEqual([]);
  });
});

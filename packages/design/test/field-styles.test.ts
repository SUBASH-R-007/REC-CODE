import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A field's own class must beat the shared field style. `cn` only joins
 * names, so when the shared style was a list of utilities, `w-40` lost to
 * `w-full` and `py-1` to `py-2.5` by their order in the stylesheet: the
 * sheet builder's "Move to" list filled a whole row with its text cut off.
 */
const read = (path: string) => readFileSync(fileURLToPath(new URL(`../${path}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("shared field styles", () => {
  it("live in the components layer, which every utility class overrides", () => {
    const css = read("utilities.css");
    const layer = css.slice(css.indexOf("@layer components {"));
    const body = layer.slice(0, layer.indexOf("\n}\n"));
    expect(body).toMatch(/\.field-control \{\s*@apply [^;]*\bw-full\b[^;]*\bpy-2\.5\b/);
    expect(css.replace(body, "")).not.toContain(".field-control");
  });

  it("are the only classes the three controls add to a caller's own", () => {
    const source = read("src/components/form.tsx");
    expect(source).toContain('const fieldClasses = "field-control";');
    expect(source.match(/cn\(fieldClasses[^)]*\)/g)).toEqual(Array(3).fill("cn(fieldClasses, className)"));
  });
});

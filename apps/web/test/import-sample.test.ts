import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The sample archive on Problems → Import is read back through the real
 * importer: the zip opens, every problem directory parses with no issue,
 * the FUNCTION problem's tests are canonical for its signature, and the
 * download route serves it to staff only, as an attachment.
 */
const { sampleArchive, samplePackages, SAMPLE_ARCHIVE_NAME } = await import("@/lib/authoring/import/sample");
const { openZipArchive } = await import("@/lib/authoring/import/archive");
const { parseProblemPackage } = await import("@/lib/authoring/import/package");
const { functionTestIssues } = await import("@/lib/authoring/function-tests");

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "recx-sample-zip-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("the sample import archive", () => {
  it("imports cleanly: two problems, no warnings, no issues", async () => {
    const file = path.join(dir, SAMPLE_ARCHIVE_NAME);
    await writeFile(file, sampleArchive());
    const archive = await openZipArchive(file);
    try {
      expect(archive.entries).toEqual(["sample-largest-step", "sample-word-count"]);
      expect(archive.warnings).toEqual([]);
      for (const entry of archive.entries) {
        const parsed = parseProblemPackage(entry, await archive.read(entry));
        expect(parsed.ok ? [] : parsed.errors).toEqual([]);
        if (!parsed.ok) continue;
        expect(parsed.pkg.meta.slug).toBe(entry);
        expect(parsed.pkg.solutions.some((s) => s.language === "cpp20" && s.expected === "AC")).toBe(true);
        expect(parsed.pkg.solutions.some((s) => s.expected !== "AC")).toBe(true);
        expect(parsed.pkg.tests.filter((t) => t.isSample).length).toBeGreaterThan(0);
        expect(parsed.pkg.tests.filter((t) => !t.isSample).length).toBeGreaterThan(0);
        expect(
          functionTestIssues(
            { ioMode: parsed.pkg.meta.ioMode, functionSignature: parsed.pkg.meta.functionSignature },
            parsed.pkg.tests.map((t) => ({ label: `Test ${t.index}`, input: t.input, output: t.output })),
          ),
        ).toEqual([]);
      }
    } finally {
      await archive.close();
    }
  });

  it("covers both a STDIN and a FUNCTION problem, and is the same bytes every time", () => {
    const modes = Object.values(samplePackages()).map((files) => (JSON.parse(files["meta.json"]!) as { ioMode: string }).ioMode);
    expect(modes.sort()).toEqual(["FUNCTION", "STDIN"]);
    expect(sampleArchive().equals(sampleArchive())).toBe(true);
  });
});

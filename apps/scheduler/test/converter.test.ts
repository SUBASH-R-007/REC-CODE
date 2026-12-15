import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CONVERSION_MESSAGES, ConversionError, convertDocument, renderedPages, runProgram } from "../src/converter/convert";

/**
 * The course document converter (December 2026). LibreOffice and poppler
 * are not on a developer laptop, so convertDocument is driven here through
 * two small sh stand-ins that behave like them -- which also lets the tests
 * make them fail, hang and over-produce on purpose. Those run where sh does
 * (CI, the server image); runProgram and renderedPages run everywhere.
 */

const dirs: string[] = [];
async function scratch(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "recx-converter-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true });
});

async function script(dir: string, name: string, body: string): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, `#!/bin/sh\n${body}\n`, "utf8");
  await chmod(file, 0o755);
  return file;
}

/** A pdftoppm that writes `pages` page images at the prefix it is given (its last argument). */
const fakePdftoppm = (pages: number) => `
for a; do last=$a; done
i=1
while [ $i -le ${pages} ]; do : > "$last-$i.jpg"; i=$((i+1)); done
exit 0`;

/** A soffice that writes input.pdf into its --outdir (the argument before the input). */
const fakeSoffice = `
for a; do outdir=$prev; prev=$a; done
: > "$outdir/input.pdf"
exit 0`;

describe("renderedPages", () => {
  it("returns the page images in page order, whatever the padding, and nothing else", async () => {
    const dir = await scratch();
    for (const name of ["p-10.jpg", "p-2.jpg", "p-1.jpg", "p-009.jpg", "input.pdf", "p-x.jpg", "q-3.jpg", "p-4.png"]) {
      await writeFile(path.join(dir, name), "");
    }
    expect((await renderedPages(dir)).map((f) => path.basename(f))).toEqual(["p-1.jpg", "p-2.jpg", "p-009.jpg", "p-10.jpg"]);
  });
});

describe("runProgram", () => {
  it("reports the exit code and what the program wrote to stderr", async () => {
    const dir = await scratch();
    const result = await runProgram(process.execPath, ["-e", "process.stderr.write('bad file'); process.exit(3)"], { cwd: dir, timeoutMs: 20_000 });
    expect(result).toEqual({ code: 3, stderr: "bad file", timedOut: false });
  });

  it("kills a program that runs past its time limit", async () => {
    const dir = await scratch();
    const started = Date.now();
    const result = await runProgram(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { cwd: dir, timeoutMs: 500 });
    expect(result.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("answers, rather than throws, when the program is not there", async () => {
    const dir = await scratch();
    const result = await runProgram(path.join(dir, "no-such-program"), [], { cwd: dir, timeoutMs: 5_000 });
    expect(result.code).toBeNull();
    expect(result.timedOut).toBe(false);
  });

  it("caps what it keeps of stderr", async () => {
    const dir = await scratch();
    const result = await runProgram(process.execPath, ["-e", "for (let i = 0; i < 200; i++) process.stderr.write('x'.repeat(1000))"], {
      cwd: dir,
      timeoutMs: 20_000,
    });
    expect(result.stderr.length).toBeLessThanOrEqual(4_000);
  });
});

describe.skipIf(process.platform === "win32")("convertDocument (with stand-ins for LibreOffice and poppler)", () => {
  async function setup(opts: { pages?: number; soffice?: string; pdftoppm?: string; fileName?: string; maxPages?: number; timeoutMs?: number }) {
    const bin = await scratch();
    const work = await scratch();
    const source = path.join(bin, "upload");
    await writeFile(source, "the upload");
    const soffice = await script(bin, "soffice", opts.soffice ?? fakeSoffice);
    const pdftoppm = await script(bin, "pdftoppm", opts.pdftoppm ?? fakePdftoppm(opts.pages ?? 3));
    return {
      work,
      run: () =>
        convertDocument({
          source,
          fileName: opts.fileName ?? "notes.pdf",
          workDir: path.join(work, "job"),
          maxPages: opts.maxPages ?? 5,
          soffice,
          pdftoppm,
          timeoutMs: opts.timeoutMs ?? 20_000,
          longestEdge: 1600,
        }),
    };
  }

  it("renders a PDF straight to pages, without LibreOffice", async () => {
    const { run } = await setup({ pages: 3, soffice: "exit 7" });
    expect((await run()).map((f) => path.basename(f))).toEqual(["p-1.jpg", "p-2.jpg", "p-3.jpg"]);
  });

  it("puts an office file through LibreOffice first", async () => {
    const { run, work } = await setup({ pages: 2, fileName: "Slides.PPTX" });
    expect(await run()).toHaveLength(2);
    expect((await readdir(path.join(work, "job"))).sort()).toEqual(expect.arrayContaining(["input.pptx", "input.pdf"]));
  });

  it("says so when LibreOffice cannot open the file", async () => {
    const { run } = await setup({ fileName: "broken.docx", soffice: "echo 'general error' >&2; exit 1" });
    await expect(run()).rejects.toMatchObject({ name: "ConversionError", message: CONVERSION_MESSAGES.generic });
  });

  it("gives up on a conversion that hangs, with words that say why", async () => {
    const { run } = await setup({ fileName: "huge.pptx", soffice: "sleep 30", timeoutMs: 400 });
    await expect(run()).rejects.toMatchObject({ message: CONVERSION_MESSAGES.timeout });
  });

  it("refuses a document over the page limit, and accepts one exactly at it", async () => {
    await expect((await setup({ pages: 6, maxPages: 5 })).run()).rejects.toMatchObject({ message: CONVERSION_MESSAGES.tooManyPages(5) });
    expect(await (await setup({ pages: 5, maxPages: 5 })).run()).toHaveLength(5);
  });

  it("refuses a document with no pages", async () => {
    await expect((await setup({ pages: 0 })).run()).rejects.toMatchObject({ message: CONVERSION_MESSAGES.empty });
  });

  it("refuses a name whose extension it cannot use", async () => {
    await expect((await setup({ fileName: "no-extension" })).run()).rejects.toBeInstanceOf(ConversionError);
  });
});

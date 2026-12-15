import { spawn } from "node:child_process";
import { copyFile, mkdir, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { fileExtension } from "@recx/shared/courses";

/**
 * Turn one uploaded document into page images (December 2026).
 *
 * LibreOffice renders anything that is not already a PDF to a PDF, and
 * poppler's pdftoppm renders the PDF to one JPEG per page, the longest edge
 * capped, so a page costs the same to send whatever the source was. Both run
 * as child processes with a hard time limit, in a scratch directory of
 * their own, with HOME pointed into it (LibreOffice writes a profile).
 * Macros do not run in a headless conversion.
 */

export interface ConvertOptions {
  /** The uploaded file. Read, never changed. */
  readonly source: string;
  /** The name it was uploaded with: its extension says what it is. */
  readonly fileName: string;
  /** An empty scratch directory this conversion owns. */
  readonly workDir: string;
  readonly maxPages: number;
  readonly soffice: string;
  readonly pdftoppm: string;
  /** Per child process. */
  readonly timeoutMs: number;
  /** Longest edge of a page image, in pixels. */
  readonly longestEdge: number;
}

/** Why a conversion failed, in words an admin can act on. */
export class ConversionError extends Error {
  constructor(
    message: string,
    /** For the converter's log only: never stored or shown. */
    readonly detail: string,
  ) {
    super(message);
    this.name = "ConversionError";
  }
}

export const CONVERSION_MESSAGES = Object.freeze({
  generic: "This file could not be converted. Check that it opens, or save it as a PDF and upload that.",
  timeout: "Converting this file took too long. Save it as a PDF and upload that.",
  tooManyPages: (max: number) => `This document has more than ${max} pages. Split it and upload the parts.`,
  empty: "This document has no pages.",
});

interface RunResult {
  readonly code: number | null;
  readonly stderr: string;
  readonly timedOut: boolean;
}

const STDERR_KEEP = 4_000;

/** Run a program with arguments (no shell), killing it -- and its children -- at the time limit. */
export function runProgram(command: string, args: readonly string[], options: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "ignore", "pipe"],
      // Its own process group, so a timeout can take soffice.bin down too.
      detached: process.platform !== "win32",
    });
    let stderr = "";
    let timedOut = false;
    // Kept for the log only, and capped: a program stuck in a loop of
    // warnings must not grow the converter's memory.
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < STDERR_KEEP) stderr += chunk.toString("utf8").slice(0, STDERR_KEEP - stderr.length);
    });
    const kill = () => {
      try {
        if (child.pid !== undefined && process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stderr: `${stderr}${error.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stderr, timedOut });
    });
  });
}

/** The page images pdftoppm wrote ("p-1.jpg" or "p-001.jpg"), in page order. */
export async function renderedPages(workDir: string): Promise<string[]> {
  const names = await readdir(workDir);
  return names
    .map((name) => ({ name, match: /^p-(\d+)\.jpg$/.exec(name) }))
    .filter((e): e is { name: string; match: RegExpExecArray } => e.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map((e) => path.join(workDir, e.name));
}

/** Convert, and return the page images in order. Throws ConversionError. */
export async function convertDocument(options: ConvertOptions): Promise<string[]> {
  const ext = fileExtension(options.fileName);
  if (!/^[a-z0-9]{1,5}$/.test(ext)) throw new ConversionError(CONVERSION_MESSAGES.generic, `unusable extension "${ext}"`);
  await mkdir(options.workDir, { recursive: true });
  const input = path.join(options.workDir, `input.${ext}`);
  await copyFile(options.source, input);
  const pdf = path.join(options.workDir, "input.pdf");

  if (ext !== "pdf") {
    const profile = path.join(options.workDir, "profile");
    const office = await runProgram(
      options.soffice,
      [
        "--headless",
        "--invisible",
        "--norestore",
        "--nologo",
        "--nodefault",
        "--nolockcheck",
        "--nofirststartwizard",
        `-env:UserInstallation=${pathToFileURL(profile).href}`,
        "--convert-to",
        "pdf",
        "--outdir",
        options.workDir,
        input,
      ],
      { cwd: options.workDir, timeoutMs: options.timeoutMs, env: { ...process.env, HOME: options.workDir } },
    );
    if (office.timedOut) throw new ConversionError(CONVERSION_MESSAGES.timeout, "soffice timed out");
    const made = await readdir(options.workDir);
    if (office.code !== 0 || !made.includes("input.pdf")) {
      throw new ConversionError(CONVERSION_MESSAGES.generic, `soffice exited ${office.code}: ${office.stderr.slice(0, 500)}`);
    }
  }

  // One page past the limit, so "too many" can be told from "exactly enough".
  const render = await runProgram(
    options.pdftoppm,
    ["-jpeg", "-jpegopt", "quality=82", "-scale-to", String(options.longestEdge), "-l", String(options.maxPages + 1), pdf, path.join(options.workDir, "p")],
    { cwd: options.workDir, timeoutMs: options.timeoutMs },
  );
  if (render.timedOut) throw new ConversionError(CONVERSION_MESSAGES.timeout, "pdftoppm timed out");
  if (render.code !== 0) throw new ConversionError(CONVERSION_MESSAGES.generic, `pdftoppm exited ${render.code}: ${render.stderr.slice(0, 500)}`);
  const pages = await renderedPages(options.workDir);
  if (pages.length === 0) throw new ConversionError(CONVERSION_MESSAGES.empty, "no pages rendered");
  if (pages.length > options.maxPages) throw new ConversionError(CONVERSION_MESSAGES.tooManyPages(options.maxPages), `${pages.length}+ pages`);
  return pages;
}

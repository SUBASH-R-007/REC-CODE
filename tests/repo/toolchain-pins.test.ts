import { describe, expect, it } from "vitest";
import { LANGUAGE_CATALOG } from "../../packages/shared/src/index";
import { readRepoFile, repoFiles } from "./support/repo";

/**
 * A catalogue language and the toolchain that makes it real.
 *
 * Adding a language is a catalogue entry plus an installer, and the fleet is
 * forgiving about the pair being wrong: a node advertises only the languages
 * whose toolchain directory exists AND whose hello-world compiled and ran in
 * the sandbox at boot (docs/OPEN-QUESTIONS.md, Phase 12o). That safety net is
 * why the catalogue can name a directory nobody installs without anybody
 * noticing — the language is simply never offered, on every host, for ever.
 *
 * So these are the two halves a reviewer would otherwise have to check by
 * eye: every toolchain directory the catalogue names is installed by some
 * script under infra/judge/toolchains, and every script there is one that
 * `build-all.sh` actually runs.
 */

const TOOLCHAINS = "infra/judge/toolchains/";
const CATALOG = "packages/shared/src/languages.ts";
const BUILD_ALL = `${TOOLCHAINS}build-all.sh`;
const WORKFLOW = ".github/workflows/ci.yml";

/**
 * Every toolchain directory the catalogue asks a host for: the value of each
 * `toolchainId` and each entry of each `extraToolchainIds`, whether it is a
 * literal (`toolchainId: "pypy-7.3.17"`) or one of the file's own constants
 * (`const gcc = "gcc-13.2.0"` and then `toolchainId: gcc`).
 */
function catalogToolchainIds(): string[] {
  const source = readRepoFile(CATALOG);
  const constants = new Map(
    [...source.matchAll(/^const ([A-Za-z][A-Za-z0-9]*) = "([^"]+)";$/gm)].map((m) => [m[1]!, m[2]!]),
  );
  const ids = new Set<string>();
  const add = (token: string) => {
    const t = token.trim();
    if (!t) return;
    const literal = /^"([^"]+)"$/.exec(t);
    const id = literal ? literal[1]! : constants.get(t);
    expect(id, `${CATALOG} names a toolchain as ${t}, which is neither a literal nor a constant in that file`)
      .toBeDefined();
    ids.add(id!);
  };
  for (const m of source.matchAll(/\btoolchainId: ([^,\n]+),/g)) add(m[1]!);
  for (const m of source.matchAll(/\bextraToolchainIds: \[([^\]]*)\]/g)) {
    for (const token of m[1]!.split(",")) add(token);
  }
  return [...ids].sort();
}

function installerScripts(): string[] {
  return repoFiles()
    .filter((rel) => rel.startsWith(TOOLCHAINS) && /\/(install|build)-[a-z0-9-]+\.sh$/.test(rel))
    .filter((rel) => !rel.endsWith("build-all.sh"))
    .sort();
}

describe("the catalogue's toolchains and the scripts that install them", () => {
  it("finds the catalogue's toolchain ids at all", () => {
    // If this ever reads zero, the two tests below are vacuously green.
    // Fewer directories than languages: c17, cpp17 and cpp20 share gcc, and
    // kotlin20 runs on the JDK temurin installs for java21.
    const ids = catalogToolchainIds();
    expect(ids.length).toBeGreaterThanOrEqual(9);
    expect(ids).toContain("gcc-13.2.0");
    expect(ids).toContain("dotnet-10.0.403");
  });

  it("installs every toolchain directory the catalogue names", () => {
    const scripts = installerScripts();
    expect(scripts.length).toBeGreaterThanOrEqual(10);
    const sources = scripts.map((rel) => readRepoFile(rel));
    for (const id of catalogToolchainIds()) {
      const installs = scripts.filter((_, i) => sources[i]!.includes(id));
      expect(
        installs,
        `no script under ${TOOLCHAINS} installs /opt/toolchains/${id}, which ${CATALOG} names: ` +
          "a node would never advertise that language, on any host",
      ).not.toEqual([]);
    }
  });

  it("runs every installer from build-all.sh", () => {
    const buildAll = readRepoFile(BUILD_ALL);
    const steps = /\nSTEPS=\(([^)]*)\)/.exec(buildAll)?.[1]?.trim().split(/\s+/) ?? [];
    const named = new Map(
      [...buildAll.matchAll(/^ {2}\[([a-z0-9-]+)\]=([a-z0-9-]+\.sh)$/gm)].map((m) => [m[1]!, m[2]!]),
    );
    expect(steps.length).toBeGreaterThanOrEqual(10);
    expect([...named.keys()].sort()).toEqual([...steps].sort());

    const scriptsRun = new Set(named.values());
    for (const rel of installerScripts()) {
      const base = rel.slice(TOOLCHAINS.length);
      expect(
        scriptsRun.has(base),
        `${rel} exists but build-all.sh never runs it: a fresh judge host would not get that toolchain`,
      ).toBe(true);
    }
    for (const [step, script] of named) {
      expect(repoFiles(), `build-all.sh step '${step}' names a script that is not in the repository`).toContain(
        `${TOOLCHAINS}${script}`,
      );
    }
  });

  /**
   * The third half, added in Phase 15q because the first two were green
   * while CI had been red for weeks.
   *
   * `judge-integration` is the only job that runs anything in a real
   * sandbox, and it installs toolchains by naming them: two cache
   * `path:` lists and two `build-all.sh <steps>` lines. Rust and the .NET
   * SDK joined the catalogue in Phase 13a and nobody added them to those
   * four places, so `verify-toolchains.sh` reported them MISSING and the
   * job failed on every run — the one place the full fleet is exercised,
   * failing for a reason that had nothing to do with the code.
   *
   * It is the catalogue that decides what a host must hold, so the
   * catalogue is what this reads.
   */
  it("installs and caches every catalogue toolchain in the judge-integration job", () => {
    const workflow = readRepoFile(WORKFLOW).replace(/\r\n/g, "\n");
    const start = workflow.indexOf("\n  judge-integration:");
    expect(start, `${WORKFLOW} has no judge-integration job`).toBeGreaterThan(-1);
    const after = workflow.slice(start + 1);
    const end = after.search(/\n {2}[a-z][a-z0-9-]*:\n/);
    const job = end === -1 ? after : after.slice(0, end);

    for (const id of catalogToolchainIds()) {
      expect(
        job.includes(`/opt/toolchains/${id}`),
        `the judge-integration job never names /opt/toolchains/${id}, which ${CATALOG} does: ` +
          "a cache hit then restores the others and the self-check reports that language MISSING",
      ).toBe(true);
    }

    // And every step build-all.sh knows is named on one of the job's two
    // install lines, so a new installer cannot be left out of CI either.
    const steps = /\nSTEPS=\(([^)]*)\)/.exec(readRepoFile(BUILD_ALL))?.[1]?.trim().split(/\s+/) ?? [];
    const run = [...job.matchAll(/build-all\.sh ([a-z0-9 -]+)/g)].flatMap((m) => m[1]!.trim().split(/\s+/));
    expect(run.length).toBeGreaterThanOrEqual(steps.length);
    for (const step of steps) {
      expect(run, `the judge-integration job never runs build-all.sh step '${step}'`).toContain(step);
    }
  });
});

describe("a language key is a promise about the language, not the runtime", () => {
  it("pins C# to language version 8, which is what the key cs8 says", () => {
    // The DIRECTORY is .NET 10 (the current LTS; .NET 8 leaves support on
    // 2026-11-10), so nothing but the compiler flag keeps `cs8` honest.
    const installer = readRepoFile(`${TOOLCHAINS}install-dotnet.sh`);
    expect(installer).toContain("-langversion:8.0");
    expect(readRepoFile(CATALOG)).toContain('key: "cs8"');
  });

  it("pins Rust to the 2021 edition, because an edition changes the source's meaning", () => {
    expect(readRepoFile(CATALOG)).toMatch(/"--edition",\s*"2021",/);
  });
});

describe("the options that make javac start faster", () => {
  const installer = () => readRepoFile(`${TOOLCHAINS}install-javac-cds.sh`);
  const java = LANGUAGE_CATALOG.java21;

  it("archives javac with the options the catalogue compiles with", () => {
    // An archive only maps into a JVM started the way it was dumped, and
    // -Xshare:auto would hide a mismatch as a slow compile, for ever.
    const dumped = /^JVM_FLAGS=\(([^)]*)\)$/m.exec(installer())?.[1]?.split(/\s+/) ?? [];
    const compiled = java.compile!.argv
      .filter((a) => a.startsWith("-J-XX:") && !a.startsWith("-J-XX:SharedArchiveFile="))
      .map((a) => a.slice(2));
    expect(compiled.length).toBeGreaterThan(0);
    expect(dumped).toEqual(compiled);
    const jsa = /^JSA="([^"]+)"$/m.exec(installer())?.[1];
    expect(java.compile!.argv).toContain(`-J-XX:SharedArchiveFile=/opt/toolchains/${java.toolchainId}/${jsa}`);
  });

  it("leaves how a student's program runs alone, and never requires the archive", () => {
    expect(java.run.argv.join(" ")).not.toMatch(/TieredStopAtLevel|recx-javac/);
    expect(java.compile!.argv).toContain("-J-Xshare:auto");
  });

  it("reaches a database already in use", () => {
    // The rows are what the judge runs. If this fails because the catalogue's
    // command changed again, the change needs a migration of its own: point
    // this at it.
    const sql = readRepoFile("packages/db/prisma/migrations/20261226200000_java_compiler_start/migration.sql");
    const set = /'(\["[^']*\])'::jsonb\n\)/.exec(sql.replace(/\r\n/g, "\n"))?.[1];
    expect(JSON.parse(set ?? "null")).toEqual(java.compile!.argv);
  });
});

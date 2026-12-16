import { describe, expect, it } from "vitest";
import { findFiles, isTestPath, lineAt, readRepoFile } from "./support/repo";

/**
 * Every time a person reads is campus time, IST (December 2026).
 *
 * The production server's clock is UTC and a browser's is whatever its
 * machine was set to, so a date formatted without naming a zone is right on
 * one and wrong on the other -- the same instant drawn 5½ hours apart
 * depending on which side rendered it. `packages/shared/src/time.ts` holds
 * the helpers (`formatCampusTime`, `formatCampusClock`, `campusDay`,
 * `campusYear`); this fence keeps new code on them.
 *
 * Deliberate exceptions name their zone too: a "yyyy-MM-dd" string parsed
 * at UTC midnight is formatted with `timeZone: "UTC"`, and the audit hash
 * chain is per UTC day (and says so on the page).
 */

const SOURCE = findFiles({
  under: ["apps", "packages"],
  extensions: [".ts", ".tsx"],
  exclude: (rel) => isTestPath(rel) || rel.includes("/e2e/") || rel.includes("/scripts/"),
});

/** The argument text of a call starting at `open` (the index of its "("). */
function callArgs(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(open + 1, i);
  }
  return src.slice(open + 1);
}

function findings(pattern: RegExp, bad: (args: string) => boolean): string[] {
  const out: string[] = [];
  for (const rel of SOURCE) {
    const src = readRepoFile(rel);
    for (const m of src.matchAll(pattern)) {
      const open = m.index! + m[0].length - 1;
      if (bad(callArgs(src, open))) out.push(`${rel}:${lineAt(src, m.index!)}`);
    }
  }
  return out;
}

const DATE_PARTS = /\b(year|month|day|weekday|hour|minute|second|dateStyle|timeStyle)\b/;

describe("dates are formatted in a named zone", () => {
  it("passes timeZone to every Intl.DateTimeFormat", () => {
    expect(findings(/new Intl\.DateTimeFormat\(/g, (args) => !/\btimeZone\b/.test(args))).toEqual([]);
  });

  it("passes timeZone to every toLocaleDateString / toLocaleTimeString", () => {
    expect(findings(/\.toLocale(?:Date|Time)String\(/g, (args) => !/\btimeZone\b/.test(args))).toEqual([]);
  });

  it("passes timeZone to toLocaleString whenever it formats a date", () => {
    // toLocaleString on a number ("1,234") needs no zone; with date parts it does.
    expect(
      findings(/\.toLocaleString\(/g, (args) => DATE_PARTS.test(args) && !/\btimeZone\b/.test(args)),
    ).toEqual([]);
  });
});

describe("calendar days are campus days", () => {
  it("never takes today's date from the UTC clock", () => {
    // new Date().toISOString().slice(0, 10) is the UTC date: yesterday in
    // IST until 05:30. campusDay(new Date()) is the campus one.
    const hits: string[] = [];
    for (const rel of SOURCE) {
      const src = readRepoFile(rel);
      for (const m of src.matchAll(/new Date\(\)\.toISOString\(\)\.slice\(0,\s*(?:10|7|4)\)/g)) {
        hits.push(`${rel}:${lineAt(src, m.index!)}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("never reads the process's local calendar or clock", () => {
    // getHours() and friends answer in the server's or browser's zone.
    const hits: string[] = [];
    for (const rel of SOURCE) {
      const src = readRepoFile(rel);
      for (const m of src.matchAll(/\.(?:get|set)(?:FullYear|Month|Date|Day|Hours|Minutes)\(/g)) {
        hits.push(`${rel}:${lineAt(src, m.index!)}`);
      }
    }
    expect(hits).toEqual([]);
  });
});

describe("the deployed processes run in campus time", () => {
  it("prepare-host.sh sets the host to Asia/Kolkata", () => {
    expect(readRepoFile("deploy/single-host/prepare-host.sh")).toMatch(/^timedatectl set-timezone Asia\/Kolkata$/m);
  });

  for (const file of ["deploy/compose.single-host.yml", "deploy/compose.app.yml"]) {
    const compose = readRepoFile(file);
    const service = (name: string) => {
      const start = compose.search(new RegExp(`^  ${name}:\\s*$`, "m"));
      if (start < 0) return null;
      const rest = compose.slice(start + 1);
      const next = rest.search(/^ {2}[a-z][a-z0-9-]*:\s*$/m);
      return next < 0 ? rest : rest.slice(0, next);
    };

    it(`${file}: web, scheduler and converter set TZ: Asia/Kolkata`, () => {
      for (const name of ["web", "scheduler", "converter"]) {
        expect(service(name), `${name} in ${file}`).toMatch(/^\s+TZ: Asia\/Kolkata\s*$/m);
      }
    });

    it(`${file}: Postgres keeps UTC, because its timestamp columns hold UTC`, () => {
      const postgres = service("postgres");
      if (postgres === null) return; // compose.app.yml has no database
      expect(postgres).not.toMatch(/^\s+(TZ|PGTZ):/m);
      expect(postgres).not.toMatch(/timezone\s*=/i);
    });
  }
});

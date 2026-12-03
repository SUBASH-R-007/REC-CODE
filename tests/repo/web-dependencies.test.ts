import { describe, expect, it } from "vitest";
import { readRepoFile } from "./support/repo";

/**
 * Advisories on the web app's framework that are reachable here.
 *
 *   - GHSA-p3m5-59mp-jv5r (high): an unauthenticated request can make App
 *     Router Server Actions burn CPU and stall a replica. Fixed in 15.5.28.
 *   - GHSA-2464-fhr4-w9xw (critical) and GHSA-7qx7-33qx-rqx2: the image
 *     optimizer behind /_next/image. Fixed in 15.5.28 / 15.5.29.
 *
 * The floor is 15.5.29, for every workspace that depends on next, in the
 * lockfile the deployment installs from (a caret range in package.json
 * alone says nothing about what is installed). And since nothing uses
 * next/image, the optimizer is switched off so /_next/image answers 404.
 */

const FLOOR = [15, 5, 29] as const;

function atLeastFloor(version: string): boolean {
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  for (let i = 0; i < FLOOR.length; i += 1) {
    if (parts[i]! !== FLOOR[i]) return parts[i]! > FLOOR[i]!;
  }
  return true;
}

describe("the web framework", () => {
  it("resolves next at 15.5.29 or later everywhere in the lockfile", () => {
    const lock = readRepoFile("pnpm-lock.yaml");
    const resolved = [...lock.matchAll(/^ {2}next@(\d+\.\d+\.\d+)/gm)].map((m) => m[1]!);
    expect(resolved.length).toBeGreaterThan(0);
    for (const version of resolved) expect(atLeastFloor(version), `next@${version}`).toBe(true);
  });

  it("asks for that floor in every package.json that depends on next", () => {
    for (const file of ["apps/web/package.json", "packages/design/package.json"]) {
      const ranges = [...readRepoFile(file).matchAll(/"next":\s*"\^?(\d+\.\d+\.\d+)"/g)].map((m) => m[1]!);
      expect(ranges.length, file).toBeGreaterThan(0);
      for (const range of ranges) expect(atLeastFloor(range), `${file}: next ${range}`).toBe(true);
    }
  });

  it("turns the image optimizer off, since nothing uses next/image", () => {
    expect(readRepoFile("apps/web/next.config.ts")).toMatch(/^\s*images:\s*\{\s*unoptimized:\s*true\s*\},?\s*$/m);
  });
});

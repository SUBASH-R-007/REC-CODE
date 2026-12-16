import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { readRepoFile, REPO_ROOT } from "./support/repo";

/**
 * Shell scripts are run, so git must carry their run bit (December 2026).
 *
 * The nightly backup unit runs `/opt/recx/scripts/ops/backup.sh` directly.
 * Every script under scripts/ops was committed 100644 from Windows, where
 * the file system has no run bit to notice, so a server unpacked from
 * `git archive` got scripts it could not execute and the backup failed with
 * "Permission denied" -- and nobody saw, because the timer had never been
 * started either (below). The mode lives only in git's index, so that is
 * what this reads; `fs.stat` on a Windows checkout would say nothing.
 */

function trackedModes(): Map<string, string> {
  const out = execFileSync("git", ["ls-files", "-s", "-z"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const modes = new Map<string, string>();
  for (const entry of out.split("\0")) {
    // "<mode> <object> <stage>\t<path>"
    const match = /^(\d{6}) [0-9a-f]+ \d\t(.+)$/.exec(entry);
    if (match) modes.set(match[2]!, match[1]!);
  }
  return modes;
}

describe("shell scripts can be run", () => {
  const modes = trackedModes();
  const scripts = [...modes.keys()].filter((p) => p.endsWith(".sh"));

  it("finds the scripts the deployment runs", () => {
    expect(scripts).toEqual(
      expect.arrayContaining([
        "scripts/ops/backup.sh",
        "scripts/ops/verify-backup.sh",
        "scripts/ops/restore.sh",
        "scripts/ops/deploy.sh",
        "deploy/single-host/prepare-host.sh",
        "deploy/single-host/recx-tools.sh",
      ]),
    );
  });

  it("commits every script with a shebang as executable (100755)", () => {
    const notExecutable = scripts.filter(
      (p) => readRepoFile(p).startsWith("#!") && modes.get(p) !== "100755",
    );
    // Fix with: git update-index --chmod=+x <path>
    expect(notExecutable).toEqual([]);
  });
});

describe("the backup timer starts when it is installed", () => {
  it("enables every timer prepare-host.sh installs with --now", () => {
    // `systemctl enable` alone only starts a timer at the next boot. The
    // campus server ran for twelve days after setup without one, so the
    // nightly backup never fired.
    const script = readRepoFile("deploy/single-host/prepare-host.sh");
    const enables = [...script.matchAll(/^\s*systemctl enable\b.*$/gm)].map((m) => m[0].trim());
    const timers = enables.filter((line) => /\.timer\b/.test(line));
    expect(timers.length).toBeGreaterThan(0);
    for (const line of timers) expect(line).toMatch(/\benable --now\b/);
  });
});

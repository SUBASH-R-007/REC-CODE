import { describe, expect, it } from "vitest";
import { buildSebConfig, sebLaunchUrl } from "../src/seb-config";

/**
 * The .seb file (Phase 12y.8).
 *
 * A configuration that is wrong in a small way is a room of candidates who
 * cannot start, ten minutes before an exam, with an invigilator holding a
 * file nobody can read. So the things that must be true of it are asserted
 * here rather than discovered then.
 */

const config = () =>
  buildSebConfig({
    startUrl: "https://rec.example/assessments/mid-sem/readiness",
    quitUrl: "https://rec.example/assessments",
    allowedOrigin: "https://rec.example",
  });

describe("the SEB configuration", () => {
  it("is a property list SEB can read", () => {
    const xml = config();
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"');
    expect(xml).toContain('<plist version="1.0">');
    expect(xml.trimEnd().endsWith("</plist>")).toBe(true);
    // Balanced: one dict for the settings, one per URL filter rule.
    expect((xml.match(/<dict>/g) ?? []).length).toBe((xml.match(/<\/dict>/g) ?? []).length);
  });

  it("opens the readiness page, never the sitting", () => {
    // The clock starts on the arena. A configuration that pointed SEB at
    // the attempt URL would drop a candidate into a timed paper the moment
    // the browser launched.
    expect(config()).toContain("<string>https://rec.example/assessments/mid-sem/readiness</string>");
    expect(config()).not.toContain("/attempt");
  });

  it("asks SEB to send the key headers, which is the whole point", () => {
    /**
     * Without `sendBrowserExamKey` the browser sends no
     * `X-SafeExamBrowser-*` headers at all, `verifySeb` sees `absent` and
     * refuses every request — a kiosk paper nobody can sit, from a file
     * that looks perfectly reasonable.
     */
    const xml = config();
    const at = xml.indexOf("sendBrowserExamKey");
    expect(at).toBeGreaterThan(-1);
    expect(xml.slice(at, at + 60)).toContain("<true/>");
  });

  it("lets a candidate quit, and sends them somewhere", () => {
    // A kiosk browser a candidate cannot leave after handing in is a
    // person sitting in front of a locked screen asking for help.
    expect(config()).toContain("allowQuit");
    expect(config()).toContain("<string>https://rec.example/assessments</string>");
  });

  it("allows this college's site and nothing else", () => {
    expect(config()).toContain("<string>https://rec.example/*</string>");
    expect(config()).toContain("URLFilterEnable");
  });

  it("escapes what it writes, so an & in a URL cannot break the file", () => {
    const xml = buildSebConfig({
      startUrl: "https://rec.example/a?x=1&y=2",
      quitUrl: "https://rec.example",
      allowedOrigin: "https://rec.example",
    });
    expect(xml).toContain("x=1&amp;y=2");
    // A bare ampersand makes the plist unparseable, which SEB reports as a
    // configuration it cannot read -- ten minutes before an exam.
    expect(/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml)).toBe(false);
  });

  it("carries no key and no password, because SEB derives the keys itself", () => {
    // `sendBrowserExamKey` ASKS SEB to send its key; it does not contain
    // one. What must not be here is a key or a password as a value.
    const xml = config();
    expect(xml).not.toContain("<key>configKey</key>");
    expect(xml).not.toContain("<key>browserExamKey</key>");
    expect(xml).not.toContain("<key>hashedQuitPassword</key>");
    expect(xml).not.toContain("<key>hashedAdminPassword</key>");
  });
});

/** Each top-level setting and the plist type its value was written as. */
function typedSettings(xml: string): Map<string, string> {
  const settings = new Map<string, string>();
  for (const m of xml.matchAll(/^ {2}<key>([^<]+)<\/key>\n {2}<(true|false|integer|string|array)\b/gm)) {
    const type = m[2] === "true" || m[2] === "false" ? "bool" : m[2]!;
    settings.set(m[1]!, type);
  }
  return settings;
}

describe("every setting is written with the type SEB reads it as", () => {
  /**
   * The file used to be correct XML with the wrong TYPE in it:
   * newBrowserWindowByLinkPolicy is an integer policy (0 block, 1 same
   * window, 2 new window) and SEB for Windows maps it with a switch on
   * integer values, so the boolean this wrote matched nothing and SEB kept
   * its default of 2 — every target="_blank" link opened a second window.
   * Checked against SafeExamBrowser.Configuration's BrowserDataMapper and
   * Keys (seb-win-refactoring), 2026-12-01.
   */
  const EXPECTED: Record<string, "bool" | "integer" | "string" | "array"> = {
    startURL: "string",
    sendBrowserExamKey: "bool",
    examSessionClearCookiesOnStart: "bool",
    allowQuit: "bool",
    quitURL: "string",
    quitURLConfirm: "bool",
    browserViewMode: "integer",
    allowBrowsingBackForward: "bool",
    newBrowserWindowByLinkPolicy: "integer",
    newBrowserWindowByLinkBlockForeign: "bool",
    newBrowserWindowByScriptPolicy: "integer",
    enableBrowserWindowToolbar: "bool",
    showTaskBar: "bool",
    allowSpellCheck: "bool",
    browserWindowAllowReload: "bool",
    showReloadButton: "bool",
    URLFilterEnable: "bool",
    URLFilterEnableContentFilter: "bool",
    allowDownloads: "bool",
    allowUploads: "bool",
    allowVirtualMachine: "bool",
    URLFilterRules: "array",
  };

  it.each(Object.entries(EXPECTED))("%s is a %s", (key, type) => {
    expect(typedSettings(config()).get(key)).toBe(type);
  });

  it("keeps a link in the one window rather than opening another", () => {
    const xml = config();
    expect(xml).toContain("<key>newBrowserWindowByLinkPolicy</key>\n  <integer>1</integer>");
    expect(xml).toContain("<key>newBrowserWindowByLinkBlockForeign</key>\n  <true/>");
  });

  it("turns downloads and uploads off under the keys SEB for Windows reads", () => {
    const xml = config();
    expect(xml).toContain("<key>allowDownloads</key>\n  <false/>");
    expect(xml).toContain("<key>allowUploads</key>\n  <false/>");
  });
});

describe("the launch link", () => {
  it("keeps the signed token SEB needs, since SEB fetches the file without cookies", () => {
    expect(sebLaunchUrl("https://rec.example/api/exam/seb-config/mid-sem?t=1796.abc_-")).toBe(
      "sebs://rec.example/api/exam/seb-config/mid-sem?t=1796.abc_-",
    );
  });

  it("hands an https config to SEB over sebs:", () => {
    expect(sebLaunchUrl("https://rec.example/api/exam/mid-sem/seb-config")).toBe(
      "sebs://rec.example/api/exam/mid-sem/seb-config",
    );
  });

  it("uses seb: for a plain-http deployment, so development works too", () => {
    expect(sebLaunchUrl("http://127.0.0.1:3000/api/exam/x/seb-config")).toBe(
      "seb://127.0.0.1:3000/api/exam/x/seb-config",
    );
  });
});

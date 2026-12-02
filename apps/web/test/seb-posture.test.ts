import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hallsWithoutBrowserExamKey } from "@/lib/exam/seb-posture";

/**
 * A KIOSK_SEB hall with no Browser Exam Key accepts an ordinary browser that
 * adds a computed Config Key header: the derived key comes from the paper's
 * origin and slug, which are public. The admin page names those halls.
 */

const none = { configKey: false, browserExamKey: false };
const configOnly = { configKey: true, browserExamKey: false };
const both = { configKey: true, browserExamKey: true };

describe("hallsWithoutBrowserExamKey", () => {
  it("names a hall with no keys at all when the college has no Browser Exam Key either", () => {
    expect(hallsWithoutBrowserExamKey([{ label: "Lab 1", sebKeys: none }], none)).toEqual(["Lab 1"]);
  });

  it("names a hall with only a Config Key, even when the college has a Browser Exam Key", () => {
    // The hall's own pair wins whole (sebKeysFor), so the college's BEK is never read for it.
    expect(hallsWithoutBrowserExamKey([{ label: "Lab 2", sebKeys: configOnly }], both)).toEqual(["Lab 2"]);
  });

  it("clears a hall with its own Browser Exam Key, or one that falls back to a college pair with one", () => {
    expect(
      hallsWithoutBrowserExamKey(
        [
          { label: "Own", sebKeys: both },
          { label: "Fallback", sebKeys: none },
        ],
        both,
      ),
    ).toEqual([]);
  });
});

describe("the paper's admin page", () => {
  it("warns about the halls a KIOSK_SEB paper leaves open to a forged header", () => {
    const page = readFileSync(path.resolve(__dirname, "../src/app/admin/assessments/[id]/page.tsx"), "utf8");
    expect(page).toContain("hallsWithoutBrowserExamKey(assessment.sessions, assessment.sebCollegeKeys)");
    expect(page).toContain("No Browser Exam Key for");
  });
});

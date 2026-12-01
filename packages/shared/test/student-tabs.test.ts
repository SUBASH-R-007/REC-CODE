import { describe, expect, it } from "vitest";
import {
  STUDENT_SECTIONS,
  STUDENT_SECTION_KEYS,
  hiddenRoutePrefixes,
  hrefUnder,
  isStudentSectionKey,
  parseStudentTabsSetting,
  sectionForHref,
} from "../src/student-tabs";

describe("student sections registry", () => {
  it("lists the toggleable sections, each with a label and at least one route", () => {
    expect(STUDENT_SECTION_KEYS).toEqual([
      "sheets",
      "learn",
      "revision",
      "contests",
      "leaderboard",
      "aptitude",
      "mock-interviews",
      "interviews",
      "written",
      "placement",
      "bookmarks",
      "notes",
      "leave",
    ]);
    for (const section of STUDENT_SECTIONS) {
      expect(section.label.length).toBeGreaterThan(0);
      expect(section.routes.length).toBeGreaterThan(0);
      for (const route of section.routes) expect(route).toMatch(/^\/[a-z-/]+$/);
    }
  });

  it("never covers the always-on routes", () => {
    for (const href of [
      "/dashboard",
      "/problems",
      "/problems/two-sum",
      "/assessments",
      "/assessments/x/result",
      "/profile",
      "/profile/settings",
      "/notifications",
      "/help",
      "/judge",
      "/accessibility",
      "/account/reactivate",
      "/sittings/abc",
    ]) {
      expect(sectionForHref(href), href).toBeNull();
    }
  });

  it("maps routes and their sub-routes to their section", () => {
    expect(sectionForHref("/aptitude")).toBe("aptitude");
    expect(sectionForHref("/aptitude/mock/attempt/a1/review")).toBe("aptitude");
    expect(sectionForHref("/leaderboard?period=week")).toBe("leaderboard");
    expect(sectionForHref("/notes/new#top")).toBe("notes");
    expect(sectionForHref("/account/leave")).toBe("leave");
    expect(sectionForHref("/placement")).toBe("placement");
    // "/interviews" must not swallow "/mock-interviews", and prefixes are whole segments.
    expect(sectionForHref("/mock-interviews/x")).toBe("mock-interviews");
    expect(sectionForHref("/interviews")).toBe("interviews");
    expect(sectionForHref("/notesx")).toBeNull();
    expect(sectionForHref("/placement-cell")).toBeNull();
  });

  it("hrefUnder matches whole path segments only", () => {
    expect(hrefUnder("/sheets", "/sheets")).toBe(true);
    expect(hrefUnder("/sheets/", "/sheets")).toBe(true);
    expect(hrefUnder("/sheets/dsa?x=1", "/sheets")).toBe(true);
    expect(hrefUnder("/sheetsx", "/sheets")).toBe(false);
  });

  it("isStudentSectionKey accepts only registry keys", () => {
    expect(isStudentSectionKey("aptitude")).toBe(true);
    expect(isStudentSectionKey("problems")).toBe(false);
    expect(isStudentSectionKey(1)).toBe(false);
  });
});

describe("parseStudentTabsSetting", () => {
  it("treats a missing or malformed value as everything visible", () => {
    for (const value of [undefined, null, 42, "aptitude", [], ["aptitude"], {}, { hidden: "aptitude" }, { hidden: null }]) {
      expect(parseStudentTabsSetting(value).hidden, JSON.stringify(value)).toEqual([]);
    }
  });

  it("keeps known keys in registry order without duplicates and ignores unknown ones", () => {
    expect(
      parseStudentTabsSetting({ hidden: ["notes", "aptitude", "problems", 7, "aptitude", "assessments"], extra: true }).hidden,
    ).toEqual(["aptitude", "notes"]);
  });

  it("hiddenRoutePrefixes lists the routes of the hidden sections", () => {
    expect(hiddenRoutePrefixes(["aptitude", "leave"])).toEqual(["/aptitude", "/account/leave"]);
    expect(hiddenRoutePrefixes([])).toEqual([]);
  });
});

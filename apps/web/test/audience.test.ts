import { describe, expect, it } from "vitest";
import {
  audienceMatches,
  classMatches,
  describeAudience,
  describeClass,
  invitedStudentsWhere,
  resolveAudience,
  type PaperAudience,
} from "@/lib/exam/audience";
import { cohortNameKey, normaliseCohortName, parseMemberIdentifiers } from "@/lib/admin/named-cohorts";

/**
 * Who an assessment is set for (named cohorts, December 2026), the pure
 * half. The database half -- the student list, the start check, the staff
 * roster and the inactivity sweep agreeing -- is
 * apps/web/test/named-cohorts.db.test.ts.
 */

const NONE = { batchYear: null, departmentCode: null, section: null } as const;
const cse27a = { batchYear: 2027, departmentCode: "CSE", section: "A" } as const;
const cse27b = { batchYear: 2027, departmentCode: "CSE", section: "B" } as const;
const ece26a = { batchYear: 2026, departmentCode: "ECE", section: "A" } as const;

const paper = (legacy: PaperAudience["legacy"], rows: PaperAudience["rows"] = []): PaperAudience => ({ legacy, rows });

describe("resolveAudience", () => {
  it("is everybody with no rows and no class column set -- every paper made before cohorts", () => {
    expect(resolveAudience(paper(NONE))).toEqual({ everyone: true, cohortIds: [], classes: [] });
  });

  it("reads the class columns as one class, as before", () => {
    expect(resolveAudience(paper({ batchYear: 2027, departmentCode: "CSE", section: null }))).toEqual({
      everyone: false,
      cohortIds: [],
      classes: [{ batchYear: 2027, departmentCode: "CSE", section: null }],
    });
  });

  it("reads rows as cohorts and classes, deduplicating cohorts", () => {
    const resolved = resolveAudience(
      paper(NONE, [
        { cohortId: "c1", ...NONE },
        { cohortId: "c1", ...NONE },
        { cohortId: null, ...cse27b },
      ]),
    );
    expect(resolved).toEqual({ everyone: false, cohortIds: ["c1"], classes: [cse27b] });
  });

  it("counts a class column still set beside rows as one more class", () => {
    const resolved = resolveAudience(paper(ece26a, [{ cohortId: "c1", ...NONE }]));
    expect(resolved.classes).toEqual([ece26a]);
    expect(resolved.cohortIds).toEqual(["c1"]);
  });
});

describe("audienceMatches", () => {
  it("lets everybody sit a paper set for everybody", () => {
    expect(audienceMatches(paper(NONE), ece26a, new Set())).toBe(true);
    expect(audienceMatches(paper(NONE), NONE, new Set())).toBe(true);
  });

  it("keeps the old class rule exactly: a null dimension is every value", () => {
    const cse27 = paper({ batchYear: 2027, departmentCode: "CSE", section: null });
    expect(audienceMatches(cse27, cse27a, new Set())).toBe(true);
    expect(audienceMatches(cse27, cse27b, new Set())).toBe(true);
    expect(audienceMatches(cse27, ece26a, new Set())).toBe(false);
    expect(audienceMatches(cse27, NONE, new Set())).toBe(false);
  });

  it("admits a cohort member from any class, and nobody else, on a cohort-only paper", () => {
    const forCohort = paper(NONE, [{ cohortId: "c1", ...NONE }]);
    expect(audienceMatches(forCohort, ece26a, new Set(["c1"]))).toBe(true);
    expect(audienceMatches(forCohort, cse27a, new Set())).toBe(false);
    expect(audienceMatches(forCohort, cse27a, new Set(["c2"]))).toBe(false);
  });

  it("admits anybody who matches ANY target in a mix", () => {
    const mix = paper(NONE, [
      { cohortId: "c1", ...NONE },
      { cohortId: null, ...cse27b },
    ]);
    expect(audienceMatches(mix, cse27b, new Set())).toBe(true);
    expect(audienceMatches(mix, ece26a, new Set(["c1"]))).toBe(true);
    expect(audienceMatches(mix, cse27a, new Set())).toBe(false);
  });
});

describe("classMatches", () => {
  it("matches on what is set and ignores what is not", () => {
    expect(classMatches({ batchYear: null, departmentCode: "CSE", section: null }, cse27a)).toBe(true);
    expect(classMatches({ batchYear: 2026, departmentCode: null, section: null }, cse27a)).toBe(false);
  });
});

describe("invitedStudentsWhere", () => {
  it("is no filter for everybody", () => {
    expect(invitedStudentsWhere(paper(NONE))).toEqual({});
  });

  it("is an OR of classes and cohort membership otherwise", () => {
    expect(
      invitedStudentsWhere(
        paper(NONE, [
          { cohortId: "c1", ...NONE },
          { cohortId: null, batchYear: 2027, departmentCode: "CSE", section: null },
        ]),
      ),
    ).toEqual({
      OR: [
        { batchYear: 2027, departmentCode: "CSE" },
        { namedCohortMemberships: { some: { cohortId: { in: ["c1"] } } } },
      ],
    });
  });
});

describe("describing an audience", () => {
  it("says everyone, a cohort by name, and a class in words", () => {
    expect(describeAudience(resolveAudience(paper(NONE)), new Map())).toEqual(["Everyone"]);
    expect(
      describeAudience(
        resolveAudience(paper(NONE, [{ cohortId: "c1", ...NONE }, { cohortId: null, ...cse27a }])),
        new Map([["c1", "Placement batch 1"]]),
      ),
    ).toEqual(["Cohort: Placement batch 1", "Class: 2027 · CSE · Section A"]);
    expect(describeClass({ batchYear: null, departmentCode: "CSE", section: null })).toBe("CSE · every batch");
    expect(describeClass({ batchYear: 2027, departmentCode: null, section: null })).toBe("2027 · every department");
  });
});

describe("named cohort names and pasted lists", () => {
  it("stores a name trimmed with its spaces collapsed, and keys it lower-cased", () => {
    expect(normaliseCohortName("  Placement   Batch 1 ")).toBe("Placement Batch 1");
    expect(cohortNameKey("Placement  BATCH 1")).toBe("placement batch 1");
  });

  it("reads roll numbers and emails by line, comma, semicolon or space, once each", () => {
    expect(parseMemberIdentifiers("2116231001002\n2116231001003, a@x.in;  2116231001002\nA@X.IN")).toEqual([
      "2116231001002",
      "2116231001003",
      "a@x.in",
    ]);
    expect(parseMemberIdentifiers(" \n , ")).toEqual([]);
    expect(parseMemberIdentifiers("x".repeat(255))).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  NO_ENROLLED_FILTERS,
  enrolledHref,
  enrolledPageSizeHref,
  enrolledWhere,
  hasEnrolledFilters,
  parseEnrolledFilters,
} from "@/lib/admin/enrolled-filters";

/** The URL state of the enrolled-student lists (courses and sheets). */

describe("parseEnrolledFilters", () => {
  it("starts with everybody, 100 to a page", () => {
    expect(parseEnrolledFilters({})).toEqual(NO_ENROLLED_FILTERS);
    expect(NO_ENROLLED_FILTERS.pageSize).toBe(100);
    expect(hasEnrolledFilters(NO_ENROLLED_FILTERS)).toBe(false);
  });

  it("reads each value, and the first of a repeated one", () => {
    const f = parseEnrolledFilters({ q: "  anu   kumar ", batch: "2027", dept: "AI&DS", section: "-", per: "200", page: ["3", "9"] });
    expect(f).toEqual({ q: "anu kumar", batch: "2027", dept: "AI&DS", section: "-", pageSize: 200, page: 3 });
    expect(hasEnrolledFilters(f)).toBe(true);
  });

  it("drops what does not parse instead of failing", () => {
    for (const per of ["0", "50", "1000", "-10", "ten", "100000"]) expect(parseEnrolledFilters({ per }).pageSize).toBe(100);
    for (const page of ["0", "-1", "1.5", "x", ""]) expect(parseEnrolledFilters({ page }).page).toBe(1);
    for (const batch of ["27", "20277", "abcd", "' OR 1"]) expect(parseEnrolledFilters({ batch }).batch).toMatch(/^(2027)?$/);
    // Postgres refuses a NUL in text.
    expect(parseEnrolledFilters({ q: "a\u0000b\n", dept: "\u0000" })).toMatchObject({ q: "a b", dept: "" });
    expect(parseEnrolledFilters({ q: "x".repeat(5000) }).q).toHaveLength(100);
  });
});

describe("enrolledWhere", () => {
  it("is no condition without filters", () => {
    expect(enrolledWhere(NO_ENROLLED_FILTERS)).toEqual({});
  });

  it("needs every word, and takes wildcards as themselves", () => {
    const where = enrolledWhere({ ...NO_ENROLLED_FILTERS, q: "anu 50%_" }) as { AND: Array<{ OR: unknown[] }> };
    expect(where.AND).toHaveLength(2);
    expect(where.AND[1]!.OR[0]).toEqual({ collegeId: { contains: "50\\%\\_", mode: "insensitive" } });
  });

  it("can ask for students without a batch, department or section", () => {
    expect(enrolledWhere({ ...NO_ENROLLED_FILTERS, batch: "-", dept: "-", section: "-" })).toEqual({
      AND: [{ batchYear: null }, { departmentCode: null }, { section: null }],
    });
  });
});

describe("links", () => {
  const path = "/admin/courses/c1/students";
  it("leave defaults out, aim at the list, and read back as they were", () => {
    expect(enrolledHref(path, NO_ENROLLED_FILTERS)).toBe(`${path}#enrolled-students`);
    const f = { q: "a&b=c", batch: "2027", dept: "AI&DS", section: "A", pageSize: 10, page: 4 } as const;
    const url = new URL(enrolledHref(path, f), "http://x");
    expect(parseEnrolledFilters(Object.fromEntries(url.searchParams))).toEqual(f);
  });

  it("another page size keeps the first student shown in view", () => {
    // Student 301 is first on page 4 of 100, page 31 of 10, and on page 2 of 200.
    const f = { ...NO_ENROLLED_FILTERS, page: 4 };
    expect(enrolledPageSizeHref(path, f, 10)).toContain("per=10&page=31");
    expect(enrolledPageSizeHref(path, f, 200)).toContain("per=200&page=2");
  });
});

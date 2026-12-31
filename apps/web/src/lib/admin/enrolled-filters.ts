import type { Prisma } from "@recx/db";
import { escapeLikePattern } from "@/app/api/search/query";

/**
 * The enrolled-student lists of a course and of a staff-enrolled sheet,
 * driven by the URL: search, class, how many a page shows, and which page.
 * Pure. Every value is untrusted: one that does not parse means "no filter",
 * never an error page. enrolledWhere() returns only the `extra` part — the
 * query passes it to scopedStudentWhere(scope, extra), which adds the role
 * and the scope.
 */

/** How many students a page may show. */
export const ENROLLED_PAGE_SIZES = [10, 100, 200] as const;
export type EnrolledPageSize = (typeof ENROLLED_PAGE_SIZES)[number];
export const ENROLLED_PAGE_SIZE: EnrolledPageSize = 100;
/** Id of the list; page links target it, so a new page starts at its top. */
export const ENROLLED_LIST_ID = "enrolled-students";
export const ENROLLED_SEARCH_MAX = 100;
/** Words of a search that are matched; the rest are ignored. */
const SEARCH_MAX_TERMS = 5;
/** A class filter's value for students who have no batch, department or section. */
export const NO_VALUE = "-";

export interface EnrolledFilters {
  /** As typed, tidied; "" = no search. */
  readonly q: string;
  /** A year, NO_VALUE, or "" for any. */
  readonly batch: string;
  /** Exactly as stored, NO_VALUE, or "" for any. */
  readonly dept: string;
  readonly section: string;
  readonly pageSize: EnrolledPageSize;
  /** 1-based. The query brings one past the end back to the last page. */
  readonly page: number;
}

export const NO_ENROLLED_FILTERS: EnrolledFilters = Object.freeze({
  q: "",
  batch: "",
  dept: "",
  section: "",
  pageSize: ENROLLED_PAGE_SIZE,
  page: 1,
});

type RawParams = Record<string, string | string[] | undefined>;

/** One line of text: no control characters (Postgres refuses a NUL), single spaces, at most `max`. */
function text(value: string | string[] | undefined, max: number): string {
  const raw = Array.isArray(value) ? value[0] : value;
  return (raw ?? "")
    .slice(0, max * 4)
    .replace(/[\p{Cc}\p{Cs}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

export function parseEnrolledFilters(params: RawParams): EnrolledFilters {
  const batch = text(params.batch, 4);
  const per = text(params.per, 4);
  const page = text(params.page, 6);
  return {
    q: text(params.q, ENROLLED_SEARCH_MAX),
    batch: batch === NO_VALUE || /^\d{4}$/.test(batch) ? batch : "",
    dept: text(params.dept, 32),
    section: text(params.section, 32),
    pageSize: ENROLLED_PAGE_SIZES.find((size) => String(size) === per) ?? ENROLLED_PAGE_SIZE,
    page: /^\d+$/.test(page) ? Math.max(1, Number(page)) : 1,
  };
}

/** Whether anything narrows the list (the page and its size do not). */
export function hasEnrolledFilters(f: EnrolledFilters): boolean {
  return f.q !== "" || f.batch !== "" || f.dept !== "" || f.section !== "";
}

/**
 * The User filter (no scope, no role). Every word of the search must be found
 * in the roll number or the name, or start the email address: "ku" would
 * otherwise match the college's own domain in everybody's.
 */
export function enrolledWhere(f: EnrolledFilters): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [];
  for (const word of f.q.split(" ").filter(Boolean).slice(0, SEARCH_MAX_TERMS)) {
    const like = escapeLikePattern(word);
    and.push({
      OR: [
        { collegeId: { contains: like, mode: "insensitive" } },
        { firstName: { contains: like, mode: "insensitive" } },
        { lastName: { contains: like, mode: "insensitive" } },
        { email: { startsWith: like, mode: "insensitive" } },
      ],
    });
  }
  if (f.batch !== "") and.push({ batchYear: f.batch === NO_VALUE ? null : Number(f.batch) });
  if (f.dept !== "") and.push({ departmentCode: f.dept === NO_VALUE ? null : f.dept });
  if (f.section !== "") and.push({ section: f.section === NO_VALUE ? null : f.section });
  return and.length === 0 ? {} : { AND: and };
}

/** `path` with these filters, at the list. Defaults are left out. */
export function enrolledHref(path: string, f: EnrolledFilters, overrides: Partial<EnrolledFilters> = {}): string {
  const next = { ...f, ...overrides };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.batch) params.set("batch", next.batch);
  if (next.dept) params.set("dept", next.dept);
  if (next.section) params.set("section", next.section);
  if (next.pageSize !== ENROLLED_PAGE_SIZE) params.set("per", String(next.pageSize));
  if (next.page > 1) params.set("page", String(next.page));
  const query = params.toString();
  return `${path}${query ? `?${query}` : ""}#${ENROLLED_LIST_ID}`;
}

/** Another page size, on the page that holds the first student shown now. */
export function enrolledPageSizeHref(path: string, f: EnrolledFilters, pageSize: EnrolledPageSize): string {
  return enrolledHref(path, f, { pageSize, page: Math.floor(((f.page - 1) * f.pageSize) / pageSize) + 1 });
}

/** The classes to choose from: what the enrolled students in scope actually have. */
export interface EnrolledClasses {
  readonly batches: readonly string[];
  readonly departments: readonly string[];
  readonly sections: readonly string[];
}

/** What both lists give their page beside the rows. */
export interface EnrolledList {
  /** The filters used, with the page brought into range. */
  readonly filters: EnrolledFilters;
  /** Enrolled students in scope, before any filter. */
  readonly enrolled: number;
  /** Those that match the filters, over every page. */
  readonly total: number;
  readonly pageCount: number;
  readonly classes: EnrolledClasses;
}

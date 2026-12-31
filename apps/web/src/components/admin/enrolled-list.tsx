import Form from "next/form";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { Button, ButtonLink, Input, Label, Select, cn } from "@recx/design";
import Link from "@/components/link";
import {
  ENROLLED_LIST_ID,
  ENROLLED_PAGE_SIZE,
  ENROLLED_PAGE_SIZES,
  ENROLLED_SEARCH_MAX,
  NO_ENROLLED_FILTERS,
  NO_VALUE,
  enrolledHref,
  enrolledPageSizeHref,
  hasEnrolledFilters,
  type EnrolledList,
} from "@/lib/admin/enrolled-filters";
import { pageWindow } from "@/components/problems/catalog-filters";

/**
 * The parts a course's gradebook and a sheet's student list share: the search
 * and class filters, how many students a page shows, and the page links. The
 * URL is the state (lib/admin/enrolled-filters.ts) and the server reads it
 * again, so they work without JavaScript; with it, next/form and Link keep
 * what is typed or ticked elsewhere on the page.
 */

const number = (n: number) => n.toLocaleString("en-IN");

function ClassSelect({ id, name, label, none, value, options }: {
  id: string;
  name: string;
  label: string;
  none: string;
  value: string;
  options: readonly string[];
}) {
  // A value from an old link that nobody has now still shows as what it is.
  const all = value === "" || options.includes(value) ? options : [value, ...options];
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <Select id={id} name={name} defaultValue={value}>
        <option value="">All</option>
        {all.map((v) => (
          <option key={v} value={v}>
            {v === NO_VALUE ? none : v}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** The list's heading, where page links land: clear of the sticky header, and focused there. */
export function EnrolledHeading({ children }: { children: React.ReactNode }) {
  return (
    <span id={ENROLLED_LIST_ID} tabIndex={-1} className="scroll-mt-32 rounded lg:scroll-mt-24">
      {children}
    </span>
  );
}

/** Search and class filters. They apply on Search or Enter, never on change (WCAG 3.2.2). */
export function EnrolledFilterForm({ path, list }: { path: string; list: EnrolledList }) {
  const f = list.filters;
  return (
    <Form
      // New filters are new starting values, which a field already on the page would not take.
      key={enrolledHref("", f, { page: 1 })}
      action={`${path}#${ENROLLED_LIST_ID}`}
      role="search"
      aria-label="Find enrolled students"
      className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,2fr)_repeat(3,minmax(0,1fr))_auto]"
    >
      {f.pageSize !== ENROLLED_PAGE_SIZE ? <input type="hidden" name="per" value={f.pageSize} /> : null}
      <div>
        <Label htmlFor="enrolled-q">Roll number, name or email</Label>
        <Input
          id="enrolled-q"
          type="search"
          name="q"
          defaultValue={f.q}
          maxLength={ENROLLED_SEARCH_MAX}
          autoComplete="off"
          spellCheck={false}
          placeholder="Any part of a name or roll number"
        />
      </div>
      <ClassSelect id="enrolled-batch" name="batch" label="Batch" none="No batch" value={f.batch} options={list.classes.batches} />
      <ClassSelect id="enrolled-dept" name="dept" label="Department" none="No department" value={f.dept} options={list.classes.departments} />
      <ClassSelect id="enrolled-section" name="section" label="Section" none="No section" value={f.section} options={list.classes.sections} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit">
          <Search className="h-4 w-4" aria-hidden />
          Search
        </Button>
        {hasEnrolledFilters(f) ? <ClearEnrolledFilters path={path} list={list} /> : null}
      </div>
    </Form>
  );
}

function ClearEnrolledFilters({ path, list }: { path: string; list: EnrolledList }) {
  return (
    <ButtonLink href={enrolledHref(path, { ...NO_ENROLLED_FILTERS, pageSize: list.filters.pageSize })} variant="ghost">
      Clear
    </ButtonLink>
  );
}

/** "Showing 101–200 of 3,355 students", and how many a page shows. */
export function EnrolledSummary({ path, list }: { path: string; list: EnrolledList }) {
  const { filters: f, total, enrolled } = list;
  const first = (f.page - 1) * f.pageSize + 1;
  const last = Math.min(total, f.page * f.pageSize);
  const noun = total === 1 ? "student" : "students";
  const filtered = hasEnrolledFilters(f);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <p role="status" className="text-sm tabular-nums text-text-secondary">
        {total === 0
          ? "No enrolled student matches."
          : list.pageCount > 1
            ? `Showing ${number(first)}–${number(last)} of ${number(total)} ${noun}`
            : `${number(total)} ${noun}`}
        {filtered ? ` (${number(enrolled)} enrolled in all)` : ""}
      </p>
      {total > ENROLLED_PAGE_SIZES[0] ? (
        <nav aria-label="Students per page" className="flex items-center gap-1 text-sm text-text-secondary">
          <span aria-hidden>Per page</span>
          {ENROLLED_PAGE_SIZES.map((size) => (
            <Link
              key={size}
              href={enrolledPageSizeHref(path, f, size) as never}
              aria-current={size === f.pageSize ? "true" : undefined}
              aria-label={`Show ${size} students per page`}
              className={cn(
                "inline-flex h-9 min-w-11 items-center justify-center rounded-lg px-2 font-medium tabular-nums",
                size === f.pageSize ? "bg-primary text-primary-fg" : "hover:bg-primary-subtle hover:text-text",
              )}
            >
              {size}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

const ITEM = "inline-flex h-9 min-w-9 items-center justify-center gap-1 rounded-lg px-2.5 text-sm font-medium tabular-nums";
const OTHER = "text-text-secondary hover:bg-primary-subtle hover:text-text";

/** Page links, to the top of the list. Nothing when there is one page. */
export function EnrolledPages({ path, list }: { path: string; list: EnrolledList }) {
  const { filters: f, pageCount } = list;
  if (pageCount <= 1) return null;
  const href = (page: number) => enrolledHref(path, f, { page }) as never;
  return (
    <nav aria-label="Student pages" className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm tabular-nums text-text-secondary">
        Page {f.page} of {pageCount}
      </p>
      <ul className="flex flex-wrap items-center gap-1">
        {f.page > 1 ? (
          <li>
            <Link href={href(f.page - 1)} rel="prev" className={cn(ITEM, OTHER)}>
              <ChevronLeft aria-hidden className="h-4 w-4" />
              Previous
            </Link>
          </li>
        ) : null}
        {pageWindow(f.page, pageCount).map((p, i) =>
          p === null ? (
            <li key={`gap-${i}`} aria-hidden className="px-1 text-muted">
              …
            </li>
          ) : (
            <li key={p}>
              <Link
                href={href(p)}
                aria-current={p === f.page ? "page" : undefined}
                aria-label={`Page ${p}`}
                className={cn(ITEM, p === f.page ? "bg-primary text-primary-fg" : OTHER)}
              >
                {p}
              </Link>
            </li>
          ),
        )}
        {f.page < pageCount ? (
          <li>
            <Link href={href(f.page + 1)} rel="next" className={cn(ITEM, OTHER)}>
              Next
              <ChevronRight aria-hidden className="h-4 w-4" />
            </Link>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}

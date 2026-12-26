import Link from "@/components/link";
import { cn } from "@recx/design";
import { CATALOG_PAGE_SIZES, pageSizeHref, type CatalogFilters } from "@/components/problems/catalog-filters";

/**
 * How many problems a page shows: 50, 100 or 200. Plain links, like the page
 * numbers, so it works without JavaScript and keeps every filter. Hidden
 * when every size would show the same list.
 */
export function CatalogPageSizes({ filters, total }: { filters: CatalogFilters; total: number }) {
  if (total <= CATALOG_PAGE_SIZES[0]) return null;
  return (
    <nav aria-label="Problems per page" className="flex items-center gap-1 text-sm text-text-secondary">
      <span aria-hidden>Per page</span>
      {CATALOG_PAGE_SIZES.map((size) => {
        const current = size === filters.pageSize;
        return (
          <Link
            key={size}
            href={pageSizeHref(filters, size)}
            aria-current={current ? "true" : undefined}
            aria-label={`Show ${size} problems per page`}
            className={cn(
              "inline-flex h-9 min-w-11 items-center justify-center rounded-lg px-2 font-medium tabular-nums",
              current ? "bg-primary text-primary-fg" : "hover:bg-primary-subtle hover:text-text",
            )}
          >
            {size}
          </Link>
        );
      })}
    </nav>
  );
}

import { cn } from "@recx/design";
import { COLLEGE_NAME } from "@/lib/brand/names";

/**
 * The college's own mark (Phase 13b).
 *
 * `Wordmark` is the PRODUCT's mark — a glyph and the words "REC Code" —
 * and it belongs in every shell's top-left, where it says which
 * application you are in. This is the INSTITUTION's mark, and it belongs
 * where the institution is making a statement: the sign-in page, the
 * password-recovery pages, the footer of a signed-in shell, the page a
 * recruiter opens to verify a record, and the checks a candidate reads
 * before an exam. The two are not interchangeable and neither replaces
 * the other.
 *
 * **Two drawings, and nothing behind either.** The artwork is REC purple
 * with the torch in gold, on transparency. Purple lettering cannot be read
 * on a dark surface, so the mark once sat on a white plaque everywhere,
 * which looked like a sticker on every dark page. Now
 * `rec-college-logo-dark.png` is the same artwork with white lettering, for
 * dark surfaces; the R and its torch keep their own colours, because the
 * gold outline holds them off the background. The sign-in page's brand
 * panel is purple in both themes, so it asks for that drawing by name.
 *
 * Elsewhere both images are in the markup and CSS shows one, so the sign-in
 * page, which ships no script, follows the theme as well. `loading="lazy"`
 * keeps the browser from fetching the hidden one. A hidden image is not
 * announced either, so both carry the same `alt`.
 *
 * It lives in `components/brand/` rather than `components/shell/` because
 * the exam tree may use it: `tests/repo/exam-isolation.test.ts` refuses
 * every import from the shell directory -- rightly, since that is where
 * the sidebar, the search and the nav live -- and a static mark is none
 * of those. Putting it here means the readiness page can carry it
 * without a hole being cut in that fence.
 *
 * A plain `<img>`, not `next/image`: the sign-in page is Pages Router with
 * `unstable_runtimeJS: false` and a size budget that asserts it ships NO
 * script at all. Width and height are the artwork's own, so the box is
 * reserved before the bytes arrive and nothing shifts.
 */

const LIGHT = "/brand/rec-college-logo.png";
const DARK = "/brand/rec-college-logo-dark.png";
/** Both drawings' own pixels, trimmed to the ink so the mark lines up with its neighbours. */
const INTRINSIC = { width: 230, height: 93 } as const;

const ARTWORK = {
  page: [
    { src: LIGHT, shown: "dark:hidden" },
    { src: DARK, shown: "hidden dark:block" },
  ],
  brand: [{ src: DARK, shown: "" }],
} as const;

/** Rendered heights. The width follows the aspect ratio. */
const HEIGHT = {
  sm: "h-9",
  md: "h-11",
  lg: "h-14",
} as const;

export function CollegeLogo({
  size = "md",
  surface = "page",
  decorative = false,
  className,
}: {
  readonly size?: keyof typeof HEIGHT;
  /** What the mark sits on: the page, which follows the theme, or the purple brand panel, which does not. */
  readonly surface?: keyof typeof ARTWORK;
  /**
   * True where the college's name is already written beside the mark, so
   * a screen reader is not made to say it twice. The mark is then
   * announced as nothing at all, which is what a repeated logo is.
   */
  readonly decorative?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        /**
         * `w-fit` because `inline-flex` is not enough: in a flex column --
         * which the sign-in page's brand panel is -- the default
         * `align-self: stretch` widened the mark's box to the full panel and
         * the mark sat in the corner of a band across the bottom.
         * Caught by looking at the page rather than by any test.
         */
        "inline-flex w-fit shrink-0 items-center py-1.5",
        className,
      )}
    >
      {/*
        A plain <img>, and the rule is disabled rather than worked around.
        `next/image` is a client component: on the sign-in page -- Pages
        Router, `unstable_runtimeJS: false`, with a size budget that
        asserts the served HTML carries NO script -- it would break the
        one page that must work before any JavaScript does. The artwork is
        a small PNG at its display size, so there is nothing for an
        optimiser to win here either.
      */}
      {ARTWORK[surface].map(({ src, shown }) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={src}
          src={src}
          alt={decorative ? "" : COLLEGE_NAME}
          width={INTRINSIC.width}
          height={INTRINSIC.height}
          loading="lazy"
          decoding="async"
          className={cn("w-auto", HEIGHT[size], shown)}
        />
      ))}
    </span>
  );
}

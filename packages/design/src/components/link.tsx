"use client";

import { useState, type ComponentProps } from "react";
import NextLink from "next/link";

/**
 * The app's link: next/link that loads the page behind it when somebody
 * points at it, touches it or tabs to it, and not merely because it is on
 * screen.
 *
 * next/link asks the server for every link in view. Each page carries the
 * menu and usually a list, so one page view cost 4 to 22 more requests, all
 * rendered on the server. Measured on 2026-12-26 (docs/CAPACITY.md §6.4):
 * two copies of the app held 500 students with that, 1,000 without it.
 *
 * `prefetch={false}` still means never.
 */
export function Link({ prefetch, onMouseEnter, onTouchStart, onFocus, ...props }: ComponentProps<typeof NextLink>) {
  const [wanted, setWanted] = useState(false);
  return (
    <NextLink
      {...props}
      prefetch={wanted ? (prefetch ?? null) : false}
      onMouseEnter={(event) => {
        setWanted(true);
        onMouseEnter?.(event);
      }}
      onTouchStart={(event) => {
        setWanted(true);
        onTouchStart?.(event);
      }}
      onFocus={(event) => {
        setWanted(true);
        onFocus?.(event);
      }}
    />
  );
}

"use client";

import { useLayoutEffect } from "react";
import { DARK_QUERY, applyTheme, readStoredTheme } from "@/lib/theme";

/**
 * Keeps the theme on <html> for as long as the page is open.
 *
 * The pre-paint script (lib/theme-script.ts) runs once, when a document
 * loads. React can rebuild <html> after that without a load: it does so when
 * hydration fails, and when the global error page comes or goes. Rebuilding
 * strips every attribute it did not render itself, `class="dark"` included,
 * and the page then stayed light until a refresh.
 *
 * A layout effect, so a rebuilt page has its theme back before it is painted.
 * It also follows the device's own setting, and a choice made in another tab,
 * on every page, whether or not a theme switch is on screen.
 */
export function ThemeKeeper() {
  useLayoutEffect(() => {
    const apply = () => applyTheme(readStoredTheme());
    apply();
    const media = window.matchMedia(DARK_QUERY);
    media.addEventListener("change", apply);
    window.addEventListener("storage", apply);
    return () => {
      media.removeEventListener("change", apply);
      window.removeEventListener("storage", apply);
    };
  }, []);
  return null;
}

import { THEME_STORAGE_KEY } from "@/lib/theme-script";

export type Theme = "light" | "dark" | "system";

export const DARK_QUERY = "(prefers-color-scheme: dark)";

/** This device's stored choice; "system" when there is none, or storage is blocked. */
export function readStoredTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

/** Put the theme on <html>. Does nothing when it is already right. */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  const dark = theme === "dark" || (theme === "system" && window.matchMedia(DARK_QUERY).matches);
  if (root.classList.contains("dark") !== dark) root.classList.toggle("dark", dark);
}

/** Store the choice for this device, and apply it even if it cannot be stored. */
export function chooseTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Not persisted; still applied for this page view.
  }
  applyTheme(theme);
}

"use client";

import { useEffect, useState } from "react";
import { Monitor, Moon, Sun } from "lucide-react";
import { cn } from "@recx/design";
import { chooseTheme, readStoredTheme, type Theme } from "@/lib/theme";

/**
 * Light / dark / system switch. The pre-paint script in
 * src/lib/theme-script.ts applies the stored choice before hydration; this
 * control only changes it. Following the device's setting live is
 * components/theme/theme-keeper.tsx, on every page.
 */
export function ThemeToggle({ compact }: { compact?: boolean }) {
  const [theme, setTheme] = useState<Theme>("system");

  useEffect(() => {
    setTheme(readStoredTheme());
  }, []);

  function update(next: Theme) {
    setTheme(next);
    chooseTheme(next);
  }

  const options: Array<{ value: Theme; icon: React.ReactNode; label: string }> = [
    { value: "light", icon: <Sun className="h-4 w-4" aria-hidden />, label: "Light theme" },
    { value: "dark", icon: <Moon className="h-4 w-4" aria-hidden />, label: "Dark theme" },
    { value: "system", icon: <Monitor className="h-4 w-4" aria-hidden />, label: "System theme" },
  ];

  return (
    <div
      role="group"
      aria-label="Color theme"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5",
        compact && "scale-90",
      )}
    >
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => update(opt.value)}
          aria-label={opt.label}
          aria-pressed={theme === opt.value}
          title={opt.label}
          className={cn(
            "rounded-md p-1.5 transition-colors",
            theme === opt.value ? "bg-primary-subtle text-primary" : "text-muted hover:text-text",
          )}
        >
          {opt.icon}
        </button>
      ))}
    </div>
  );
}

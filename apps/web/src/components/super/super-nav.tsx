"use client";

import Link from "@/components/link";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  CalendarDays,
  Database,
  Flag,
  Gauge,
  Gavel,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  Palette,
  Plug,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  UserCog,
  UserX,
  Users,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@recx/design";
import { isSuperNavActive, SUPER_NAV } from "@/components/super/nav";

const ICONS: Readonly<Record<string, LucideIcon>> = {
  "/super": LayoutDashboard,
  "/super/users": Users,
  "/super/roles": KeyRound,
  "/super/settings/branding": Palette,
  "/super/settings/policy": ShieldCheck,
  "/super/settings/inactivity": UserX,
  "/super/calendar": CalendarDays,
  "/super/settings/judge": Gavel,
  "/super/settings/ai": Bot,
  "/super/settings/tabs": LayoutGrid,
  "/super/settings/integrations": Plug,
  "/super/audit": ScrollText,
  "/super/impersonate": UserCog,
  "/super/flags": Flag,
  "/super/integrity": ShieldAlert,
  "/super/vitals": Gauge,
  "/super/jobs": Activity,
  "/super/data": Database,
};

/** Sidebar on wide screens, a wrapped list on narrow ones (no horizontal scroll). */
export function SuperNav() {
  const pathname = usePathname();
  return (
    <ul className="flex flex-wrap gap-1 lg:flex-col lg:flex-nowrap">
      {SUPER_NAV.map((item) => {
        const active = isSuperNavActive(pathname, item.href);
        const Icon = ICONS[item.href] ?? LayoutDashboard;
        return (
          <li key={item.href}>
            <Link
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors",
                active
                  ? "bg-danger-subtle font-semibold text-danger underline decoration-2 underline-offset-4"
                  : "text-text-secondary hover:bg-primary-subtle hover:text-text",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              {item.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

import {
  Accessibility,
  Bell,
  Bookmark,
  BookOpenCheck,
  Calculator,
  ClipboardList,
  CalendarHeart,
  CircleQuestionMark,
  Cpu,
  Swords,
  SquareCode,
  GraduationCap,
  Briefcase,
  MessagesSquare,
  PenLine,
  History,
  LayoutDashboard,
  ListChecks,
  Target,
  StickyNote,
  Trophy,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import type { NavIconKey } from "@/components/shell/nav";

const ICONS: Readonly<Record<NavIconKey, LucideIcon>> = {
  dashboard: LayoutDashboard,
  problems: SquareCode,
  sheets: ListChecks,
  learn: GraduationCap,
  courses: BookOpenCheck,
  revision: History,
  contests: Swords,
  assessments: ClipboardList,
  aptitude: Calculator,
  placement: Target,
  interviews: Briefcase,
  mock: MessagesSquare,
  written: PenLine,
  leaderboard: Trophy,
  profile: UserRound,
  bookmarks: Bookmark,
  notes: StickyNote,
  notifications: Bell,
  leave: CalendarHeart,
  help: CircleQuestionMark,
  judge: Cpu,
  accessibility: Accessibility,
};

/** Decorative icon for a nav entry; the visible label carries the meaning. */
export function NavIcon({ name, className }: { name: NavIconKey; className?: string }) {
  const Icon = ICONS[name];
  return <Icon className={className} aria-hidden />;
}

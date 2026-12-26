import Link from "@/components/link";
import { cn } from "@recx/design";

const TABS = [
  ["questions", "Questions", "/admin/aptitude"],
  ["quizzes", "Quizzes", "/admin/aptitude/quizzes"],
  ["topics", "Topics and practice", "/admin/aptitude/topics"],
  ["mocks", "Full mocks", "/admin/aptitude/mocks"],
] as const;

/** The parts of aptitude an admin runs, on every one of its main pages. */
export function AptitudeTabs({ active }: { active: (typeof TABS)[number][0] }) {
  return (
    <nav aria-label="Aptitude" className="flex flex-wrap gap-x-1 border-b border-border">
      {TABS.map(([key, label, href]) => (
        <Link
          key={key}
          href={href}
          aria-current={key === active ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex min-h-10 items-center whitespace-nowrap border-b-2 px-3 text-sm",
            key === active ? "border-primary font-medium text-primary" : "border-transparent text-text-secondary hover:text-text",
          )}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

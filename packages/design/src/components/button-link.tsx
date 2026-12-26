import { cn } from "../utils";
import { sizeClasses, variantClasses, type Size, type Variant } from "./button";
import { Link } from "./link";

/**
 * A link that looks like a button. In a file of its own because Link is
 * client code: beside Button, every page with a plain submit button would
 * ship it (apps/web/size-budgets.json, `serverRendered`).
 */
export function ButtonLink({
  href,
  variant = "primary",
  size = "md",
  className,
  children,
  ...props
}: {
  href: string;
  variant?: Variant;
  size?: Size;
  className?: string;
  children: React.ReactNode;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <Link
      href={href as never}
      className={cn(
        "inline-flex items-center justify-center font-medium transition-colors select-none",
        variantClasses[variant],
        sizeClasses[size],
        className,
      )}
      {...props}
    >
      {children}
    </Link>
  );
}

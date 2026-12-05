import type { Metadata } from "next";
import { requireUser } from "@/lib/auth/guards";
import { COLLEGE_NAME, PRODUCT_NAME } from "@/lib/brand/names";

export const metadata: Metadata = { title: "Accessibility" };

/**
 * The contact named in docs/ACCESSIBILITY.md. The college has not named the
 * person yet; the statement says so plainly rather than inventing an address.
 * Replace with the name and email once they are confirmed.
 */
const ACCESSIBILITY_CONTACT = "To be named by the college";
const LAST_REVIEWED = "10 October 2026";

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`${id}-heading`} className="scroll-mt-20">
      <h2 id={`${id}-heading`} className="font-display text-lg font-semibold tracking-tight">
        {title}
      </h2>
      <div className="mt-3 space-y-3 text-sm leading-relaxed text-text-secondary [&_strong]:font-semibold [&_strong]:text-text">
        {children}
      </div>
    </section>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border bg-elevated px-1.5 py-0.5 font-sans text-xs text-text">{children}</kbd>;
}

/** The accessibility statement (mirrors docs/ACCESSIBILITY.md). */
export default async function AccessibilityPage() {
  await requireUser();

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="font-display text-2xl font-bold tracking-tight">Accessibility</h1>
      <p className="mt-1 text-sm text-text-secondary">
        {PRODUCT_NAME} aims to meet WCAG 2.2 AA for every student at {COLLEGE_NAME}. Last reviewed {LAST_REVIEWED}.
      </p>

      <div className="mt-8 space-y-10">
        <Section id="keyboard" title="Keyboard shortcuts">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              <Kbd>Ctrl</Kbd> + <Kbd>K</Kbd> (<Kbd>⌘</Kbd> + <Kbd>K</Kbd> on a Mac), or <Kbd>/</Kbd>, opens search.{" "}
              <Kbd>Esc</Kbd> closes it and any dialog.
            </li>
            <li>
              In the code editor, Tab indents. Press <Kbd>Esc</Kbd> then <Kbd>Tab</Kbd> to move on, or{" "}
              <Kbd>Ctrl</Kbd> + <Kbd>M</Kbd> (<Kbd>Ctrl</Kbd> + <Kbd>Shift</Kbd> + <Kbd>M</Kbd> on a Mac) to make Tab
              move focus.
            </li>
          </ul>
        </Section>

        <Section id="report" title="Report a barrier">
          <p>
            <strong>Contact:</strong> {ACCESSIBILITY_CONTACT}. Until then, tell your faculty coordinator, with the page,
            what went wrong, and your browser and any assistive technology.
          </p>
        </Section>
      </div>
    </div>
  );
}

import Link from "@/components/link";
import { ChevronLeft, Lock } from "lucide-react";
import { Card } from "@recx/design";
import { sebLaunchUrl } from "@recx/shared";
import { LaunchExamBrowser } from "@/components/exam/launch-exam-browser";
import { SebWorkerReset } from "@/components/exam/seb-worker-reset";

/**
 * What a student sees on a practice problem an admin has locked to Safe
 * Exam Browser or REC Exam Browser (December 2026), when the page was not
 * opened in it. Server-rendered and statement-free: nothing about the
 * problem but its title reaches a browser that is not the required one.
 * Run and Submit refuse on their own as well (server/actions/judge.ts); this
 * is what the student is told, and how to get into the right browser.
 */
export function ProblemLockdownGate(props: {
  readonly mode: "SEB" | "RECX";
  readonly slug: string;
  readonly title: string;
  /** The absolute `sebs://` / `seb://` config URL source, with its token (SEB only). */
  readonly sebConfigUrl?: string;
  /** The request came from Safe Exam Browser but without its keys: a stale service worker, usually. */
  readonly inSebWithoutKeys?: boolean;
}) {
  const seb = props.mode === "SEB";
  return (
    <div className="mx-auto max-w-2xl px-4 py-10">
      <Link
        href="/problems"
        className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-text-secondary hover:text-text"
      >
        <ChevronLeft className="h-4 w-4" aria-hidden />
        Problems
      </Link>
      <Card className="p-6">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-subtle text-primary">
            <Lock className="h-4 w-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <h1 className="font-display text-xl font-semibold text-text">{props.title}</h1>
            <p className="mt-1 text-sm text-text-secondary">
              {seb
                ? "Your staff have set this problem to be solved in Safe Exam Browser. Open it there to read it, run your code and submit."
                : "Your staff have set this problem to be solved in REC Exam Browser. Open it there to read it, run your code and submit."}
            </p>
          </div>
        </div>

        {seb ? (
          <div className="mt-5 space-y-3">
            {props.inSebWithoutKeys ? <SebWorkerReset /> : null}
            <div className="flex flex-wrap gap-2">
              {props.sebConfigUrl ? (
                <a
                  href={sebLaunchUrl(props.sebConfigUrl)}
                  className="rounded-md bg-primary px-3 py-2 text-sm font-semibold text-primary-fg focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  Open in Safe Exam Browser
                </a>
              ) : null}
              <a
                href={`/api/problems/seb-config/${encodeURIComponent(props.slug)}`}
                className="rounded-md border border-border px-3 py-2 text-sm font-semibold text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                Download the .seb file
              </a>
            </div>
            <p className="text-xs text-text-secondary">
              Safe Exam Browser has to be installed on this computer. If the first button does nothing, download the
              file and open it.
            </p>
          </div>
        ) : (
          <div className="mt-5 space-y-3">
            <LaunchExamBrowser slug={props.slug} launchPath={`/api/problems/browser/launch/${encodeURIComponent(props.slug)}`} />
            <p className="text-xs text-text-secondary">
              REC Exam Browser has to be installed on this computer, and version 1.1.0 or later, which can open practice problems.{" "}
              <Link href="/exam-browser" className="font-medium text-primary hover:underline">
                Get REC Exam Browser
              </Link>
            </p>
          </div>
        )}
      </Card>
    </div>
  );
}

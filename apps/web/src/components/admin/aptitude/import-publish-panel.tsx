"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@recx/design";
import { publishAptitudeImportWithoutReview } from "@/server/actions/super-aptitude";

type Failure = { line: number; displayCode: string; message: string };

/**
 * "Publish without review" for every draft one import created (December
 * 2026). SUPER_ADMIN only; the page renders it for nobody else, and the
 * action checks again. Behind a checkbox, because it is irreversible for as
 * many questions as the file held.
 */
export function ImportPublishPanel({ importId, pending: count }: { importId: string; pending: number }) {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{ published: number; failed: Failure[] } | null>(null);
  const [pending, start] = useTransition();

  return (
    <section className="space-y-3 rounded-md border border-warning/30 p-4">
      <div className="space-y-1">
        <h2 className="text-sm font-semibold">Publish without review</h2>
        <p className="text-xs text-muted">
          {count} question{count === 1 ? "" : "s"} from this file {count === 1 ? "is" : "are"} still a draft. Publishing
          skips the second reader; every other check still applies, and a question that fails one stays a draft with its
          reason. Once published, students can be scored on a question and its wording, options and answer can never
          change.
        </p>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} className="mt-0.5" />
        <span>I have checked these questions, their answer keys and their worked explanations myself.</span>
      </label>
      <Button
        size="sm"
        variant="secondary"
        loading={pending}
        disabled={!checked || count === 0}
        onClick={() => {
          setError(null);
          setOutcome(null);
          start(async () => {
            const result = await publishAptitudeImportWithoutReview({ importId, confirm: true });
            if (result.ok) {
              setOutcome(result.data);
              setChecked(false);
              router.refresh();
            } else setError(result.error ?? "That did not work.");
          });
        }}
      >
        Publish {count} question{count === 1 ? "" : "s"} without review
      </Button>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      {outcome ? (
        <div role="status" className="space-y-1 text-sm">
          <p className="text-success">
            Published {outcome.published} question{outcome.published === 1 ? "" : "s"}.
          </p>
          {outcome.failed.length > 0 ? (
            <>
              <p className="text-warning">
                {outcome.failed.length} stayed a draft:
              </p>
              <ul className="list-disc space-y-0.5 pl-5 text-xs text-text-secondary">
                {outcome.failed.map((failure) => (
                  <li key={failure.displayCode}>
                    Line {failure.line} ({failure.displayCode}): {failure.message}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

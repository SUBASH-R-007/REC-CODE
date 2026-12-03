"use client";

import { useId, useState } from "react";
import { FlaskConical, RefreshCw, Rocket } from "lucide-react";
import { Button } from "@recx/design";
import { publishProblemVersion, refreshValidation, startProblemValidation } from "@/server/actions/admin-problems";
import { useActionRunner } from "./use-action";

/**
 * Validation and publish controls of one revision. Publish carries the
 * Problem.version the page was rendered with (expectedProblemVersion), so a
 * stale page can never publish over a newer revision; the server re-checks
 * every gate. After a publish the page re-renders and its status region
 * reads "Published revision N".
 *
 * "Publish without validation" is offered only when validation is the one
 * thing left blocking (canSkipValidation), behind its own checkbox, so it is
 * never the default and never silent: the server waives the validation
 * blockers only and audits it.
 */
export function ValidationControls({
  versionId,
  canValidate,
  publishable,
  canSkipValidation = false,
  expectedProblemVersion,
}: {
  versionId: string;
  canValidate: boolean;
  publishable: boolean;
  /** Only validation blocks publishing: offer "Publish without validation". */
  canSkipValidation?: boolean;
  expectedProblemVersion: number;
}) {
  const id = useId();
  const [skip, setSkip] = useState(false);
  const skipping = canSkipValidation && !publishable && skip;
  const start = useActionRunner();
  const refresh = useActionRunner();
  const publish = useActionRunner();
  const error = publish.error ?? start.error ?? refresh.error;
  return (
    <div className="space-y-3">
      {canSkipValidation && !publishable && (
        <label htmlFor={`${id}-skip`} className="flex items-start gap-2 text-sm text-text">
          <input
            id={`${id}-skip`}
            type="checkbox"
            checked={skip}
            onChange={(e) => setSkip(e.target.checked)}
            className="mt-0.5 h-4 w-4 accent-primary"
          />
          <span>Publish without validation. Time limits fall back to the base limit for each language.</span>
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={!canValidate}
          loading={start.pending}
          onClick={() =>
            start.run(() => startProblemValidation({ versionId }), {
              success: (d) => `Validation started: ${d.runs} model solution run(s) queued on the judge.`,
            })
          }
        >
          {!start.pending && <FlaskConical className="h-4 w-4" aria-hidden />}
          Start validation
        </Button>
        <Button
          type="button"
          variant="ghost"
          disabled={!canValidate}
          loading={refresh.pending}
          onClick={() => refresh.run(() => refreshValidation({ versionId }))}
        >
          {!refresh.pending && <RefreshCw className="h-4 w-4" aria-hidden />}
          Check progress
        </Button>
        <Button
          type="button"
          variant={skipping ? "danger" : "primary"}
          disabled={!publishable && !skipping}
          loading={publish.pending}
          onClick={() =>
            publish.run(
              () => publishProblemVersion({ versionId, expectedProblemVersion, ...(skipping ? { skipValidation: true } : {}) }),
              { success: (d) => `Revision ${d.revision} is now live${skipping ? " (published without validation)" : ""}.` },
            )
          }
        >
          {!publish.pending && <Rocket className="h-4 w-4" aria-hidden />}
          {skipping ? "Publish without validation" : "Publish"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

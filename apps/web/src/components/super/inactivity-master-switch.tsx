"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Power, PowerOff } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { ENFORCE_CONFIRMATION } from "@recx/shared";
import { setInactivityRulesEnabled } from "@/server/actions/super-inactivity";

/**
 * The inactivity rules as one switch (trial-run request). Every live
 * policy's enforcement moves together; OFF is one click, ON needs the same
 * typed confirmation as a single policy.
 */
export function InactivityMasterSwitch({
  live,
  enforcing,
}: {
  /** How many policies are live (one for everyone, or one per scope). */
  live: number;
  /** Of those, how many the nightly job acts on. */
  enforcing: number;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const on = enforcing > 0;

  const change = (next: boolean) => {
    setError(null);
    setDone(null);
    start(async () => {
      const result = await setInactivityRulesEnabled({ enabled: next, confirmation: next ? typed : undefined });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setTyped("");
      setDone(
        next
          ? "The inactivity rules are ON. The nightly job acts at 02:00."
          : "The inactivity rules are OFF. Nothing happens to any student; restrictions already in place stay until lifted on the inactivity review page.",
      );
      router.refresh();
    });
  };

  if (live === 0) {
    return <p className="text-sm text-text-secondary">No policy is live, so the rules are off. Draft one below and make it live.</p>;
  }

  return (
    <div className="space-y-3">
      <p className="text-sm">
        <strong>
          {on
            ? enforcing === live
              ? "ON — the nightly job acts on the live policy."
              : `PARTLY ON — ${enforcing} of ${live} live policies act; the rest only report.`
            : "OFF — the nightly job only reports. Nobody is nudged, paused or told anything."}
        </strong>
      </p>
      {done ? (
        <p role="status" className="rounded-lg border border-success/40 bg-success-subtle p-3 text-sm">
          {done}
        </p>
      ) : null}
      <div className="flex flex-wrap items-end gap-3">
        {on ? (
          <Button type="button" variant="outline" loading={pending} onClick={() => change(false)}>
            {!pending && <PowerOff className="h-4 w-4" aria-hidden />}
            Turn the inactivity rules off
          </Button>
        ) : null}
        {enforcing < live ? (
          <form
            className="flex flex-wrap items-end gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              change(true);
            }}
          >
            <Field
              label={`Type ${ENFORCE_CONFIRMATION} to turn them on`}
              htmlFor="inactivity-master-confirm"
              hint="Recorded against your name at SECURITY level."
            >
              <Input
                id="inactivity-master-confirm"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            <Button type="submit" loading={pending} disabled={typed.trim() !== ENFORCE_CONFIRMATION}>
              {!pending && <Power className="h-4 w-4" aria-hidden />}
              Turn the inactivity rules on
            </Button>
          </form>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

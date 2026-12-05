"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Lock, LockOpen } from "lucide-react";
import { Button, useToast } from "@recx/design";
import { setLoginLockout } from "@/server/actions/super-settings";

/**
 * Turn the wrong-password lock on or off (trial-run request,
 * SECURITY-audited). The copy says what "off" keeps, because a switch that
 * reads like "no limits at all" invites the wrong decision either way.
 */
export function LoginLockoutForm({ enabled }: { enabled: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const next = !enabled;

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-secondary">
        {enabled
          ? "On. After five wrong passwords for one account from one device (or thirty from anywhere), sign-in is refused for up to five minutes. A correct password clears the count."
          : "Off. Nobody is locked out for wrong passwords. One guard stays: a hundred failed sign-ins from one network address in five minutes are refused, so a script cannot overload the server."}
      </p>
      {error && (
        <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        variant={next ? "primary" : "outline"}
        loading={busy}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await setLoginLockout({ enabled: next });
            if (result.ok) {
              toast(result.data.enabled ? "The wrong-password lock is on." : "The wrong-password lock is off.", "success");
              router.refresh();
            } else {
              setError(result.error);
            }
          })
        }
      >
        {next ? <Lock className="h-4 w-4" aria-hidden /> : <LockOpen className="h-4 w-4" aria-hidden />}
        {next ? "Turn the lock on" : "Turn the lock off"}
      </Button>
      <p className="text-xs text-muted">
        Takes effect within ten seconds. Accounts with an authenticator app are still asked for a code either way.
      </p>
    </div>
  );
}

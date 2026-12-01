"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ShieldCheck, ShieldOff } from "lucide-react";
import { Button, useToast } from "@recx/design";
import { setSecondFactorPolicy } from "@/server/actions/super-settings";

/**
 * Require a second factor of admin accounts, or stop requiring it
 * (Phase 16j, SECURITY-audited).
 *
 * The asymmetry in the copy is the asymmetry in the behaviour, and it is
 * worth a sentence on screen: switching this OFF stops NEW admins being
 * made to enrol, and does not weaken an account that already has an
 * authenticator app — a confirmed credential is always asked for at
 * sign-in. Taking one off is the holder's own action, with a current code.
 */
export function SecondFactorPolicyForm({ required, configured }: { required: boolean; configured: boolean }) {
  const router = useRouter();
  const { toast } = useToast();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const next = !required;

  return (
    <div className="space-y-3">
      <p className="text-sm text-text-secondary">
        {required
          ? "Every admin and super-admin must set up an authenticator app. Until then every admin page and every staff action refuses; their dashboard and profile still open."
          : "Optional. Anybody who has set one up is still asked for a code at every sign-in."}
      </p>
      {!configured && (
        <p className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-sm text-text">
          This server has no <code className="font-mono">TOTP_ENCRYPTION_KEY</code>, so nobody can set up an app yet and
          requiring one is refused until it is configured.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        variant={next ? "primary" : "outline"}
        loading={busy}
        disabled={next && !configured}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await setSecondFactorPolicy({ required: next });
            if (result.ok) {
              toast(result.data.required ? "A second factor is now required of admins." : "No longer required.", "success");
              router.refresh();
            } else {
              setError(result.error);
            }
          })
        }
      >
        {next ? <ShieldCheck className="h-4 w-4" aria-hidden /> : <ShieldOff className="h-4 w-4" aria-hidden />}
        {next ? "Require a second factor of admins" : "Stop requiring it"}
      </Button>
    </div>
  );
}

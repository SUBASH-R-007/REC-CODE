"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, useToast } from "@recx/design";
import type { GoogleSetup, SignInMethod } from "@recx/shared/google-sign-in";
import { SUPER_ADMIN_LOGIN_PATH } from "@/lib/auth/login-door";
import { setSignInMethod } from "@/server/actions/super-settings";

/**
 * Password, Google, or both (December 2026, SECURITY-audited). A choice that
 * the server would refuse is disabled here with its reason beside it; the
 * refusal itself is in `setSignInMethod`.
 */
const CHOICES: readonly { value: SignInMethod; label: string; detail: string }[] = [
  { value: "PASSWORD", label: "Password", detail: "Roll number or college email, and a password." },
  { value: "BOTH", label: "Password or Google", detail: "Each person uses whichever they like." },
  {
    value: "GOOGLE",
    label: "Google only",
    detail: "Passwords stop working for everyone except super-admins, who keep theirs as the way back in.",
  },
];

export interface SignInMethodFormProps {
  readonly method: SignInMethod;
  readonly stored: SignInMethod;
  readonly setup: GoogleSetup;
  readonly redirectUri: string;
  readonly domains: readonly string[];
  readonly proven: boolean;
  readonly outside: number;
}

export function SignInMethodForm({ method, stored, setup, redirectUri, domains, proven, outside }: SignInMethodFormProps) {
  const router = useRouter();
  const { toast } = useToast();
  const [choice, setChoice] = useState<SignInMethod>(method);
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const ready = setup === "ready";
  const superAdminLogin = new URL(SUPER_ADMIN_LOGIN_PATH, redirectUri).href;
  const unavailable = (value: SignInMethod) =>
    value !== method && ((value !== "PASSWORD" && !ready) || (value === "GOOGLE" && !proven));

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => {
          setError(null);
          const result = await setSignInMethod({ method: choice });
          if (result.ok) {
            toast("Saved. It applies to the next sign-in.", "success");
            router.refresh();
          } else {
            setError(result.error);
          }
        });
      }}
    >
      {setup === "missing" && (
        <p className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-sm text-text">
          Google is not set up on this server yet, so only passwords work. It needs a client ID, a client secret and the
          college&rsquo;s email domain. The steps are in docs/RUNBOOK.md §2.40.
        </p>
      )}
      {setup === "address" && (
        <p className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-sm text-text">
          Google only works with a site that has a name, such as code.example.edu.in, and https. This one is set up with
          a bare address, so only passwords work until it has a name.
        </p>
      )}
      {stored !== method && (
        <p className="text-sm text-text-secondary">
          “{CHOICES.find((c) => c.value === stored)?.label}” is saved and will apply again once Google is set up. Save
          “Password” to clear it.
        </p>
      )}

      <fieldset className="space-y-2" disabled={busy}>
        <legend className="sr-only">How people sign in</legend>
        {CHOICES.map(({ value, label, detail }) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-start gap-3 text-sm has-disabled:cursor-default">
            <input
              type="radio"
              name="sign-in-method"
              value={value}
              className="mt-1"
              checked={choice === value}
              disabled={unavailable(value)}
              onChange={() => setChoice(value)}
            />
            <span>
              <span className="font-medium">{label}</span>
              <span className="block text-text-secondary">{detail}</span>
              {ready && value === "GOOGLE" && value !== method && !proven && (
                <span className="block text-text-secondary">
                  Available after somebody has signed in with Google here once. Choose “Password or Google” first and
                  try it.
                </span>
              )}
            </span>
          </label>
        ))}
      </fieldset>

      {ready && (
        <div className="space-y-1 text-sm text-text-secondary">
          <p>
            A Google account is matched to the email on the person&rsquo;s record. Only {domains.join(", ")} accounts are
            accepted, and signing in never creates an account.
          </p>
          {outside > 0 && (
            <p>
              {outside} {outside === 1 ? "person has" : "people have"} an email on another domain and cannot use Google.
              With “Google only” they could not sign in until their email is corrected.
            </p>
          )}
          <p>
            Address to register with Google: <code className="font-mono break-all">{redirectUri}</code>
          </p>
        </div>
      )}
      {choice === "GOOGLE" && (
        <p className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-sm text-text">
          For Safe Exam Browser, students sign in with Google in their usual browser and press “Open in Safe Exam
          Browser”. Opening a downloaded settings file by hand will not sign them in.
        </p>
      )}
      {(choice === "GOOGLE" || method === "GOOGLE") && (
        <p className="rounded-xl border border-warning/30 bg-warning-subtle px-3.5 py-2.5 text-sm text-text">
          Super-admins sign in with their password at <code className="font-mono break-all">{superAdminLogin}</code>. The
          sign-in page does not show or mention it, so save the address now.
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      )}
      <Button type="submit" loading={busy} disabled={choice === stored}>
        Save
      </Button>
    </form>
  );
}

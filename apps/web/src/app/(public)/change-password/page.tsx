import type { Metadata } from "next";
import Link from "next/link";
import { KeyRound } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { changePasswordErrorMessage } from "@/lib/auth/change-password-errors";
import { PASSWORD_MIN_LENGTH } from "@/lib/auth/password";
import { COLLEGE_NAME, PRODUCT_NAME } from "@/lib/brand/names";
import { CollegeLogo } from "@/components/brand/college-logo";

export const metadata: Metadata = {
  title: "Change your password",
  description: `Change your ${PRODUCT_NAME} password with the one you have now.`,
  robots: { index: false, follow: false },
};

const MESSAGE_ID = "change-password-message";

/**
 * `/change-password` — change a password with the current one (2026-12-01).
 *
 * It replaces `/forgot-password`, which emailed a one-time link: this
 * deployment sends no mail, so that link could never arrive. Somebody who
 * knows their password changes it here (or from Profile → Settings once
 * signed in). Somebody who has forgotten it asks their department, which
 * sets a temporary password they must replace at their next sign-in.
 *
 * Public and a plain form, like the sign-in page: a server component with no
 * client code, so it works without JavaScript. Every refusal comes back as a
 * code and the fields come back empty. Nothing from the request is echoed,
 * and the browser is never asked to keep a password in a URL.
 */
export default async function ChangePasswordPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const query = await searchParams;
  const error = changePasswordErrorMessage(query.error);
  const described = error ? { "aria-describedby": MESSAGE_ID } : {};

  return (
    <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-md px-4 py-10 outline-none sm:py-16">
      {/* The mark above the card, as on the sign-in page: a page that asks
          for a password is the shape of a phishing page. */}
      <div className="mb-6 flex justify-center">
        <CollegeLogo size="md" />
      </div>
      <div className="rounded-2xl border border-border bg-surface p-6 shadow-card sm:p-8">
        <h1 className="font-display text-2xl font-bold tracking-tight">Change your password</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Enter your current password, then the new one twice. You will be signed out everywhere and can sign in with
          the new password straight away.
        </p>

        <form method="post" action="/api/auth/change-password" className="mt-6 space-y-4">
          {error && (
            <p
              id={MESSAGE_ID}
              role="alert"
              className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger"
            >
              {error}
            </p>
          )}

          <Field label="Roll number or college email" htmlFor="identifier">
            <Input
              id="identifier"
              name="identifier"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              maxLength={254}
              placeholder="Roll number or you@rajalakshmi.edu.in"
              autoFocus
              {...described}
            />
          </Field>
          <Field label="Current password" htmlFor="current">
            <Input
              id="current"
              name="current"
              type="password"
              autoComplete="current-password"
              required
              maxLength={1024}
              {...described}
            />
          </Field>
          <Field
            label="New password"
            htmlFor="next"
            hint={`At least ${PASSWORD_MIN_LENGTH} characters, with a letter and a number.`}
          >
            <Input
              id="next"
              name="next"
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={1024}
            />
          </Field>
          <Field label="New password again" htmlFor="confirm">
            <Input
              id="confirm"
              name="confirm"
              type="password"
              autoComplete="new-password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              maxLength={1024}
            />
          </Field>

          <Button type="submit" className="w-full" size="lg">
            <KeyRound className="h-4 w-4" aria-hidden />
            Change my password
          </Button>
        </form>

        <div className="mt-6 space-y-3 border-t border-border pt-5 text-sm text-text-secondary">
          <p>
            {/* /login is the Pages Router page, so this is a real navigation either way. */}
            <Link href="/login" className="font-medium text-primary underline-offset-2 hover:underline">
              Back to sign in
            </Link>
          </p>
          <p>
            <strong className="font-medium text-text">Forgotten your current password?</strong> Ask your department
            coordinator to set a temporary one. You will choose your own the next time you sign in.
          </p>
        </div>
      </div>
      <p className="mt-6 text-center text-xs text-muted">
        {PRODUCT_NAME} · {COLLEGE_NAME}
      </p>
    </main>
  );
}

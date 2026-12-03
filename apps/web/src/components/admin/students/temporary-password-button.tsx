"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { KeyRound } from "lucide-react";
import { Button, Dialog, Field, Input, Textarea, useToast } from "@recx/design";
import { setStudentTemporaryPassword } from "@/server/actions/admin-students";

const MIN_REASON = 5;

/**
 * "Set a temporary password" for one in-scope student (2026-12-01).
 *
 * With no emailed reset link, this is how somebody who has forgotten their
 * password gets back in: the coordinator sets one, tells the student, and the
 * student is made to choose their own at their next sign-in.
 *
 * Its own dialog rather than `ReasonDialog`, because it needs the password
 * twice as well as a reason. The dialog is rendered beside the button, not
 * inside any form (see apps/web/test/no-nested-forms.test.ts).
 */
export function TemporaryPasswordButton({
  userId,
  name,
  minLength,
}: {
  userId: string;
  name: string;
  minLength: number;
}) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const close = () => {
    if (pending) return;
    setPassword("");
    setConfirm("");
    setReason("");
    setError(null);
    setOpen(false);
  };

  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        <KeyRound className="h-4 w-4" aria-hidden />
        Set a temporary password
      </Button>
      <Dialog open={open} onClose={close} title={`Set a temporary password for ${name}?`}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (password !== confirm) {
              setError("The two passwords do not match.");
              return;
            }
            if (reason.trim().length < MIN_REASON) {
              setError(`Give a reason of at least ${MIN_REASON} characters — it is recorded in the audit log.`);
              return;
            }
            setError(null);
            startTransition(async () => {
              const result = await setStudentTemporaryPassword({ userId, password, confirm, reason: reason.trim() });
              if (result.ok) {
                toast(`${name} has a temporary password and was signed out everywhere.`, "success");
                setPassword("");
                setConfirm("");
                setReason("");
                setOpen(false);
                router.refresh();
              } else {
                setError(result.error);
              }
            });
          }}
        >
          <div className="space-y-2 text-sm text-text-secondary">
            <p>
              For a student who has forgotten their password. Tell them this password yourself; it is not sent
              anywhere.
            </p>
            <p>
              Every session of theirs ends now. When they next sign in with it they must choose their own before they
              can do anything else.
            </p>
          </div>
          {error && (
            <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
              {error}
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Temporary password"
              htmlFor={`${id}-password`}
              hint={`At least ${minLength} characters, with a letter and a number.`}
            >
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="new-password"
                required
                minLength={minLength}
                maxLength={1024}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            <Field label="Temporary password again" htmlFor={`${id}-confirm`}>
              <Input
                id={`${id}-confirm`}
                type="password"
                autoComplete="new-password"
                required
                minLength={minLength}
                maxLength={1024}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
              />
            </Field>
          </div>
          <Field label="Reason" htmlFor={`${id}-reason`} hint="Recorded in the audit log with your name.">
            <Textarea
              id={`${id}-reason`}
              rows={2}
              required
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </Field>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" variant="danger" loading={pending}>
              Set temporary password
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

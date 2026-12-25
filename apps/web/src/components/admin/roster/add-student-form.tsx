"use client";

import { useActionState, useState } from "react";
import { PencilLine, UserPlus } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { addStudent, type StudentUpdatePreview } from "@/server/actions/admin-roster";
import { FIELD_LABEL, show } from "@/components/admin/roster/diff-table";

/**
 * One student, typed in. A real `<form>` bound to the server action, so it
 * submits before hydration; a refusal — a cohort outside this admin's
 * scope, a field the roster schema will not accept — is shown above the
 * fields in the plan's own words. A roll number that is already here comes
 * back as what would change, with a button that updates that student.
 *
 * The fields and their bounds are `rosterRowSchema`'s, and the names match
 * the CSV columns, so what an admin learns here is what a roster file
 * needs.
 *
 * The password is optional and last (Phase 11f). Left blank, the account
 * arrives without one and its owner sets it through the one-time link
 * (docs/SECURITY.md §2) — still the better path where email works. Filled
 * in, it is what the student signs in with once, and they are made to
 * replace it before they can reach any other page.
 */
export function AddStudentForm({
  batchYear,
  departmentCode,
  minLength,
}: {
  batchYear: number;
  departmentCode: string | null;
  minLength: number;
}) {
  const [state, formAction, pending] = useActionState(addStudent, null);
  const error = state && !state.ok ? state.error : null;
  const preview = state?.ok ? state.data : null;
  // React empties a form once its action returns; what was typed goes back in.
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const value = (field: string, first = "") => typed[field] ?? preview?.fields[field] ?? first;

  return (
    <div className="space-y-5">
      {preview && <ConfirmUpdate preview={preview} action={formAction} pending={pending} />}
      <form
        action={formAction}
        onSubmit={(e) => {
          const data = new FormData(e.currentTarget);
          setTyped(Object.fromEntries([...data].flatMap(([k, v]) => (typeof v === "string" && k !== "initialPassword" ? [[k, v]] : []))));
        }}
        className="space-y-4"
        aria-busy={pending || undefined}
      >
        {error && (
          <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
            {error}
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Roll number" htmlFor="collegeId" hint="4–32 letters or digits. The join key with the roster.">
            <Input id="collegeId" name="collegeId" defaultValue={value("collegeId")} required maxLength={32} autoCapitalize="characters" spellCheck={false} />
          </Field>
          <Field label="LMS user id" htmlFor="lmsUserId" hint="From REC Learning. Every roster row has one.">
            <Input id="lmsUserId" name="lmsUserId" defaultValue={value("lmsUserId")} required maxLength={64} spellCheck={false} />
          </Field>
        </div>

        <Field label="College email" htmlFor="email">
          <Input id="email" name="email" defaultValue={value("email")} type="email" required maxLength={254} autoCapitalize="none" spellCheck={false} />
        </Field>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="First name" htmlFor="firstName">
            <Input id="firstName" name="firstName" defaultValue={value("firstName")} required maxLength={80} />
          </Field>
          <Field label="Last name" htmlFor="lastName" hint="Leave blank if the roster has none.">
            <Input id="lastName" name="lastName" defaultValue={value("lastName")} maxLength={80} />
          </Field>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Batch year" htmlFor="batchYear">
            <Input
              id="batchYear"
              name="batchYear"
              type="number"
              inputMode="numeric"
              min={2000}
              max={2100}
              required
              defaultValue={value("batchYear", String(batchYear))}
            />
          </Field>
          <Field label="Department" htmlFor="departmentCode" hint="2–10 letters, e.g. CSE.">
            <Input
              id="departmentCode"
              name="departmentCode"
              required
              maxLength={10}
              autoCapitalize="characters"
              spellCheck={false}
              defaultValue={value("departmentCode", departmentCode ?? "")}
            />
          </Field>
          <Field label="Section" htmlFor="section" hint="Optional.">
            <Input id="section" name="section" defaultValue={value("section")} maxLength={4} autoCapitalize="characters" spellCheck={false} />
          </Field>
        </div>

        <div className="rounded-xl border border-border bg-elevated p-4">
          <Field
            label="Initial password (optional)"
            htmlFor="initialPassword"
            hint={`At least ${minLength} characters, with a letter and a number. The student must change it at first sign-in. Leave blank to use REC Learning sign-in.`}
          >
            <Input
              id="initialPassword"
              name="initialPassword"
              type="text"
              autoComplete="off"
              spellCheck={false}
              maxLength={1024}
              placeholder="Leave blank to send them a link instead"
            />
          </Field>
          <p className="mt-2 text-xs text-text-secondary">
            Tell the student this password yourself. It is stored only as a hash, so it cannot be read back from here.
          </p>
        </div>

        <Button type="submit" loading={pending}>
          {!pending && <UserPlus className="h-4 w-4" aria-hidden />}
          Add the student
        </Button>
      </form>
    </div>
  );
}

/** The roll number is already here: what would change, and the button that changes it. */
function ConfirmUpdate({
  preview,
  action,
  pending,
}: {
  preview: StudentUpdatePreview;
  action: (formData: FormData) => void;
  pending: boolean;
}) {
  return (
    <form action={action} aria-label="Update this student" className="space-y-3 rounded-xl border border-warning/40 bg-warning-subtle p-4">
      <div role="alert" className="space-y-1 text-sm">
        <p className="font-semibold">
          {preview.collegeId} is already in REC Code{preview.name ? ` as ${preview.name}` : ""}.
        </p>
        <p>Update them to these details? Their password, submissions and marks stay as they are.</p>
      </div>
      {preview.changes.length > 0 ? (
        <table className="w-full text-sm">
          <caption className="sr-only">What would change</caption>
          <thead>
            <tr className="text-left text-xs text-text-secondary">
              <th scope="col" className="py-1 pr-3 font-medium">Detail</th>
              <th scope="col" className="py-1 pr-3 font-medium">Now</th>
              <th scope="col" className="py-1 font-medium">New</th>
            </tr>
          </thead>
          <tbody>
            {preview.changes.map((c) => (
              <tr key={c.field} className="align-top">
                <th scope="row" className="py-1 pr-3 text-left font-normal">{FIELD_LABEL[c.field]}</th>
                <td className="break-words py-1 pr-3">{show(c.from)}</td>
                <td className="break-words py-1 font-medium">{show(c.to)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="text-sm">Only their LMS user id would be added.</p>
      )}
      {preview.passwordIgnored && (
        <p className="text-sm">The initial password you typed is not used. To give them a new one, open their page.</p>
      )}
      {Object.entries(preview.fields).map(([name, v]) => (
        <input key={name} type="hidden" name={name} value={v} />
      ))}
      <input type="hidden" name="confirmPlan" value={preview.planSha256} />
      <Button type="submit" loading={pending}>
        {!pending && <PencilLine className="h-4 w-4" aria-hidden />}
        Update this student
      </Button>
    </form>
  );
}

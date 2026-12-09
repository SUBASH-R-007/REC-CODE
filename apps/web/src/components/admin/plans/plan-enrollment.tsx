"use client";

import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Save, UserMinus, UserPlus, Users } from "lucide-react";
import { Button, Field, Input, Textarea, useToast } from "@recx/design";
import { enrollStudentsInPlan, setStudyPlanEnrollmentMode, unenrollStudentFromPlan } from "@/server/actions/admin-plans";
import { ENROLLMENT_MODE_LABELS, type EnrollmentMode } from "@/lib/plans/enrollment-mode";

/**
 * Who enrols students on a sheet, and staff enrolling them (December 2026).
 * Every control calls a server action that re-checks the actor's scope, the
 * sheet's mode and whether it is seed-managed; what this file hides or
 * disables is a courtesy, never the rule.
 */

const SELECT =
  "w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

function Problem({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
      {error}
    </p>
  );
}

/** The two choices as radios; used by the create form and the sheet's own page. */
export function EnrollmentModeChoices({
  name,
  value,
  onChange,
}: {
  name: string;
  value: EnrollmentMode;
  onChange: (mode: EnrollmentMode) => void;
}) {
  return (
    <div className="space-y-2">
      {(Object.keys(ENROLLMENT_MODE_LABELS) as EnrollmentMode[]).map((mode) => (
        <label
          key={mode}
          className="flex cursor-pointer items-start gap-3 rounded-xl border border-border px-3.5 py-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-subtle"
        >
          <input
            type="radio"
            name={name}
            value={mode}
            checked={value === mode}
            onChange={() => onChange(mode)}
            className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
          />
          <span>
            <span className="block font-medium text-text">{ENROLLMENT_MODE_LABELS[mode].label}</span>
            <span className="mt-0.5 block text-text-secondary">{ENROLLMENT_MODE_LABELS[mode].hint}</span>
          </span>
        </label>
      ))}
    </div>
  );
}

export function EnrollmentModeForm({ planId, mode, disabled }: { planId: string; mode: EnrollmentMode; disabled?: boolean }) {
  const id = useId();
  const router = useRouter();
  const { toast } = useToast();
  const [value, setValue] = useState<EnrollmentMode>(mode);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Who enrolls students"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const result = await setStudyPlanEnrollmentMode({ planId, enrollmentMode: value });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(`Saved: ${ENROLLMENT_MODE_LABELS[result.data.enrollmentMode].label.toLowerCase()}.`, "success");
          router.refresh();
        });
      }}
    >
      <fieldset disabled={disabled} className="space-y-3">
        <legend className="sr-only">Who enrolls students</legend>
        <Problem error={error} />
        <EnrollmentModeChoices name={`${id}-mode`} value={value} onChange={setValue} />
        <p className="text-xs text-text-secondary">
          Changing this keeps everyone who is already enrolled.
        </p>
        <Button type="submit" disabled={pending || value === mode}>
          <Save className="h-4 w-4" aria-hidden /> {pending ? "Saving…" : "Save"}
        </Button>
      </fieldset>
    </form>
  );
}

function enrolledToast(enrolled: number, already: number, notFound: number): string {
  return `Enrolled ${enrolled}${already > 0 ? `; ${already} already on it` : ""}${notFound > 0 ? `; ${notFound} not found` : ""}.`;
}

export function EnrollByListForm({ planId }: { planId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<readonly string[]>([]);
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Enroll students by roll number or email"
      className="space-y-3"
      onSubmit={(e) => {
        // onSubmit, not a form action: React resets a form after its action,
        // which would blank the box we refill with the roll numbers not found.
        e.preventDefault();
        start(async () => {
          setError(null);
          setNotFound([]);
          const result = await enrollStudentsInPlan({ planId, by: { kind: "list", identifiers: text } });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          const { enrolled, already, notFound: missing } = result.data;
          toast(enrolledToast(enrolled, already, missing.length), missing.length > 0 ? "warning" : "success");
          setNotFound(missing);
          setText(missing.join("\n"));
          router.refresh();
        });
      }}
    >
      <Problem error={error} />
      <Field
        label="Roll numbers or emails"
        htmlFor="planEnrollIdentifiers"
        hint="One per line, or separated by commas or spaces. Students outside your scope are reported as not found."
      >
        <Textarea
          id="planEnrollIdentifiers"
          rows={4}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={"2116231001002\n2116231001003"}
        />
      </Field>
      {notFound.length > 0 ? (
        <p role="status" className="text-sm text-warning">
          Not found in your scope ({notFound.length}), left in the box above: {notFound.slice(0, 20).join(", ")}
          {notFound.length > 20 ? "…" : ""}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || text.trim() === ""}>
        <UserPlus className="h-4 w-4" aria-hidden /> {pending ? "Enrolling…" : "Enroll these students"}
      </Button>
    </form>
  );
}

export function EnrollClassForm({ planId }: { planId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Enroll a whole class"
      className="space-y-3"
      onSubmit={(e) => {
        // Kept filled in after a refusal, so the admin can correct it.
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        start(async () => {
          setError(null);
          const result = await enrollStudentsInPlan({
            planId,
            by: {
              kind: "class",
              batchYear: String(data.get("planClassBatch") ?? ""),
              departmentCode: String(data.get("planClassDept") ?? ""),
              section: String(data.get("planClassSection") ?? ""),
            },
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(enrolledToast(result.data.enrolled, result.data.already, 0), "success");
          router.refresh();
        });
      }}
    >
      <Problem error={error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Batch" htmlFor="planClassBatch">
          <Input id="planClassBatch" name="planClassBatch" inputMode="numeric" placeholder="2027" />
        </Field>
        <Field label="Department" htmlFor="planClassDept">
          <Input id="planClassDept" name="planClassDept" maxLength={16} placeholder="CSE" />
        </Field>
        <Field label="Section (optional)" htmlFor="planClassSection">
          <Input id="planClassSection" name="planClassSection" maxLength={4} placeholder="A" />
        </Field>
      </div>
      <Button type="submit" variant="secondary" disabled={pending}>
        <Users className="h-4 w-4" aria-hidden /> {pending ? "Enrolling…" : "Enroll the class"}
      </Button>
      <p className="text-xs text-text-secondary">
        Enrolls the class&apos;s current students in your scope, once. Somebody who joins the class later is not enrolled.
      </p>
    </form>
  );
}

export function EnrollCohortForm({ planId, cohorts }: { planId: string; cohorts: ReadonlyArray<{ id: string; name: string }> }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [cohortId, setCohortId] = useState("");
  const [pending, start] = useTransition();
  if (cohorts.length === 0) {
    return <p className="text-sm text-text-secondary">No named cohorts yet. Make one under Cohorts to enroll it here.</p>;
  }
  return (
    <form
      aria-label="Enroll a named cohort"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const result = await enrollStudentsInPlan({ planId, by: { kind: "cohort", cohortId } });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(enrolledToast(result.data.enrolled, result.data.already, 0), "success");
          router.refresh();
        });
      }}
    >
      <Problem error={error} />
      <Field label="Cohort" htmlFor="planEnrollCohort">
        <select id="planEnrollCohort" className={SELECT} value={cohortId} onChange={(e) => setCohortId(e.target.value)}>
          <option value="">Choose a cohort…</option>
          {cohorts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </Field>
      <Button type="submit" variant="secondary" disabled={pending || cohortId === ""}>
        <Users className="h-4 w-4" aria-hidden /> {pending ? "Enrolling…" : "Enroll the cohort"}
      </Button>
      <p className="text-xs text-text-secondary">
        Enrolls the cohort&apos;s current members in your scope, once. Somebody added to the cohort later is not enrolled.
      </p>
    </form>
  );
}

export function UnenrollStudentButton({ planId, userId, label }: { planId: string; userId: string; label: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, start] = useTransition();
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const result = await unenrollStudentFromPlan({ planId, userId });
          if (!result.ok) {
            toast(result.error, "error");
            return;
          }
          toast(`${label} was taken off this sheet. Their solved problems stay solved.`, "success");
          router.refresh();
        })
      }
    >
      <UserMinus className="h-3.5 w-3.5" aria-hidden /> Remove<span className="sr-only"> {label}</span>
    </Button>
  );
}

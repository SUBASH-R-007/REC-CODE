"use client";

import { useState, useTransition } from "react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { Plus, Save, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { Button, Field, Input, Textarea, useToast } from "@recx/design";
import {
  addClassToCohort,
  addCohortMembers,
  addStudentToCohort,
  createNamedCohort,
  deleteNamedCohort,
  removeCohortMember,
  updateNamedCohort,
} from "@/server/actions/admin-cohorts";

/**
 * Named cohorts (December 2026): the forms. Every one calls a server action
 * that re-checks the actor's scope and the cohort itself; what this file
 * hides or disables is a courtesy, never the rule.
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

export function CreateNamedCohortForm() {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Make a cohort"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await createNamedCohort({
            name: String(data.get("cohortName") ?? ""),
            description: String(data.get("cohortDescription") ?? ""),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("Cohort made. Add its students next.", "success");
          router.push(`/admin/cohorts/${result.data.id}`);
        })
      }
    >
      <Problem error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="cohortName">
          <Input id="cohortName" name="cohortName" required maxLength={80} placeholder="Placement batch 1" />
        </Field>
        <Field label="Description (optional)" htmlFor="cohortDescription">
          <Input id="cohortDescription" name="cohortDescription" maxLength={500} placeholder="Who it is and why" />
        </Field>
      </div>
      <Button type="submit" disabled={pending}>
        <Plus className="h-4 w-4" aria-hidden /> {pending ? "Making…" : "Make the cohort"}
      </Button>
    </form>
  );
}

export function EditNamedCohortForm({
  cohortId,
  name,
  description,
}: {
  cohortId: string;
  name: string;
  description: string | null;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Rename the cohort"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await updateNamedCohort({
            cohortId,
            name: String(data.get("editCohortName") ?? ""),
            description: String(data.get("editCohortDescription") ?? ""),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("Saved.", "success");
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="editCohortName">
          <Input id="editCohortName" name="editCohortName" required maxLength={80} defaultValue={name} />
        </Field>
        <Field label="Description (optional)" htmlFor="editCohortDescription">
          <Input
            id="editCohortDescription"
            name="editCohortDescription"
            maxLength={500}
            defaultValue={description ?? ""}
          />
        </Field>
      </div>
      <Button type="submit" variant="secondary" disabled={pending}>
        <Save className="h-4 w-4" aria-hidden /> {pending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}

export function AddCohortMembersForm({ cohortId }: { cohortId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<readonly string[]>([]);
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Add students by roll number or email"
      className="space-y-3"
      action={() =>
        start(async () => {
          setError(null);
          setNotFound([]);
          const result = await addCohortMembers({ cohortId, identifiers: text });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          const { added, already, notFound: missing } = result.data;
          toast(
            `Added ${added}${already > 0 ? `; ${already} already in it` : ""}${missing.length > 0 ? `; ${missing.length} not found` : ""}.`,
            missing.length > 0 ? "warning" : "success",
          );
          setNotFound(missing);
          setText(missing.join("\n"));
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <Field
        label="Roll numbers or emails"
        htmlFor="cohortIdentifiers"
        hint="One per line, or separated by commas or spaces. Students outside your scope are reported as not found."
      >
        <Textarea
          id="cohortIdentifiers"
          rows={5}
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
        <UserPlus className="h-4 w-4" aria-hidden /> {pending ? "Adding…" : "Add these students"}
      </Button>
    </form>
  );
}

export function AddClassToCohortForm({ cohortId }: { cohortId: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Add a whole class"
      className="space-y-3"
      action={(data) =>
        start(async () => {
          setError(null);
          const result = await addClassToCohort({
            cohortId,
            batchYear: String(data.get("classBatch") ?? ""),
            departmentCode: String(data.get("classDept") ?? ""),
            section: String(data.get("classSection") ?? ""),
          });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast(
            `Added ${result.data.added}${result.data.already > 0 ? `; ${result.data.already} already in it` : ""}.`,
            "success",
          );
          router.refresh();
        })
      }
    >
      <Problem error={error} />
      <div className="grid gap-3 sm:grid-cols-4 sm:items-end">
        <Field label="Batch" htmlFor="classBatch">
          <Input id="classBatch" name="classBatch" inputMode="numeric" placeholder="2027" />
        </Field>
        <Field label="Department" htmlFor="classDept">
          <Input id="classDept" name="classDept" maxLength={16} placeholder="CSE" />
        </Field>
        <Field label="Section (optional)" htmlFor="classSection">
          <Input id="classSection" name="classSection" maxLength={4} placeholder="A" />
        </Field>
        <Button type="submit" variant="secondary" disabled={pending}>
          <Users className="h-4 w-4" aria-hidden /> {pending ? "Adding…" : "Add the class"}
        </Button>
      </div>
      <p className="text-xs text-text-secondary">
        Adds the class&apos;s current students in your scope, once. Somebody who joins the class later is not added.
      </p>
    </form>
  );
}

export function RemoveCohortMemberButton({
  cohortId,
  userId,
  label,
}: {
  cohortId: string;
  userId: string;
  /** Who, for the screen reader and the confirmation. */
  label: string;
}) {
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
          const result = await removeCohortMember({ cohortId, userId });
          if (!result.ok) {
            toast(result.error, "error");
            return;
          }
          toast(`${label} removed.`, "success");
          router.refresh();
        })
      }
    >
      <UserMinus className="h-3.5 w-3.5" aria-hidden /> Remove<span className="sr-only"> {label}</span>
    </Button>
  );
}

export function DeleteNamedCohortForm({ cohortId, name }: { cohortId: string; name: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [pending, start] = useTransition();
  return (
    <form
      aria-label="Delete the cohort"
      className="space-y-3"
      action={() =>
        start(async () => {
          setError(null);
          const result = await deleteNamedCohort({ cohortId, confirmName: typed });
          if (!result.ok) {
            setError(result.error);
            return;
          }
          toast("Cohort deleted.", "success");
          router.push("/admin/cohorts");
        })
      }
    >
      <Problem error={error} />
      <Field label={`Type “${name}” to delete it`} htmlFor="deleteCohortName">
        <Input id="deleteCohortName" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
      </Field>
      <Button type="submit" variant="danger" disabled={pending || typed.trim() === ""}>
        <Trash2 className="h-4 w-4" aria-hidden /> {pending ? "Deleting…" : "Delete the cohort"}
      </Button>
    </form>
  );
}

/** On a student's page: the cohorts they are in, and one to add them to. */
export function StudentCohortsPanel({
  userId,
  studentLabel,
  memberOf,
  options,
}: {
  userId: string;
  studentLabel: string;
  memberOf: ReadonlyArray<{ id: string; name: string }>;
  options: ReadonlyArray<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const inIds = new Set(memberOf.map((c) => c.id));
  const addable = options.filter((c) => !inIds.has(c.id));
  return (
    <div className="space-y-4">
      {memberOf.length === 0 ? (
        <p className="text-sm text-text-secondary">Not in any named cohort.</p>
      ) : (
        <ul className="space-y-1.5">
          {memberOf.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 text-sm text-text">
              <Link href={`/admin/cohorts/${c.id}` as never} className="font-medium text-primary hover:underline">
                {c.name}
              </Link>
              <RemoveCohortMemberButton cohortId={c.id} userId={userId} label={`${studentLabel} from ${c.name}`} />
            </li>
          ))}
        </ul>
      )}
      {addable.length > 0 ? (
        <form
          aria-label="Add to a cohort"
          className="flex flex-wrap items-end gap-3"
          action={(data) =>
            start(async () => {
              setError(null);
              const cohortId = String(data.get("addToCohort") ?? "");
              if (cohortId === "") return;
              const result = await addStudentToCohort({ cohortId, userId });
              if (!result.ok) {
                setError(result.error);
                return;
              }
              toast("Added.", "success");
              router.refresh();
            })
          }
        >
          <div className="min-w-[14rem] flex-1">
            <Field label="Add to a cohort" htmlFor="addToCohort">
              <select id="addToCohort" name="addToCohort" defaultValue="" className={SELECT}>
                <option value="" disabled>
                  Choose a cohort
                </option>
                {addable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Button type="submit" variant="secondary" disabled={pending}>
            <UserPlus className="h-4 w-4" aria-hidden /> {pending ? "Adding…" : "Add"}
          </Button>
        </form>
      ) : null}
      <Problem error={error} />
    </div>
  );
}

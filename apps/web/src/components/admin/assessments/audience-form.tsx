"use client";

import { useState, useTransition } from "react";
import Link from "@/components/link";
import { useRouter } from "next/navigation";
import { Plus, Save, X } from "lucide-react";
import { Button, Field, Input, useToast } from "@recx/design";
import type { ActionResult } from "@/lib/errors";
import { setAssessmentAudience } from "@/server/actions/admin-assessments";
import { describeClass, type ClassTarget } from "@/lib/exam/audience";

/**
 * "Who sits it" (December 2026): everybody, or any mix of named cohorts and
 * classes. A candidate who matches any one of them may sit the paper. The
 * server re-checks everything, including whether the paper may still be
 * changed; what this hides or disables is a courtesy, never the rule.
 */

export interface AudienceFormValue {
  readonly everyone: boolean;
  readonly cohortIds: readonly string[];
  readonly classes: readonly ClassTarget[];
}

const classKey = (c: ClassTarget) => `${c.batchYear ?? ""}|${c.departmentCode ?? ""}|${c.section ?? ""}`;

export function AudienceForm({
  assessmentId,
  status,
  initial,
  cohorts,
}: {
  assessmentId: string;
  status: string;
  initial: AudienceFormValue;
  cohorts: ReadonlyArray<{ id: string; name: string }>;
}) {
  return (
    <AudienceEditor
      initial={initial}
      cohorts={cohorts}
      legend="Who may sit it"
      saveLabel="Save who sits it"
      note={
        status === "OPEN"
          ? "This paper is open: a change reaches candidates who start from now on. Somebody taken out of the audience cannot start or resume a sitting."
          : null
      }
      onSave={(value) => setAssessmentAudience({ assessmentId, ...value })}
    />
  );
}

/** The same choice for anything set for an audience: a paper, or an aptitude quiz. */
export function AudienceEditor({
  initial,
  cohorts,
  legend,
  saveLabel,
  note,
  onSave,
}: {
  initial: AudienceFormValue;
  cohorts: ReadonlyArray<{ id: string; name: string }>;
  legend: string;
  saveLabel: string;
  note: string | null;
  onSave: (value: { everyone: boolean; cohortIds: string[]; classes: ClassTarget[] }) => Promise<ActionResult<{ targets: number }>>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [everyone, setEveryone] = useState(initial.everyone);
  const [cohortIds, setCohortIds] = useState<string[]>([...initial.cohortIds]);
  const [classes, setClasses] = useState<ClassTarget[]>([...initial.classes]);
  const [draft, setDraft] = useState({ batchYear: "", departmentCode: "", section: "" });
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  // A cohort the paper is set for that has since been renamed is listed by
  // its current name; one no longer in the options (it cannot have been
  // deleted while set, but a list is capped) is kept so a save cannot drop it.
  const known = new Set(cohorts.map((c) => c.id));
  const orphanIds = cohortIds.filter((id) => !known.has(id));

  const toggleCohort = (id: string, on: boolean) =>
    setCohortIds((ids) => (on ? [...new Set([...ids, id])] : ids.filter((x) => x !== id)));

  const addClass = () => {
    setError(null);
    const batch = draft.batchYear.trim();
    const dept = draft.departmentCode.trim();
    const section = draft.section.trim();
    if (batch === "" && dept === "") {
      setError("A class needs a batch, a department, or both.");
      return;
    }
    if (batch !== "" && !/^\d{4}$/.test(batch)) {
      setError("A batch is a year, such as 2027.");
      return;
    }
    if (section !== "" && (batch === "" || dept === "")) {
      setError("A section needs a batch and a department too.");
      return;
    }
    const next: ClassTarget = {
      batchYear: batch === "" ? null : Number(batch),
      departmentCode: dept === "" ? null : dept,
      section: section === "" ? null : section,
    };
    setClasses((list) => (list.some((c) => classKey(c) === classKey(next)) ? list : [...list, next]));
    setDraft({ batchYear: "", departmentCode: "", section: "" });
  };

  const save = () =>
    start(async () => {
      setError(null);
      const result = await onSave({ everyone, cohortIds, classes: [...classes] });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast(everyone ? "Set for everyone." : `Set for ${result.data.targets} cohort${result.data.targets === 1 ? "" : "s"} and classes.`);
      router.refresh();
    });

  return (
    <div className="space-y-4">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-text">{legend}</legend>
        <label className="flex items-start gap-2 text-sm text-text">
          <input
            type="radio"
            name="audienceMode"
            checked={everyone}
            onChange={() => setEveryone(true)}
            className="mt-1"
          />
          <span>Everyone</span>
        </label>
        <label className="flex items-start gap-2 text-sm text-text">
          <input
            type="radio"
            name="audienceMode"
            checked={!everyone}
            onChange={() => setEveryone(false)}
            className="mt-1"
          />
          <span>Only the cohorts and classes chosen below</span>
        </label>
      </fieldset>

      {!everyone ? (
        <>
          <fieldset className="space-y-2 rounded-xl border border-border p-4">
            <legend className="px-1 text-sm font-medium text-text">Cohorts</legend>
            {cohorts.length === 0 && orphanIds.length === 0 ? (
              <p className="text-sm text-text-secondary">
                No cohorts yet.{" "}
                <Link href="/admin/cohorts" className="font-medium text-primary hover:underline">
                  Make one on the Cohorts page
                </Link>
                .
              </p>
            ) : (
              <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                {cohorts.map((c) => (
                  <li key={c.id}>
                    <label className="flex items-start gap-2 text-sm text-text">
                      <input
                        type="checkbox"
                        checked={cohortIds.includes(c.id)}
                        onChange={(e) => toggleCohort(c.id, e.target.checked)}
                        className="mt-1"
                      />
                      <span>{c.name}</span>
                    </label>
                  </li>
                ))}
                {orphanIds.map((id) => (
                  <li key={id}>
                    <label className="flex items-start gap-2 text-sm text-text-secondary">
                      <input type="checkbox" checked onChange={() => toggleCohort(id, false)} className="mt-1" />
                      <span>A cohort not in this list (untick to remove it)</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-text-secondary">
              Add or remove students on the{" "}
              <Link href="/admin/cohorts" className="font-medium text-primary hover:underline">
                Cohorts page
              </Link>
              .
            </p>
          </fieldset>

          <fieldset className="space-y-3 rounded-xl border border-border p-4">
            <legend className="px-1 text-sm font-medium text-text">Classes</legend>
            {classes.length === 0 ? (
              <p className="text-sm text-text-secondary">No class chosen.</p>
            ) : (
              <ul className="space-y-1.5">
                {classes.map((c) => (
                  <li key={classKey(c)} className="flex items-center justify-between gap-2 text-sm text-text">
                    <span>{describeClass(c)}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setClasses((list) => list.filter((x) => classKey(x) !== classKey(c)))}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden /> Remove
                      <span className="sr-only"> {describeClass(c)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="grid gap-3 sm:grid-cols-4 sm:items-end">
              <Field label="Batch" htmlFor="audienceAddBatch">
                <Input
                  id="audienceAddBatch"
                  inputMode="numeric"
                  placeholder="2027"
                  value={draft.batchYear}
                  onChange={(e) => setDraft((d) => ({ ...d, batchYear: e.target.value }))}
                />
              </Field>
              <Field label="Department" htmlFor="audienceAddDept">
                <Input
                  id="audienceAddDept"
                  maxLength={16}
                  placeholder="CSE"
                  value={draft.departmentCode}
                  onChange={(e) => setDraft((d) => ({ ...d, departmentCode: e.target.value }))}
                />
              </Field>
              <Field label="Section" htmlFor="audienceAddSection" hint="Needs a batch and a department.">
                <Input
                  id="audienceAddSection"
                  maxLength={4}
                  placeholder="A"
                  value={draft.section}
                  onChange={(e) => setDraft((d) => ({ ...d, section: e.target.value }))}
                />
              </Field>
              <Button type="button" variant="secondary" onClick={addClass}>
                <Plus className="h-4 w-4" aria-hidden /> Add class
              </Button>
            </div>
          </fieldset>
        </>
      ) : null}

      {note ? <p className="text-xs text-text-secondary">{note}</p> : null}

      {error ? (
        <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      ) : null}

      <Button type="button" onClick={save} disabled={pending}>
        <Save className="h-4 w-4" aria-hidden /> {pending ? "Saving…" : saveLabel}
      </Button>
    </div>
  );
}

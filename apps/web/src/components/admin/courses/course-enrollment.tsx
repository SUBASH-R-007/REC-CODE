"use client";

import { useState } from "react";
import { UserMinus, UserPlus, Users } from "lucide-react";
import { Button, Field, Input, Textarea } from "@recx/design";
import { enrollStudentsInCourse, unenrollStudentFromCourse } from "@/server/actions/admin-courses";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { FormProblem } from "@/components/admin/courses/course-forms";

/**
 * Staff enrolling students in a course (December 2026): pasted roll numbers
 * or emails, a whole class, or a named cohort -- each only the students in
 * the actor's scope, and each once (a class or cohort as it is today).
 * Students cannot enrol themselves.
 */

const SELECT =
  "w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-60";

function enrolledMessage(enrolled: number, already: number, notFound: number): string {
  return `Enrolled ${enrolled}${already > 0 ? `; ${already} already in the course` : ""}${notFound > 0 ? `; ${notFound} not found` : ""}.`;
}

export function CourseEnrollByListForm({ courseId }: { courseId: string }) {
  const { run, pending, error } = useActionRunner();
  const [text, setText] = useState("");
  const [notFound, setNotFound] = useState<readonly string[]>([]);
  return (
    <form
      aria-label="Enroll students by roll number or email"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        setNotFound([]);
        run(() => enrollStudentsInCourse({ courseId, by: { kind: "list", identifiers: text } }), {
          success: (d) => enrolledMessage(d.enrolled, d.already, d.notFound.length),
          onSuccess: (d) => {
            setNotFound(d.notFound);
            setText(d.notFound.join("\n"));
          },
        });
      }}
    >
      <FormProblem error={error} />
      <Field
        label="Roll numbers or emails"
        htmlFor="courseEnrollIdentifiers"
        hint="One per line, or separated by commas or spaces. Students outside your scope are reported as not found."
      >
        <Textarea id="courseEnrollIdentifiers" rows={4} value={text} onChange={(e) => setText(e.target.value)} placeholder={"2116231001002\n2116231001003"} />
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

export function CourseEnrollClassForm({ courseId }: { courseId: string }) {
  const { run, pending, error } = useActionRunner();
  const [batchYear, setBatchYear] = useState("");
  const [departmentCode, setDepartmentCode] = useState("");
  const [section, setSection] = useState("");
  return (
    <form
      aria-label="Enroll a whole class"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => enrollStudentsInCourse({ courseId, by: { kind: "class", batchYear, departmentCode, section } }), {
          success: (d) => enrolledMessage(d.enrolled, d.already, 0),
        });
      }}
    >
      <FormProblem error={error} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Batch" htmlFor="courseClassBatch">
          <Input id="courseClassBatch" inputMode="numeric" placeholder="2027" value={batchYear} onChange={(e) => setBatchYear(e.target.value)} />
        </Field>
        <Field label="Department" htmlFor="courseClassDept">
          <Input id="courseClassDept" maxLength={16} placeholder="CSE" value={departmentCode} onChange={(e) => setDepartmentCode(e.target.value)} />
        </Field>
        <Field label="Section (optional)" htmlFor="courseClassSection">
          <Input id="courseClassSection" maxLength={4} placeholder="A" value={section} onChange={(e) => setSection(e.target.value)} />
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

export function CourseEnrollCohortForm({ courseId, cohorts }: { courseId: string; cohorts: ReadonlyArray<{ id: string; name: string }> }) {
  const { run, pending, error } = useActionRunner();
  const [cohortId, setCohortId] = useState("");
  if (cohorts.length === 0) {
    return <p className="text-sm text-text-secondary">No named cohorts yet. Make one under Cohorts to enroll it here.</p>;
  }
  return (
    <form
      aria-label="Enroll a named cohort"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => enrollStudentsInCourse({ courseId, by: { kind: "cohort", cohortId } }), {
          success: (d) => enrolledMessage(d.enrolled, d.already, 0),
        });
      }}
    >
      <FormProblem error={error} />
      <Field label="Cohort" htmlFor="courseEnrollCohort">
        <select id="courseEnrollCohort" className={SELECT} value={cohortId} onChange={(e) => setCohortId(e.target.value)}>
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

export function CourseUnenrollButton({ courseId, userId, label }: { courseId: string; userId: string; label: string }) {
  const { run, pending } = useActionRunner();
  const [confirming, setConfirming] = useState(false);
  if (confirming) {
    return (
      <span className="inline-flex gap-1">
        <Button
          type="button"
          size="sm"
          variant="danger"
          disabled={pending}
          onClick={() =>
            run(() => unenrollStudentFromCourse({ courseId, userId }), {
              success: `${label} was taken out of this course. Their progress is kept if they are enrolled again.`,
            })
          }
        >
          Remove
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </span>
    );
  }
  return (
    <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)}>
      <UserMinus className="h-3.5 w-3.5" aria-hidden /> Remove<span className="sr-only"> {label}</span>
    </Button>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, Eye, Plus, Save, Trash2, Undo2 } from "lucide-react";
import { Button, Field, Input, Textarea } from "@recx/design";
import { COURSE_LIMITS } from "@recx/shared/courses";
import { createCourse, deleteCourse, setCourseStatus, updateCourse } from "@/server/actions/admin-courses";
import { useActionRunner } from "@/components/admin/problems/use-action";

/**
 * The course's own forms (December 2026): create, settings, status and
 * delete. Every one calls a server action that re-checks the role and the
 * rules; what is disabled here is a courtesy.
 */

export function FormProblem({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-3.5 py-2.5 text-sm text-danger">
      {error}
    </p>
  );
}

export function CreateCourseForm() {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  return (
    <form
      aria-label="New course"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => createCourse({ title, description }), {
          success: "Course created as a draft.",
          refresh: false,
          onSuccess: (data) => router.push(`/admin/courses/${data.id}`),
        });
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor="courseTitle">
        <Input id="courseTitle" value={title} maxLength={COURSE_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} required />
      </Field>
      <Field label="Description (optional)" htmlFor="courseDescription" hint="What the course covers; students see it on the course page.">
        <Textarea
          id="courseDescription"
          rows={3}
          value={description}
          maxLength={COURSE_LIMITS.descriptionMax}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Button type="submit" disabled={pending || title.trim().length < 3}>
        <Plus className="h-4 w-4" aria-hidden /> {pending ? "Creating…" : "Create course"}
      </Button>
    </form>
  );
}

export function CourseSettingsForm(props: {
  courseId: string;
  title: string;
  description: string;
  sequential: boolean;
  quizWeight: number;
}) {
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState(props.title);
  const [description, setDescription] = useState(props.description);
  const [sequential, setSequential] = useState(props.sequential);
  const [quizWeight, setQuizWeight] = useState(String(props.quizWeight));
  return (
    <form
      aria-label="Course settings"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateCourse({ courseId: props.courseId, title, description, sequential, quizWeight: Number(quizWeight) }), {
          success: "Saved.",
        });
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor="courseSettingsTitle">
        <Input id="courseSettingsTitle" value={title} maxLength={COURSE_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="Description" htmlFor="courseSettingsDescription">
        <Textarea
          id="courseSettingsDescription"
          rows={4}
          value={description}
          maxLength={COURSE_LIMITS.descriptionMax}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <label className="flex items-start gap-3 rounded-xl border border-border px-3.5 py-3 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary-subtle">
        <input type="checkbox" checked={sequential} onChange={(e) => setSequential(e.target.checked)} className="mt-0.5 h-4 w-4 accent-primary" />
        <span>
          <span className="block font-medium text-text">Open topics in order</span>
          <span className="mt-0.5 block text-text-secondary">
            A student opens a topic only after finishing the required items of every topic before it. A course-only coding problem opens
            with its topic; a public one stays openable from the problem list either way.
          </span>
        </span>
      </label>
      <Field
        label="Quiz weight (%)"
        htmlFor="courseSettingsWeight"
        hint="The share of the score from graded quizzes; coding problems carry the rest. A course with only one of the two uses that one alone."
      >
        <Input
          id="courseSettingsWeight"
          inputMode="numeric"
          className="max-w-[8rem]"
          value={quizWeight}
          onChange={(e) => setQuizWeight(e.target.value.replace(/[^\d]/g, "").slice(0, 3))}
        />
      </Field>
      <Button type="submit" disabled={pending}>
        <Save className="h-4 w-4" aria-hidden /> {pending ? "Saving…" : "Save settings"}
      </Button>
    </form>
  );
}

const STATUS_COPY = {
  DRAFT: "Only staff can see a draft. Enrolled students see the course once it is published.",
  PUBLISHED: "Enrolled students can see the course and every topic that is shown and released.",
  ARCHIVED: "Archived: students no longer see the course. Their progress and grades are kept.",
} as const;

export function CourseStatusPanel({ courseId, status }: { courseId: string; status: "DRAFT" | "PUBLISHED" | "ARCHIVED" }) {
  const { run, pending, error } = useActionRunner();
  const go = (next: "DRAFT" | "PUBLISHED" | "ARCHIVED", message: string) =>
    run(() => setCourseStatus({ courseId, status: next }), { success: message });
  return (
    <div className="space-y-3">
      <FormProblem error={error} />
      <p className="text-sm text-text-secondary">{STATUS_COPY[status]}</p>
      <div className="flex flex-wrap gap-2">
        {status !== "PUBLISHED" ? (
          <Button type="button" disabled={pending} onClick={() => go("PUBLISHED", "Published: enrolled students can see it.")}>
            <Eye className="h-4 w-4" aria-hidden /> Publish
          </Button>
        ) : null}
        {status === "PUBLISHED" ? (
          <Button type="button" variant="outline" disabled={pending} onClick={() => go("DRAFT", "Back to draft: students no longer see it.")}>
            <Undo2 className="h-4 w-4" aria-hidden /> Unpublish
          </Button>
        ) : null}
        {status !== "ARCHIVED" ? (
          <Button type="button" variant="outline" disabled={pending} onClick={() => go("ARCHIVED", "Archived.")}>
            <Archive className="h-4 w-4" aria-hidden /> Archive
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function DeleteCourseForm({ courseId, title, enrolled }: { courseId: string; title: string; enrolled: number }) {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [confirm, setConfirm] = useState("");
  return (
    <form
      aria-label="Delete this course"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => deleteCourse({ courseId, confirm }), {
          success: "Course deleted.",
          refresh: false,
          onSuccess: () => router.push("/admin/courses"),
        });
      }}
    >
      <FormProblem error={error} />
      <p className="text-sm text-text-secondary">
        Only a draft with nobody enrolled can be deleted; its topics, quizzes and uploaded files go with it. Archive a course instead to keep its
        records.
        {enrolled > 0 ? " Unenroll every student first." : null}
      </p>
      <Field label={`Type the title to confirm: ${title}`} htmlFor="courseDeleteConfirm">
        <Input id="courseDeleteConfirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
      </Field>
      <Button type="submit" variant="danger" disabled={pending || confirm.trim() !== title.trim()}>
        <Trash2 className="h-4 w-4" aria-hidden /> {pending ? "Deleting…" : "Delete course"}
      </Button>
    </form>
  );
}

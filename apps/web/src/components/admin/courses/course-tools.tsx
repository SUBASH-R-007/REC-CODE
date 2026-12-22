"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCheck, Copy, RotateCcw, Undo2 } from "lucide-react";
import { Button, Field, Input, Select, useToast } from "@recx/design";
import { COURSE_LIMITS } from "@recx/shared/courses";
import { copyCourseTopic, duplicateCourse, resetCourseQuizAttempts, setCourseItemDone } from "@/server/actions/admin-course-tools";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { FormProblem } from "@/components/admin/courses/course-forms";

/** Copying courses and topics, and changing one student's record (December 2026). */

export function DuplicateCourseForm({ courseId, title }: { courseId: string; title: string }) {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [name, setName] = useState(`Copy of ${title}`.slice(0, COURSE_LIMITS.titleMax));
  return (
    <form
      aria-label="Duplicate this course"
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => duplicateCourse({ courseId, title: name }), {
          success: "Copied to a new draft.",
          refresh: false,
          onSuccess: (data) => router.push(`/admin/courses/${data.id}` as never),
        });
      }}
    >
      <FormProblem error={error} />
      <Field
        label="Title of the copy"
        htmlFor="courseCopyTitle"
        hint="Copies every topic, file, quiz and problem into a new draft with nobody enrolled. Topic release dates are copied too: check them."
      >
        <Input id="courseCopyTitle" value={name} maxLength={COURSE_LIMITS.titleMax} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Button type="submit" variant="outline" loading={pending} disabled={name.trim().length < 3}>
        <Copy className="h-4 w-4" aria-hidden /> Duplicate course
      </Button>
    </form>
  );
}

export function CopyTopicForm({
  topicId,
  title,
  courseId,
  courses,
}: {
  topicId: string;
  title: string;
  courseId: string;
  courses: ReadonlyArray<{ id: string; title: string }>;
}) {
  const { toast } = useToast();
  const { run, pending, error } = useActionRunner();
  const [target, setTarget] = useState(courseId);
  return (
    <form
      aria-label={`Copy topic ${title}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => copyCourseTopic({ topicId, courseId: target }), {
          onSuccess: (data) =>
            toast(
              data.skippedProblems > 0
                ? `Topic copied, hidden. ${data.skippedProblems} ${data.skippedProblems === 1 ? "problem was" : "problems were"} already in that course and left out.`
                : "Topic copied, hidden until you show it.",
              "success",
            ),
        });
      }}
    >
      <FormProblem error={error} />
      <Field
        label="Copy to"
        htmlFor={`copyTopic-${topicId}`}
        hint="The copy goes to the end of the course and starts hidden. A course holds each coding problem once, so ones it already has are left out."
      >
        <Select id={`copyTopic-${topicId}`} value={target} onChange={(e) => setTarget(e.target.value)} className="max-w-md">
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id === courseId ? `${c.title} (this course)` : c.title}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" size="sm" variant="outline" loading={pending}>
        <Copy className="h-3.5 w-3.5" aria-hidden /> Copy topic
      </Button>
    </form>
  );
}

/** Mark an item done for one student, or take a staff mark back. */
export function ItemDoneButton(props: { itemId: string; userId: string; title: string; done: boolean; markedByStaff: boolean }) {
  const { run, pending } = useActionRunner();
  if (props.done && !props.markedByStaff) return null;
  const done = !props.markedByStaff;
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        run(() => setCourseItemDone({ itemId: props.itemId, userId: props.userId, done }), {
          success: done ? "Marked done. It counts toward completion, not the score." : "Mark removed.",
        })
      }
    >
      {done ? <CheckCheck className="h-3.5 w-3.5" aria-hidden /> : <Undo2 className="h-3.5 w-3.5" aria-hidden />}
      {done ? "Mark done" : "Remove mark"}
      <span className="sr-only"> {props.title}</span>
    </Button>
  );
}

/** Delete one student's attempts at a quiz so they can start again. */
export function ResetAttemptsButton(props: { itemId: string; userId: string; title: string; attempts: number }) {
  const { run, pending } = useActionRunner();
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)}>
        <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Reset attempts<span className="sr-only"> at {props.title}</span>
      </Button>
    );
  }
  return (
    <span className="inline-flex flex-wrap gap-1">
      <Button
        type="button"
        size="sm"
        variant="danger"
        disabled={pending}
        onClick={() =>
          run(() => resetCourseQuizAttempts({ itemId: props.itemId, userId: props.userId }), {
            success: "Attempts deleted. The student can take the quiz again.",
            onSuccess: () => setConfirming(false),
          })
        }
      >
        Delete {props.attempts} {props.attempts === 1 ? "attempt and its marks" : "attempts and their marks"}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  );
}

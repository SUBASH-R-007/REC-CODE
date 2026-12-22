"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Eye, EyeOff, FileUp, ListChecks, Plus, RotateCcw, Save, SquareCode, Trash2 } from "lucide-react";
import { Button, Field, Input, Textarea, useToast } from "@recx/design";
import { COURSE_ACCEPT, COURSE_LIMITS, COURSE_UPLOAD_MAX_BYTES, materialTypeOf } from "@recx/shared/courses";
import {
  addCourseQuiz,
  addCourseTopic,
  deleteCourseItem,
  deleteCourseTopic,
  moveCourseItem,
  moveCourseTopic,
  retryCourseMaterial,
  setCourseTopicHidden,
  updateCourseItem,
  updateCourseMaterial,
  updateCourseTopic,
} from "@/server/actions/admin-courses";
import { addCourseProblems, setCourseItemHidden } from "@/server/actions/admin-course-tools";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { FormProblem } from "@/components/admin/courses/course-forms";
import { QuizSettingsFields, emptyQuizSettings, type QuizSettingsValue } from "@/components/admin/courses/quiz-settings";

/**
 * The topic and item controls of the course editor (December 2026). The
 * page lays the course out on the server; these are the buttons and forms
 * inside it.
 */

/** A datetime-local value is campus time; it leaves the browser with an explicit +05:30. */
function campusIso(local: string): string {
  if (local.trim() === "") return "";
  return new Date(`${local.length === 16 ? `${local}:00` : local}+05:30`).toISOString();
}

export function AddTopicForm({ courseId }: { courseId: string }) {
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState("");
  return (
    <form
      aria-label="Add a topic"
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCourseTopic({ courseId, title }), { success: "Topic added.", onSuccess: () => setTitle("") });
      }}
    >
      <div className="min-w-[16rem] flex-1">
        <FormProblem error={error} />
        <Field label="New topic" htmlFor="courseNewTopic">
          <Input id="courseNewTopic" value={title} maxLength={COURSE_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Arrays and strings" />
        </Field>
      </div>
      <Button type="submit" disabled={pending || title.trim() === ""}>
        <Plus className="h-4 w-4" aria-hidden /> Add topic
      </Button>
    </form>
  );
}

export function TopicToolbar(props: { topicId: string; title: string; hidden: boolean; first: boolean; last: boolean; itemCount: number }) {
  const { run, pending } = useActionRunner();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending || props.first}
        onClick={() => run(() => moveCourseTopic({ topicId: props.topicId, direction: "up" }))}
      >
        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">Move {props.title} up</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending || props.last}
        onClick={() => run(() => moveCourseTopic({ topicId: props.topicId, direction: "down" }))}
      >
        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">Move {props.title} down</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() =>
          run(() => setCourseTopicHidden({ topicId: props.topicId, hidden: !props.hidden }), {
            success: props.hidden ? "Shown to enrolled students." : "Hidden from students.",
          })
        }
      >
        {props.hidden ? <Eye className="h-3.5 w-3.5" aria-hidden /> : <EyeOff className="h-3.5 w-3.5" aria-hidden />}
        {props.hidden ? "Show" : "Hide"}
        <span className="sr-only"> {props.title}</span>
      </Button>
      {confirming ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={pending}
            onClick={() => run(() => deleteCourseTopic({ topicId: props.topicId }), { success: "Topic deleted." })}
          >
            Delete{props.itemCount > 0 ? ` it and ${props.itemCount} ${props.itemCount === 1 ? "item" : "items"}` : ""}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">Delete {props.title}</span>
        </Button>
      )}
    </div>
  );
}

export function TopicEditForm(props: { topicId: string; title: string; summary: string; releaseAtLocal: string }) {
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState(props.title);
  const [summary, setSummary] = useState(props.summary);
  const [releaseAt, setReleaseAt] = useState(props.releaseAtLocal);
  const id = props.topicId;
  return (
    <form
      aria-label={`Edit topic ${props.title}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => updateCourseTopic({ topicId: id, title, summary, releaseAt: campusIso(releaseAt) }), { success: "Topic saved." });
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor={`topicTitle-${id}`}>
        <Input id={`topicTitle-${id}`} value={title} maxLength={COURSE_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <Field label="Summary (optional)" htmlFor={`topicSummary-${id}`}>
        <Textarea
          id={`topicSummary-${id}`}
          rows={2}
          value={summary}
          maxLength={COURSE_LIMITS.topicSummaryMax}
          onChange={(e) => setSummary(e.target.value)}
        />
      </Field>
      <Field
        label="Opens on (campus time, optional)"
        htmlFor={`topicRelease-${id}`}
        hint="Until then students see the topic's title and the date, and nothing in it. Leave empty to open it now."
      >
        <div className="flex flex-wrap gap-2">
          <Input
            id={`topicRelease-${id}`}
            type="datetime-local"
            className="max-w-[16rem]"
            value={releaseAt}
            onChange={(e) => setReleaseAt(e.target.value)}
          />
          {releaseAt ? (
            <Button type="button" size="sm" variant="ghost" onClick={() => setReleaseAt("")}>
              Clear date
            </Button>
          ) : null}
        </div>
      </Field>
      <Button type="submit" size="sm" disabled={pending}>
        <Save className="h-3.5 w-3.5" aria-hidden /> Save topic
      </Button>
    </form>
  );
}

export function ItemToolbar(props: { itemId: string; title: string; hidden: boolean; first: boolean; last: boolean }) {
  const { run, pending } = useActionRunner();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending || props.first}
        onClick={() => run(() => moveCourseItem({ itemId: props.itemId, direction: "up" }))}
      >
        <ArrowUp className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">Move {props.title} up</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending || props.last}
        onClick={() => run(() => moveCourseItem({ itemId: props.itemId, direction: "down" }))}
      >
        <ArrowDown className="h-3.5 w-3.5" aria-hidden />
        <span className="sr-only">Move {props.title} down</span>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending}
        onClick={() =>
          run(() => setCourseItemHidden({ itemId: props.itemId, hidden: !props.hidden }), {
            success: props.hidden ? "Shown to enrolled students." : "Hidden from students. Progress on it is kept.",
          })
        }
      >
        {props.hidden ? <Eye className="h-3.5 w-3.5" aria-hidden /> : <EyeOff className="h-3.5 w-3.5" aria-hidden />}
        {props.hidden ? "Show" : "Hide"}
        <span className="sr-only"> {props.title}</span>
      </Button>
      {confirming ? (
        <>
          <Button
            type="button"
            size="sm"
            variant="danger"
            disabled={pending}
            onClick={() => run(() => deleteCourseItem({ itemId: props.itemId }), { success: "Item removed." })}
          >
            Remove, with its progress
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setConfirming(true)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only">Remove {props.title}</span>
        </Button>
      )}
    </div>
  );
}

export function ItemEditForm(props: { itemId: string; title: string; required: boolean; minSeconds: number | null }) {
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState(props.title);
  const [required, setRequired] = useState(props.required);
  const [minutes, setMinutes] = useState(props.minSeconds === null ? "" : String(Math.round((props.minSeconds / 60) * 10) / 10));
  const id = props.itemId;
  return (
    <form
      aria-label={`Edit ${props.title}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          async () => {
            const saved = await updateCourseItem({ itemId: id, title, required });
            if (!saved.ok || props.minSeconds === null) return saved;
            return updateCourseMaterial({ itemId: id, minSeconds: Math.round(Number(minutes || "0") * 60) });
          },
          { success: "Saved." },
        );
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor={`itemTitle-${id}`}>
        <Input id={`itemTitle-${id}`} value={title} maxLength={COURSE_LIMITS.itemTitleMax} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} className="h-4 w-4 accent-primary" />
        Required for completing the course (and for opening the next topic in an ordered course)
      </label>
      {props.minSeconds !== null ? (
        <Field
          label="Minimum time in the viewer (minutes)"
          htmlFor={`itemMinutes-${id}`}
          hint="Counted only while the viewer is in front and focused. 0 means scrolling through every page is enough."
        >
          <Input
            id={`itemMinutes-${id}`}
            inputMode="decimal"
            className="max-w-[8rem]"
            value={minutes}
            onChange={(e) => setMinutes(e.target.value.replace(/[^\d.]/g, "").slice(0, 5))}
          />
        </Field>
      ) : null}
      <Button type="submit" size="sm" disabled={pending}>
        <Save className="h-3.5 w-3.5" aria-hidden /> Save
      </Button>
    </form>
  );
}

export function RetryMaterialButton({ itemId }: { itemId: string }) {
  const { run, pending } = useActionRunner();
  return (
    <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => run(() => retryCourseMaterial({ itemId }), { success: "Queued again." })}>
      <RotateCcw className="h-3.5 w-3.5" aria-hidden /> Try again
    </Button>
  );
}

type AddKind = "file" | "problem" | "quiz";

/** Add to a topic: upload a file, add a coding problem, or a quiz. */
export function AddItemPanel({ topicId }: { topicId: string }) {
  const [kind, setKind] = useState<AddKind | null>(null);
  const tab = (k: AddKind, label: string, Icon: typeof FileUp) => (
    <Button type="button" size="sm" variant={kind === k ? "secondary" : "ghost"} aria-pressed={kind === k} onClick={() => setKind(kind === k ? null : k)}>
      <Icon className="h-3.5 w-3.5" aria-hidden /> {label}
    </Button>
  );
  return (
    <div className="rounded-xl border border-dashed border-border p-3">
      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-xs font-medium uppercase tracking-wide text-muted">Add</span>
        {tab("file", "Document or video", FileUp)}
        {tab("problem", "Coding problems", SquareCode)}
        {tab("quiz", "Quiz", ListChecks)}
      </div>
      {kind === "file" ? <UploadMaterialForm topicId={topicId} onDone={() => setKind(null)} /> : null}
      {kind === "problem" ? <AddProblemForm topicId={topicId} onDone={() => setKind(null)} /> : null}
      {kind === "quiz" ? <AddQuizForm topicId={topicId} onDone={() => setKind(null)} /> : null}
    </div>
  );
}

/** A video's length, read by this browser before the upload. */
function videoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.onloadedmetadata = () => done(Number.isFinite(video.duration) && video.duration > 0 ? video.duration : null);
    video.onerror = () => done(null);
    video.src = url;
  });
}

function UploadMaterialForm({ topicId, onDone }: { topicId: string; onDone: () => void }) {
  const router = useRouter();
  const { toast } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const type = file ? materialTypeOf(file.name) : null;
  const limit = type ? COURSE_UPLOAD_MAX_BYTES[type.kind] : null;

  const upload = async () => {
    if (!file || !type || limit === null) return;
    if (file.size > limit) {
      setError(`The file is larger than ${Math.round(limit / 1024 / 1024)} MB.`);
      return;
    }
    setError(null);
    let duration: number | null = null;
    if (type.kind === "VIDEO") {
      duration = await videoDuration(file);
      if (duration === null) {
        setError("This browser could not read the video's length. Check that the file plays, or try another browser.");
        return;
      }
    }
    setProgress(0);
    const params = new URLSearchParams({ topicId, title: title.trim() });
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/admin/courses/materials?${params.toString()}`);
    xhr.setRequestHeader("content-type", "application/octet-stream");
    xhr.setRequestHeader("x-recx-file-name", encodeURIComponent(file.name));
    if (duration !== null) xhr.setRequestHeader("x-recx-duration", String(Math.round(duration)));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      setProgress(null);
      let body: { error?: string; state?: string } = {};
      try {
        body = JSON.parse(xhr.responseText) as typeof body;
      } catch {
        // A proxy's error page.
      }
      if (xhr.status === 201) {
        toast(body.state === "PENDING" ? "Uploaded. The pages are being prepared." : "Uploaded.", "success");
        setFile(null);
        setTitle("");
        if (input.current) input.current.value = "";
        onDone();
        router.refresh();
      } else {
        setError(body.error ?? (xhr.status === 413 ? "The file is too large." : `The upload failed (${xhr.status}).`));
      }
    };
    xhr.onerror = () => {
      setProgress(null);
      setError("The upload was interrupted. Check the connection and try again.");
    };
    xhr.send(file);
  };

  return (
    <form
      aria-label="Upload a document or video"
      className="mt-3 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        void upload();
      }}
    >
      <FormProblem error={error} />
      <Field
        label="File"
        htmlFor={`upload-${topicId}`}
        hint="PDF, Word, PowerPoint, Excel, OpenDocument, RTF or text (up to 50 MB), turned into pages students read in the browser; or an MP4 or WebM video (up to 300 MB). Students never get the file itself."
      >
        <input
          ref={input}
          id={`upload-${topicId}`}
          type="file"
          accept={COURSE_ACCEPT}
          className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-primary-subtle file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-primary"
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            setFile(f);
            setError(f && !materialTypeOf(f.name) ? "That kind of file is not supported." : null);
          }}
        />
      </Field>
      <Field label="Title (optional)" htmlFor={`uploadTitle-${topicId}`} hint="Defaults to the file's name.">
        <Input id={`uploadTitle-${topicId}`} value={title} maxLength={COURSE_LIMITS.itemTitleMax} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      {progress !== null ? (
        <p role="status" className="text-sm tabular-nums text-text-secondary">
          Uploading… {progress}%
        </p>
      ) : null}
      <Button type="submit" size="sm" disabled={!file || !type || progress !== null}>
        <FileUp className="h-3.5 w-3.5" aria-hidden /> Upload
      </Button>
    </form>
  );
}

function AddProblemForm({ topicId, onDone }: { topicId: string; onDone: () => void }) {
  const { toast } = useToast();
  const { run, pending, error } = useActionRunner();
  const [code, setCode] = useState("");
  const [required, setRequired] = useState(true);
  const [failed, setFailed] = useState<ReadonlyArray<{ code: string; message: string }>>([]);
  return (
    <form
      aria-label="Add coding problems"
      className="mt-3 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCourseProblems({ topicId, codes: code, required }), {
          onSuccess: (data) => {
            if (data.added > 0) toast(`${data.added} ${data.added === 1 ? "problem" : "problems"} added.`, "success");
            setFailed(data.failed);
            // What was not added stays in the box, to correct and try again.
            setCode(data.failed.map((f) => f.code).join("\n"));
            if (data.failed.length === 0) onDone();
          },
        });
      }}
    >
      <FormProblem error={error} />
      {failed.length > 0 ? (
        <div role="alert" className="text-sm text-danger">
          <p className="font-medium">Not added:</p>
          <ul className="list-disc space-y-0.5 pl-5">
            {failed.map((f) => (
              <li key={f.code}>
                {f.message.includes(f.code) ? f.message : `${f.code}: ${f.message}`}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <Field
        label="Problem codes"
        htmlFor={`problemCode-${topicId}`}
        hint="Published problems from Problems, e.g. REC-0001: one or many (up to 50), separated by spaces, commas or new lines. For one only this course's students may open, set its Visibility to “Course only” on the problem's page."
      >
        <Textarea id={`problemCode-${topicId}`} rows={3} value={code} maxLength={4000} onChange={(e) => setCode(e.target.value)} className="max-w-[24rem] font-mono" />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} className="h-4 w-4 accent-primary" />
        Required
      </label>
      <Button type="submit" size="sm" disabled={pending || code.trim() === ""}>
        <Plus className="h-3.5 w-3.5" aria-hidden /> Add
      </Button>
    </form>
  );
}

function AddQuizForm({ topicId, onDone }: { topicId: string; onDone: () => void }) {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [title, setTitle] = useState("");
  const [required, setRequired] = useState(true);
  const [settings, setSettings] = useState<QuizSettingsValue>(emptyQuizSettings);
  return (
    <form
      aria-label="Add a quiz"
      className="mt-3 space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCourseQuiz({ topicId, title, required, ...settings }), {
          success: "Quiz added. Now add its questions.",
          refresh: false,
          onSuccess: () => {
            onDone();
            router.refresh();
          },
        });
      }}
    >
      <FormProblem error={error} />
      <Field label="Title" htmlFor={`quizTitle-${topicId}`}>
        <Input id={`quizTitle-${topicId}`} value={title} maxLength={COURSE_LIMITS.itemTitleMax} onChange={(e) => setTitle(e.target.value)} />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} className="h-4 w-4 accent-primary" />
        Required
      </label>
      <QuizSettingsFields idPrefix={`newQuiz-${topicId}`} value={settings} onChange={setSettings} />
      <Button type="submit" size="sm" disabled={pending || title.trim() === ""}>
        <Plus className="h-3.5 w-3.5" aria-hidden /> Add quiz
      </Button>
    </form>
  );
}

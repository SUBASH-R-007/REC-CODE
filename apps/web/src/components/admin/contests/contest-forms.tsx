"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, Textarea, useToast } from "@recx/design";
import { istLocalInput } from "@/components/admin/admin-ui";
import {
  addContestProblem,
  closeContest,
  createContest,
  deleteDraftContest,
  duplicateContest,
  publishContest,
  removeContestProblem,
  setContestArchived,
  updateContest,
} from "@/server/actions/admin-contests";

/**
 * Contest authoring forms. Leaf client components: every rule they appear to
 * apply is actually applied by the server action (and by the database), so a
 * form that is bypassed changes nothing.
 */

const KINDS = [
  ["ICPC", "ICPC — one point per problem, 20-minute penalties"],
  ["SUBTASK", "Subtask — partial credit, no penalty"],
] as const;

/**
 * A `datetime-local` value is timezone-naive, and the author means CAMPUS
 * time. Sending the bare string would let the server parse it in the
 * server's own zone — on a UTC host, "10:00" would become 15:30 IST, which
 * for a contest window is not a cosmetic bug.
 *
 * So the same convention as the announcement form: the field shows IST
 * (istLocalInput) and this turns it back into an absolute instant with an
 * explicit +05:30 before it leaves the browser.
 */
function istInputToIso(local: string): string {
  return new Date(`${local}:00+05:30`).toISOString();
}

/** A draft being edited: what the form starts from. Times are absolute; the form shows them as IST. */
export interface ContestFormValues {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly rules: string;
  readonly kind: "ICPC" | "SUBTASK";
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly freezeMinutes: number;
  readonly isRated: boolean;
  readonly visibility: "PUBLIC" | "COHORT";
  readonly audienceBatchYear: number | null;
  readonly audienceDepartmentCode: string | null;
}

/** Create a contest, or edit the draft passed as `contest`. */
export function ContestForm({ canGoCollegeWide, contest }: { canGoCollegeWide: boolean; contest?: ContestFormValues }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [visibility, setVisibility] = useState<"PUBLIC" | "COHORT">(contest?.visibility ?? (canGoCollegeWide ? "PUBLIC" : "COHORT"));
  const { toast } = useToast();
  const router = useRouter();

  const startsAt = contest?.startsAt ?? new Date(Date.now() + 2 * 60 * 60 * 1000);
  const endsAt = contest?.endsAt ?? new Date(startsAt.getTime() + 2 * 60 * 60 * 1000);

  return (
    <form
      className="mt-6 grid max-w-2xl gap-4"
      action={(formData) =>
        start(async () => {
          setError(null);
          const values = {
            slug: String(formData.get("slug") ?? ""),
            title: String(formData.get("title") ?? ""),
            rules: String(formData.get("rules") ?? ""),
            kind: String(formData.get("kind") ?? "ICPC") as "ICPC" | "SUBTASK",
            startsAt: istInputToIso(String(formData.get("startsAt") ?? "")),
            endsAt: istInputToIso(String(formData.get("endsAt") ?? "")),
            freezeMinutes: String(formData.get("freezeMinutes") ?? "0"),
            isRated: formData.get("isRated") === "on",
            visibility,
            audienceBatchYear: formData.get("audienceBatchYear")
              ? String(formData.get("audienceBatchYear"))
              : null,
            audienceDepartmentCode: formData.get("audienceDepartmentCode")
              ? String(formData.get("audienceDepartmentCode"))
              : null,
          };
          const result = contest ? await updateContest({ contestId: contest.id, contest: values }) : await createContest(values);
          if (!result.ok) {
            setError(result.error);
          } else if (contest) {
            toast("Contest saved.", "success");
            router.refresh();
          } else {
            toast("Contest created as a draft. Add its problems next.", "success");
            router.push(`/admin/contests/${result.data.id}`);
          }
        })
      }
    >
      <Field label="Title" htmlFor="title">
        <Input id="title" name="title" defaultValue={contest?.title} required maxLength={120} autoComplete="off" />
      </Field>
      <Field label="Address" htmlFor="slug" hint="Lower-case words joined by hyphens, e.g. div2-round-7.">
        <Input id="slug" name="slug" defaultValue={contest?.slug} required maxLength={80} autoComplete="off" />
      </Field>
      <Field label="Scoring" htmlFor="kind">
        <Select id="kind" name="kind" defaultValue={contest?.kind ?? "ICPC"}>
          {KINDS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Starts" htmlFor="startsAt" hint="Campus time (IST).">
          <Input id="startsAt" name="startsAt" type="datetime-local" required defaultValue={istLocalInput(startsAt)} />
        </Field>
        <Field label="Ends" htmlFor="endsAt">
          <Input id="endsAt" name="endsAt" type="datetime-local" required defaultValue={istLocalInput(endsAt)} />
        </Field>
      </div>
      <Field
        label="Standings freeze (minutes)"
        htmlFor="freezeMinutes"
        hint="0 for no freeze. A freeze needs a contest of at least 90 minutes."
      >
        <Input id="freezeMinutes" name="freezeMinutes" inputMode="numeric" defaultValue={contest?.freezeMinutes ?? 30} />
      </Field>
      <Field label="Audience" htmlFor="visibility">
        <Select
          id="visibility"
          name="visibility"
          value={visibility}
          onChange={(e) => setVisibility(e.target.value as "PUBLIC" | "COHORT")}
        >
          {canGoCollegeWide || contest?.visibility === "PUBLIC" ? <option value="PUBLIC">The whole college</option> : null}
          <option value="COHORT">One cohort</option>
        </Select>
      </Field>
      {visibility === "COHORT" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Batch" htmlFor="audienceBatchYear" hint="Leave blank for every batch.">
            <Input id="audienceBatchYear" name="audienceBatchYear" defaultValue={contest?.audienceBatchYear ?? ""} inputMode="numeric" autoComplete="off" />
          </Field>
          <Field label="Department" htmlFor="audienceDepartmentCode" hint="Leave blank for every department.">
            <Input id="audienceDepartmentCode" name="audienceDepartmentCode" defaultValue={contest?.audienceDepartmentCode ?? ""} autoComplete="off" />
          </Field>
        </div>
      ) : null}
      <label className="flex items-center gap-2 text-sm text-text">
        <input type="checkbox" name="isRated" defaultChecked={contest?.isRated ?? true} />
        Rated — but only if at least 30 students take part
      </label>
      <Field label="Rules" htmlFor="rules" hint="Markdown. Students read this before they start.">
        <Textarea id="rules" name="rules" defaultValue={contest?.rules} required rows={8} maxLength={20_000} />
      </Field>

      {error ? (
        <p role="alert" className="rounded-xl border border-danger/40 bg-danger-subtle px-3 py-2 text-sm text-text">
          {error}
        </p>
      ) : null}
      <div>
        <Button type="submit" loading={pending}>
          {contest ? "Save changes" : "Create draft"}
        </Button>
      </div>
    </form>
  );
}

export function AddProblemForm({ contestId, kind }: { contestId: string; kind: "ICPC" | "SUBTASK" }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const { toast } = useToast();
  const router = useRouter();

  return (
    <form
      className="mt-4 flex flex-wrap items-end gap-3"
      action={(formData) =>
        start(async () => {
          setError(null);
          const result = await addContestProblem({
            contestId,
            problemSlug: String(formData.get("problemSlug") ?? ""),
            index: String(formData.get("index") ?? "").toUpperCase(),
            points: String(formData.get("points") ?? "1"),
          });
          if (result.ok) {
            toast(`Added ${result.data.index} at revision ${result.data.revision}.`, "success");
            router.refresh();
          } else {
            setError(result.error);
          }
        })
      }
    >
      <Field label="Letter" htmlFor="index" className="w-24">
        <Input id="index" name="index" required maxLength={2} autoComplete="off" />
      </Field>
      <Field label="Problem address" htmlFor="problemSlug" className="w-64">
        <Input id="problemSlug" name="problemSlug" required autoComplete="off" />
      </Field>
      <Field label={kind === "SUBTASK" ? "Points" : "Points (1)"} htmlFor="points" className="w-28">
        <Input id="points" name="points" inputMode="numeric" defaultValue={kind === "SUBTASK" ? "100" : "1"} />
      </Field>
      <Button type="submit" loading={pending}>
        Add problem
      </Button>
      {error ? (
        <p role="alert" className="w-full text-sm text-danger">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function RemoveProblemButton({ contestProblemId, index }: { contestProblemId: string; index: string }) {
  const [pending, start] = useTransition();
  const { toast } = useToast();
  const router = useRouter();

  return (
    <Button
      size="sm"
      variant="outline"
      loading={pending}
      aria-label={`Remove problem ${index}`}
      onClick={() =>
        start(async () => {
          const result = await removeContestProblem({ contestProblemId });
          if (result.ok) {
            toast(`Removed ${result.data.index}.`, "success");
            router.refresh();
          } else {
            toast(result.error, "error");
          }
        })
      }
    >
      Remove
    </Button>
  );
}

/** Copy a contest with its problems into a new draft, and open it. */
export function DuplicateContestButton({ contestId }: { contestId: string }) {
  const [pending, start] = useTransition();
  const { toast } = useToast();
  const router = useRouter();
  return (
    <Button
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await duplicateContest({ contestId });
          if (result.ok) {
            toast("Copied to a new draft. Check its window before publishing.", "success");
            router.push(`/admin/contests/${result.data.id}`);
          } else {
            toast(result.error, "error");
          }
        })
      }
    >
      Duplicate
    </Button>
  );
}

export function DeleteDraftContestButton({ contestId }: { contestId: string }) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const { toast } = useToast();
  const router = useRouter();
  if (!confirming) {
    return (
      <Button variant="ghost" onClick={() => setConfirming(true)}>
        Delete draft
      </Button>
    );
  }
  return (
    <span className="inline-flex gap-1">
      <Button
        variant="danger"
        loading={pending}
        onClick={() =>
          start(async () => {
            const result = await deleteDraftContest({ contestId });
            if (result.ok) {
              toast("Draft deleted.", "success");
              router.push("/admin/contests");
            } else {
              toast(result.error, "error");
            }
          })
        }
      >
        Delete for good
      </Button>
      <Button variant="ghost" onClick={() => setConfirming(false)}>
        Cancel
      </Button>
    </span>
  );
}

/** End a running contest now, or call off one that has not started. */
export function CloseContestButton({ contestId, running }: { contestId: string; running: boolean }) {
  const [pending, start] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const { toast } = useToast();
  const router = useRouter();
  if (!confirming) {
    return (
      <Button variant="outline" onClick={() => setConfirming(true)}>
        Close contest
      </Button>
    );
  }
  return (
    <div role="group" aria-label="Close this contest" className="max-w-sm space-y-2 rounded-xl border border-border bg-surface p-3">
      <p className="text-sm text-text-secondary">
        {running
          ? "It ends now for everyone. Answers already sent count, and the standings stand."
          : "It has not started, so it is called off. Students no longer see it."}{" "}
        This cannot be undone.
      </p>
      <div className="flex gap-1">
        <Button
          variant="danger"
          loading={pending}
          onClick={() =>
            start(async () => {
              const result = await closeContest({ contestId });
              if (result.ok) {
                toast(result.data.cancelled ? "Contest called off." : "Contest closed. The results stand.", "success");
                setConfirming(false);
                router.refresh();
              } else {
                toast(result.error, "error");
              }
            })
          }
        >
          Close now
        </Button>
        <Button variant="ghost" onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Undone by the same button, so it asks nothing first. */
export function ArchiveContestButton({ contestId, archived }: { contestId: string; archived: boolean }) {
  const [pending, start] = useTransition();
  const { toast } = useToast();
  const router = useRouter();
  return (
    <Button
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await setContestArchived({ contestId, archived: !archived });
          if (result.ok) {
            toast(archived ? "Back on the contest list." : "Archived. It is off the lists, and its results are kept.", "success");
            router.refresh();
          } else {
            toast(result.error, "error");
          }
        })
      }
    >
      {archived ? "Bring back" : "Archive"}
    </Button>
  );
}

export function PublishContestButton({ contestId }: { contestId: string }) {
  const [pending, start] = useTransition();
  const { toast } = useToast();
  const router = useRouter();

  return (
    <Button
      loading={pending}
      onClick={() =>
        start(async () => {
          const result = await publishContest({ contestId });
          if (result.ok) {
            toast("Published. Students can register now.", "success");
            router.refresh();
          } else {
            toast(result.error, "error");
          }
        })
      }
    >
      Publish
    </Button>
  );
}

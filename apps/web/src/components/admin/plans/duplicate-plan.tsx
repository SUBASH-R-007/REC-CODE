"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Copy } from "lucide-react";
import { Button, Field, Input } from "@recx/design";
import { duplicateStudyPlan } from "@/server/actions/admin-plans";
import { useActionRunner } from "@/components/admin/problems/use-action";

/** Copy a sheet or track into a new unpublished one (December 2026). */
export function DuplicatePlanForm({ planId, title, noun, path }: { planId: string; title: string; noun: string; path: string }) {
  const router = useRouter();
  const { run, pending, error } = useActionRunner();
  const [name, setName] = useState(`Copy of ${title}`.slice(0, 120));
  return (
    <form
      aria-label={`Duplicate this ${noun}`}
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => duplicateStudyPlan({ planId, title: name }), {
          success: `Copied to a new unpublished ${noun}.`,
          refresh: false,
          onSuccess: (data) => router.push(`${path}/${data.id}` as never),
        });
      }}
    >
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
      <Field label="Title of the copy" htmlFor="planCopyTitle" hint="Copies the sections and problems. Nobody is enrolled on the copy.">
        <Input id="planCopyTitle" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Button type="submit" variant="outline" loading={pending} disabled={name.trim().length < 3}>
        <Copy className="h-4 w-4" aria-hidden /> Duplicate {noun}
      </Button>
    </form>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Save } from "lucide-react";
import { Button, useToast } from "@recx/design";
import type { StudentSectionKey } from "@recx/shared";
import { setStudentTabs } from "@/server/actions/super-student-tabs";
import { ReasonDialog } from "@/components/super/reason-dialog";

export interface StudentTabOption {
  key: StudentSectionKey;
  label: string;
  description: string;
  routes: readonly string[];
}

/**
 * One switch per section students can be shown or not, and a Save that asks
 * for a reason. Deliberately not wrapped in a form element: the
 * ReasonDialog holds its own.
 */
export function StudentTabsForm({
  sections,
  hidden: initialHidden,
}: {
  sections: readonly StudentTabOption[];
  hidden: readonly StudentSectionKey[];
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [hidden, setHidden] = useState<ReadonlySet<StudentSectionKey>>(() => new Set(initialHidden));
  const [saving, setSaving] = useState(false);

  const changed =
    hidden.size !== initialHidden.length || initialHidden.some((key) => !hidden.has(key));
  const toggle = (key: StudentSectionKey, visible: boolean) =>
    setHidden((current) => {
      const next = new Set(current);
      if (visible) next.delete(key);
      else next.add(key);
      return next;
    });
  const nextHidden = sections.map((s) => s.key).filter((key) => hidden.has(key));

  return (
    <div className="space-y-5">
      <ul className="divide-y divide-border rounded-xl border border-border">
        {sections.map((section) => {
          const visible = !hidden.has(section.key);
          const id = `student-tab-${section.key}`;
          return (
            <li key={section.key} className="flex items-center justify-between gap-4 px-4 py-3">
              <label htmlFor={id} className="min-w-0 flex-1 cursor-pointer">
                <span className="block text-sm font-medium">{section.label}</span>
                <span className="block text-xs text-text-secondary">
                  {section.description} · <span className="font-mono">{section.routes.join(", ")}</span>
                </span>
              </label>
              <span className="flex shrink-0 items-center gap-2 text-sm">
                <span aria-hidden className={visible ? "text-text" : "text-muted"}>
                  {visible ? "Shown" : "Hidden"}
                </span>
                <input
                  id={id}
                  type="checkbox"
                  role="switch"
                  checked={visible}
                  onChange={(e) => toggle(section.key, e.target.checked)}
                  className="h-5 w-5 cursor-pointer accent-primary"
                />
              </span>
            </li>
          );
        })}
      </ul>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => setSaving(true)} disabled={!changed}>
          <Save className="h-4 w-4" aria-hidden />
          Save
        </Button>
        {changed ? (
          <Button variant="ghost" onClick={() => setHidden(new Set(initialHidden))}>
            Undo changes
          </Button>
        ) : null}
        <p className="text-sm text-text-secondary" aria-live="polite">
          {nextHidden.length === 0
            ? "Every section is shown."
            : `${nextHidden.length} hidden from students.`}
        </p>
      </div>

      {saving && (
        <ReasonDialog
          open
          onClose={() => setSaving(false)}
          title="Change what students see"
          confirmLabel="Save"
          description={
            <p>
              {nextHidden.length === 0
                ? "Every section will be shown to students."
                : `Hidden from students: ${sections
                    .filter((s) => hidden.has(s.key))
                    .map((s) => s.label)
                    .join(", ")}.`}{" "}
              Applies on their next page load.
            </p>
          }
          onConfirm={async (reason) => {
            const result = await setStudentTabs({ hidden: nextHidden, reason });
            if (result.ok) {
              toast("Saved.", "success");
              router.refresh();
            }
            return result;
          }}
        />
      )}
    </div>
  );
}

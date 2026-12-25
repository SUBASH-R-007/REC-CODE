"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@recx/design";
import { useActionRunner } from "@/components/admin/problems/use-action";
import { setMockPatternRestricted, setMockPatternVisibility } from "@/server/actions/admin-aptitude";

/** Restricted mode for one full mock: full screen, with copy, paste and the right-click menu off. */
export function MockRestrictedToggle({ patternId, restricted }: { patternId: string; restricted: boolean }) {
  const { run, pending } = useActionRunner();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending}
      onClick={() =>
        run(() => setMockPatternRestricted({ patternId, restricted: !restricted }), {
          success: restricted ? "Restricted mode is off." : "Restricted mode is on.",
        })
      }
    >
      {restricted ? "Turn off restricted mode" : "Turn on restricted mode"}
    </Button>
  );
}

/** "Show to students" / "Hide from students" for one full mock. */
export function MockVisibilityToggle({
  patternId,
  visible,
  disabled = false,
}: {
  patternId: string;
  visible: boolean;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant={visible ? "secondary" : "primary"}
        loading={pending}
        disabled={disabled}
        onClick={() => {
          setError(null);
          start(async () => {
            const result = await setMockPatternVisibility({ patternId, visible: !visible });
            if (result.ok) router.refresh();
            else setError(result.error ?? "That did not work.");
          });
        }}
      >
        {visible ? "Hide from students" : "Show to students"}
      </Button>
      {error ? (
        <p role="alert" className="max-w-xs text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

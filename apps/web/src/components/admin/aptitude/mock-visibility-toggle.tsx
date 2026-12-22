"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@recx/design";
import { setMockPatternVisibility } from "@/server/actions/admin-aptitude";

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

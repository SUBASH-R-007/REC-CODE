"use client";

import type { AptitudeTopic } from "@recx/shared";
import { setAptitudeTopicRules } from "@/server/actions/admin-aptitude-quizzes";
import { useActionRunner } from "@/components/admin/problems/use-action";

/** One topic's two switches, saved as they are ticked. */
export function TopicRuleSwitches({
  topic,
  label,
  hidden,
  restricted,
}: {
  topic: AptitudeTopic;
  label: string;
  hidden: boolean;
  restricted: boolean;
}) {
  const { run, pending } = useActionRunner();
  const box = "h-4 w-4 accent-primary";
  return (
    <div className="flex flex-wrap gap-x-5 gap-y-1">
      <label className="inline-flex items-center gap-2">
        <input
          type="checkbox"
          className={box}
          checked={!hidden}
          disabled={pending}
          onChange={(e) => run(() => setAptitudeTopicRules({ topics: [topic], hidden: !e.target.checked }), { success: `${label} saved.` })}
        />
        Students can practise it<span className="sr-only">: {label}</span>
      </label>
      <label className="inline-flex items-center gap-2">
        <input
          type="checkbox"
          className={box}
          checked={restricted}
          disabled={pending}
          onChange={(e) => run(() => setAptitudeTopicRules({ topics: [topic], restricted: e.target.checked }), { success: `${label} saved.` })}
        />
        Restricted mode<span className="sr-only">: {label}</span>
      </label>
    </div>
  );
}

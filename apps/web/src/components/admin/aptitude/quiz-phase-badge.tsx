import { Badge } from "@recx/design";
import type { QuizPhase } from "@recx/shared/aptitude-quiz";

const PHASE = {
  draft: { label: "Draft", tone: "info" },
  upcoming: { label: "Published, not open yet", tone: "default" },
  open: { label: "Open", tone: "success" },
  over: { label: "Closed", tone: "default" },
} as const;

export function QuizPhaseBadge({ phase }: { phase: QuizPhase }) {
  return <Badge tone={PHASE[phase].tone}>{PHASE[phase].label}</Badge>;
}

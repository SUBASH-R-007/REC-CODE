import { APTITUDE_TOPICS, APTITUDE_TOPIC_LABEL, type AptitudeArea, type AptitudeTopic } from "@recx/shared";
import { PRACTICE_SETS, type PracticeSet } from "@recx/shared/aptitude-quiz";
import { nextPracticeQuestion } from "@/server/queries/aptitude";
import { PracticeSession } from "@/components/aptitude/practice-session";

const LABELS: Record<string, string> = Object.fromEntries(APTITUDE_TOPICS.map((t) => [t, APTITUDE_TOPIC_LABEL[t]]));

export const practiceSetFrom = (raw: string | string[] | undefined): PracticeSet =>
  PRACTICE_SETS.find((s) => s === (Array.isArray(raw) ? raw[0] : raw)) ?? "all";

/** Practice over one topic, one area or everything, with its first question already on the page. */
export async function PracticeView({
  userId,
  topic,
  area,
  set,
}: {
  userId: string;
  topic?: AptitudeTopic;
  area?: AptitudeArea;
  set: PracticeSet;
}) {
  const question = await nextPracticeQuestion({ userId, set, ...(topic ? { topic } : {}), ...(area ? { area } : {}) });
  return (
    <PracticeSession
      key={`${topic ?? ""}:${area ?? ""}:${set}`}
      topic={topic ?? null}
      area={area ?? null}
      initialSet={set}
      initial={question ? { ...question, topicLabel: APTITUDE_TOPIC_LABEL[question.topic] } : null}
      topicLabels={LABELS}
    />
  );
}

import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { EmptyState, ProgressBar } from "@recx/design";
import { Calculator } from "lucide-react";
import { APTITUDE_AREA_LABEL, APTITUDE_TOPIC_AREA, APTITUDE_TOPIC_LABEL, topicFromSlug } from "@recx/shared";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { topicProgressFor } from "@/server/queries/aptitude";
import { PracticeView, practiceSetFrom } from "@/components/aptitude/practice-view";

export const metadata: Metadata = { title: "Aptitude practice" };

/**
 * `/aptitude/[topic]` — practise one topic (Phase 7e).
 *
 * One question at a time, with the working shown the moment the answer is
 * committed. Fully supported at 375px: reading a question and tapping an
 * option is the one thing a phone is genuinely good at, and the students who
 * most need the aptitude round are the likeliest to be on one. The TIMED
 * multi-section mock is the surface that keeps the 768px floor
 * (`docs/OPEN-QUESTIONS.md`).
 *
 * The topic comes from a kebab-case slug, not the enum spelling:
 * `/aptitude/TIME_SPEED_DISTANCE` in a student's address bar looks like a
 * leaked internal name. A topic staff have hidden from practice is not found.
 */
export default async function AptitudeTopicPage({
  params,
  searchParams,
}: {
  params: Promise<{ topic: string }>;
  searchParams: Promise<{ set?: string | string[] }>;
}) {
  const user = await requireStudentSectionPage("aptitude");
  const [{ topic: slug }, { set }] = await Promise.all([params, searchParams]);
  const topic = topicFromSlug(slug);
  if (!topic) notFound();
  const mine = (await topicProgressFor(user.id)).find((row) => row.topic === topic);
  if (!mine) notFound();

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <Link href="/aptitude" className="text-sm text-text-secondary hover:underline">
          ← Aptitude
        </Link>
        <h1 className="font-display text-2xl font-bold tracking-tight">{APTITUDE_TOPIC_LABEL[topic]}</h1>
        <p className="text-sm text-text-secondary">
          {APTITUDE_AREA_LABEL[APTITUDE_TOPIC_AREA[topic]]} · {mine.done} of {mine.available} question
          {mine.available === 1 ? "" : "s"} tried
          {mine.accuracyPercent !== null ? ` · ${mine.accuracyPercent}% right` : ""}
        </p>
        {mine.available > 0 ? <ProgressBar value={mine.done} max={mine.available} size="sm" className="max-w-md" label="Questions tried" /> : null}
      </header>

      {mine.available === 0 ? (
        <EmptyState
          icon={<Calculator aria-hidden="true" />}
          title="Nothing here yet"
          description="No questions for this topic yet. Try another topic."
        />
      ) : (
        <PracticeView userId={user.id} topic={topic} set={practiceSetFrom(set)} />
      )}
    </div>
  );
}

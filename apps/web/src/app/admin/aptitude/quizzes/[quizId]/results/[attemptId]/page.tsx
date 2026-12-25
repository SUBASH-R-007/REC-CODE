import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { APTITUDE_QUIZ_ENDING_LABEL } from "@recx/shared/aptitude-quiz";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { aptitudeQuizAttemptForStaff } from "@/server/queries/admin-aptitude-quiz-results";
import { AdminPageHeader, formatDateTime } from "@/components/admin/admin-ui";
import { QuizReviewList } from "@/components/aptitude/quiz-review-list";

export const metadata: Metadata = { title: "Quiz attempt" };

/** One student's marked attempt, as they saw it, with the key (December 2026). */
export default async function AptitudeQuizAttemptPage({ params }: { params: Promise<{ quizId: string; attemptId: string }> }) {
  const { scope } = await requireAdminScopePage();
  const { quizId, attemptId } = await params;
  const attempt = await aptitudeQuizAttemptForStaff(scope, quizId, attemptId);
  if (!attempt) notFound();
  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={attempt.student.name}
        back={{ href: `/admin/aptitude/quizzes/${quizId}/results`, label: "Results" }}
        description={`${attempt.student.collegeId} · ${attempt.quizTitle} · attempt ${attempt.number} · ${attempt.percent}% (${attempt.score} of ${attempt.maxScore})`}
      />
      <dl className="flex flex-wrap gap-x-10 gap-y-3 text-sm">
        {(
          [
            ["Started", formatDateTime(attempt.startedAt)],
            ["Ended", formatDateTime(attempt.submittedAt)],
            ["How it ended", APTITUDE_QUIZ_ENDING_LABEL[attempt.ending]],
            ["Left the window", String(attempt.leaves)],
          ] as const
        ).map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-text-secondary">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <QuizReviewList questions={attempt.questions} forStaff />
    </div>
  );
}

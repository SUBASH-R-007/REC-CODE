import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { Badge } from "@recx/design";
import { requireStudentSectionPage } from "@/lib/student-tabs";
import { quizReviewFor } from "@/lib/aptitude/quiz-review";
import { QuizReviewList } from "@/components/aptitude/quiz-review-list";

export const metadata: Metadata = { title: "Quiz answers" };

/** A finished attempt with its worked answers, once the quiz shows them (lib/aptitude/quiz-review.ts decides when). */
export default async function AptitudeQuizReviewPage({ params }: { params: Promise<{ quizId: string; attemptId: string }> }) {
  const user = await requireStudentSectionPage("aptitude");
  const { quizId, attemptId } = await params;
  const review = await quizReviewFor(user.id, attemptId, new Date());
  if (!review || review.quizId !== quizId) notFound();

  return (
    <div className="space-y-6">
      <header className="space-y-1">
        <Link href={`/aptitude/quiz/${quizId}`} className="text-sm text-text-secondary hover:underline">
          ← {review.title}
        </Link>
        <h1 className="font-display text-2xl font-bold tracking-tight">Worked answers</h1>
      </header>
      {review.shown ? (
        <>
          <p className="flex flex-wrap items-center gap-2 text-sm text-text-secondary">
            Attempt {review.number}
            <Badge tone="success">{review.questions.filter((q) => q.state === "CORRECT").length} right</Badge>
            <Badge tone="warning">{review.questions.filter((q) => q.state === "WRONG").length} wrong</Badge>
            <Badge tone="default">{review.questions.filter((q) => q.state === "UNANSWERED").length} blank</Badge>
          </p>
          <QuizReviewList questions={review.questions} />
        </>
      ) : (
        <p className="text-sm text-text-secondary">{review.why}</p>
      )}
    </div>
  );
}

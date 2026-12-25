import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ButtonLink, Card, CardBody, CardHeader } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { getAptitudeQuiz } from "@/server/queries/admin-aptitude-quizzes";
import { listNamedCohortOptions } from "@/server/queries/admin-cohorts";
import { AdminPageHeader, formatDateTime, istLocalInput } from "@/components/admin/admin-ui";
import {
  AddQuestionCodesForm,
  QuizAudienceForm,
  QuizDraws,
  QuizQuestionList,
  QuizSettingsForm,
  QuizStatusActions,
} from "@/components/admin/aptitude/quiz-forms";
import { QuizPhaseBadge } from "@/components/admin/aptitude/quiz-phase-badge";

export const metadata: Metadata = { title: "Aptitude quiz" };

const text = (n: number | null) => (n === null ? "" : String(n));

/** `/admin/aptitude/quizzes/[quizId]` — one quiz: its questions, its rules and who takes it (December 2026). */
export default async function AdminAptitudeQuizPage({ params }: { params: Promise<{ quizId: string }> }) {
  await requireAdminScopePage();
  const { quizId } = await params;
  const [quiz, cohorts] = await Promise.all([getAptitudeQuiz(quizId), listNamedCohortOptions()]);
  if (!quiz) notFound();
  const editable = quiz.attempts === 0;

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={quiz.title}
        back={{ href: "/admin/aptitude/quizzes", label: "Quizzes" }}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <QuizPhaseBadge phase={quiz.phase} />
            {quiz.size} question{quiz.size === 1 ? "" : "s"} for each student · {quiz.audienceLines.join(", ")}
            {quiz.phase === "upcoming" && quiz.opensAt ? ` · opens ${formatDateTime(quiz.opensAt)}` : ""}
            {quiz.phase === "open" && quiz.closesAt ? ` · closes ${formatDateTime(quiz.closesAt)}` : ""}
          </span>
        }
        actions={
          <>
            {quiz.attempts > 0 ? (
              <ButtonLink size="sm" href={`/admin/aptitude/quizzes/${quiz.id}/results`}>
                Results ({quiz.attempts})
              </ButtonLink>
            ) : null}
            <QuizStatusActions quizId={quiz.id} status={quiz.status} attempts={quiz.attempts} ready={quiz.problems.length === 0} running={quiz.phase === "open"} />
          </>
        }
      />

      {quiz.problems.length > 0 ? (
        <div role="status" className="rounded-2xl border border-warning/30 bg-warning-subtle p-4 text-sm">
          <p className="font-medium">{quiz.status === "DRAFT" ? "Before you can publish" : "Needs attention"}</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {quiz.problems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <Card>
        <CardHeader
          title="Questions"
          subtitle={
            editable
              ? "Every student gets the chosen questions. Random draws add different questions for each student."
              : "Students have started, so the questions are fixed. Duplicate the quiz to make a new version."
          }
        />
        <CardBody className="space-y-8">
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Chosen questions ({quiz.questions.length})</h3>
              {editable ? (
                <ButtonLink href="/admin/aptitude?status=PUBLISHED" size="sm" variant="secondary">
                  Choose from the bank
                </ButtonLink>
              ) : null}
            </div>
            {quiz.questions.length > 0 ? (
              <QuizQuestionList quizId={quiz.id} questions={quiz.questions} editable={editable} />
            ) : (
              <p className="text-sm text-text-secondary">
                None yet. In the bank, tick questions and use &ldquo;Add to a quiz&rdquo;, or type their codes here.
              </p>
            )}
            {editable ? <AddQuestionCodesForm quizId={quiz.id} /> : null}
          </section>
          <section className="space-y-3">
            <h3 className="text-sm font-semibold">Random draws ({quiz.draws.length})</h3>
            <QuizDraws quizId={quiz.id} draws={quiz.draws} editable={editable} />
          </section>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Settings" />
        <CardBody>
          <QuizSettingsForm
            key={quiz.updatedAt.toISOString()}
            quizId={quiz.id}
            marksFixed={!editable}
            initial={{
              title: quiz.title,
              instructions: quiz.instructions,
              opensAt: quiz.opensAt ? istLocalInput(quiz.opensAt) : "",
              closesAt: quiz.closesAt ? istLocalInput(quiz.closesAt) : "",
              timeLimitMinutes: text(quiz.timeLimitMinutes),
              maxAttempts: text(quiz.maxAttempts),
              passPercent: text(quiz.passPercent),
              marksPerCorrect: text(quiz.marksPerCorrect),
              negativePercent: text(Math.round(quiz.negativeMarkFraction * 10_000) / 100),
              shuffleQuestions: quiz.shuffleQuestions,
              shuffleOptions: quiz.shuffleOptions,
              showMarks: quiz.showMarks,
              showAnswers: quiz.showAnswers,
              restricted: quiz.restricted,
              maxLeaves: text(quiz.maxLeaves),
              accessCode: quiz.accessCode ?? "",
            }}
          />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Who takes it" />
        <CardBody>
          <QuizAudienceForm
            quizId={quiz.id}
            initial={{ everyone: quiz.audience.everyone, cohortIds: [...quiz.audience.cohortIds], classes: [...quiz.audience.classes] }}
            cohorts={cohorts}
          />
        </CardBody>
      </Card>
    </div>
  );
}

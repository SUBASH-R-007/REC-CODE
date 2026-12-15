import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Card, CardBody, CardHeader, StatCard } from "@recx/design";
import { requireAdminScopePage } from "@/lib/auth/scope";
import { getQuizEditor } from "@/server/queries/admin-courses";
import { AdminPageHeader } from "@/components/admin/admin-ui";
import { QuizSettingsForm } from "@/components/admin/courses/quiz-settings";
import { AddQuestionForm, QuestionRow } from "@/components/admin/courses/question-editor";

export const metadata: Metadata = { title: "Course quiz" };

type Params = Promise<{ id: string; itemId: string }>;

/**
 * One course quiz: its questions, its settings, and how students in the
 * viewer's scope did -- overall and per question, so a question nobody gets
 * right stands out.
 */
export default async function AdminCourseQuizPage({ params }: { params: Params }) {
  const { scope } = await requireAdminScopePage();
  const { id, itemId } = await params;
  if (!/^[a-z0-9]{1,64}$/.test(id) || !/^[a-z0-9]{1,64}$/.test(itemId)) notFound();
  const editor = await getQuizEditor(scope, id, itemId);
  if (!editor) notFound();
  const total = editor.questions.reduce((sum, q) => sum + q.points, 0);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title={editor.title}
        back={{ href: `/admin/courses/${editor.courseId}`, label: editor.courseTitle }}
        description={`${editor.quiz.mode === "GRADED" ? "Graded" : "Practice"} quiz · ${editor.questions.length} ${editor.questions.length === 1 ? "question" : "questions"} · ${total} ${total === 1 ? "point" : "points"}`}
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Submitted attempts (your scope)" value={editor.submitted} />
        <StatCard label="Average" value={editor.averagePercent === null ? "—" : `${editor.averagePercent}%`} />
        <StatCard label={`At or above the pass mark (${editor.quiz.passPercent}%)`} value={editor.passed} hint="Attempts, not students" />
      </div>

      <Card>
        <CardHeader title="Questions" subtitle="Each shows how often students in your scope got it right." />
        <CardBody className="space-y-4">
          {editor.questions.length === 0 ? <p className="text-sm text-text-secondary">No questions yet. Students cannot start the quiz until it has one.</p> : null}
          <ol className="space-y-3">
            {editor.questions.map((q, i) => (
              <QuestionRow
                key={q.id}
                id={q.id}
                index={i}
                first={i === 0}
                last={i === editor.questions.length - 1}
                value={{ stem: q.stem, options: [...q.options], correct: [...q.correctIndexes], points: q.points, explanation: q.explanation }}
                stats={{ answered: q.answered, right: q.right }}
              />
            ))}
          </ol>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Add a question" />
        <CardBody>
          <AddQuestionForm itemId={editor.itemId} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Settings" />
        <CardBody>
          <QuizSettingsForm
            itemId={editor.itemId}
            initial={{
              mode: editor.quiz.mode,
              maxAttempts: editor.quiz.maxAttempts ?? "",
              timeLimitMinutes: editor.quiz.timeLimitMinutes ?? "",
              passPercent: editor.quiz.passPercent,
              revealAnswers: editor.quiz.revealAnswers,
              shuffle: editor.quiz.shuffle,
            }}
          />
        </CardBody>
      </Card>
    </div>
  );
}

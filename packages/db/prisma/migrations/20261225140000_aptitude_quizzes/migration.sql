-- Aptitude quizzes, restricted mode for practice and mocks, and what each
-- student has practised (December 2026). Additive: every existing question
-- stays in practice, and no topic or mock is restricted or hidden until
-- staff say so.

-- CreateEnum
CREATE TYPE "public"."AptitudeQuizStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CLOSED');

-- CreateEnum
CREATE TYPE "public"."AptitudeQuizReveal" AS ENUM ('NEVER', 'AFTER_SUBMIT', 'AFTER_CLOSE');

-- CreateEnum
CREATE TYPE "public"."AptitudeQuizEnding" AS ENUM ('STUDENT', 'TIME', 'LEFT_WINDOW', 'STAFF');

-- AlterTable
ALTER TABLE "public"."AptitudeQuestion" ADD COLUMN     "quizOnly" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "public"."MockPattern" ADD COLUMN     "restricted" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "public"."AptitudeQuiz" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "instructions" TEXT NOT NULL DEFAULT '',
    "status" "public"."AptitudeQuizStatus" NOT NULL DEFAULT 'DRAFT',
    "opensAt" TIMESTAMP(3),
    "closesAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "timeLimitMinutes" INTEGER,
    "maxAttempts" INTEGER DEFAULT 1,
    "passPercent" INTEGER NOT NULL DEFAULT 50,
    "marksPerCorrect" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "negativeMarkFraction" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "shuffleQuestions" BOOLEAN NOT NULL DEFAULT true,
    "shuffleOptions" BOOLEAN NOT NULL DEFAULT true,
    "showMarks" "public"."AptitudeQuizReveal" NOT NULL DEFAULT 'AFTER_SUBMIT',
    "showAnswers" "public"."AptitudeQuizReveal" NOT NULL DEFAULT 'AFTER_CLOSE',
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "maxLeaves" INTEGER,
    "accessCode" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AptitudeQuiz_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AptitudeQuizQuestion" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "AptitudeQuizQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AptitudeQuizDraw" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "area" "public"."AptitudeArea",
    "topic" "public"."AptitudeTopic",
    "difficulty" "public"."Difficulty",
    "quizOnlyPool" BOOLEAN NOT NULL DEFAULT false,
    "count" INTEGER NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "AptitudeQuizDraw_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AptitudeQuizAudience" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "cohortId" TEXT,
    "batchYear" INTEGER,
    "departmentCode" TEXT,
    "section" TEXT,

    CONSTRAINT "AptitudeQuizAudience_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AptitudeQuizAttempt" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadlineAt" TIMESTAMP(3),
    "layout" JSONB NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "leaves" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3),
    "ending" "public"."AptitudeQuizEnding",
    "score" DOUBLE PRECISION,
    "maxScore" DOUBLE PRECISION,
    "percent" DOUBLE PRECISION,
    "correctCount" INTEGER NOT NULL DEFAULT 0,
    "wrongCount" INTEGER NOT NULL DEFAULT 0,
    "unansweredCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "AptitudeQuizAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AptitudeTopicSetting" (
    "topic" "public"."AptitudeTopic" NOT NULL,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "restricted" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AptitudeTopicSetting_pkey" PRIMARY KEY ("topic")
);

-- CreateTable
CREATE TABLE "public"."AptitudePracticeRecord" (
    "userId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "timesAnswered" INTEGER NOT NULL DEFAULT 0,
    "lastCorrect" BOOLEAN,
    "lastAnsweredAt" TIMESTAMP(3),
    "saved" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AptitudePracticeRecord_pkey" PRIMARY KEY ("userId","questionId")
);

-- CreateIndex
CREATE INDEX "AptitudeQuiz_status_opensAt_idx" ON "public"."AptitudeQuiz"("status", "opensAt");

-- CreateIndex
CREATE INDEX "AptitudeQuizQuestion_questionId_idx" ON "public"."AptitudeQuizQuestion"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "AptitudeQuizQuestion_quizId_questionId_key" ON "public"."AptitudeQuizQuestion"("quizId", "questionId");

-- CreateIndex
CREATE INDEX "AptitudeQuizDraw_quizId_idx" ON "public"."AptitudeQuizDraw"("quizId");

-- CreateIndex
CREATE INDEX "AptitudeQuizAudience_quizId_idx" ON "public"."AptitudeQuizAudience"("quizId");

-- CreateIndex
CREATE INDEX "AptitudeQuizAudience_cohortId_idx" ON "public"."AptitudeQuizAudience"("cohortId");

-- CreateIndex
CREATE INDEX "AptitudeQuizAttempt_userId_submittedAt_idx" ON "public"."AptitudeQuizAttempt"("userId", "submittedAt");

-- CreateIndex
CREATE INDEX "AptitudeQuizAttempt_submittedAt_deadlineAt_idx" ON "public"."AptitudeQuizAttempt"("submittedAt", "deadlineAt");

-- CreateIndex
CREATE UNIQUE INDEX "AptitudeQuizAttempt_quizId_userId_attemptNumber_key" ON "public"."AptitudeQuizAttempt"("quizId", "userId", "attemptNumber");

-- CreateIndex
CREATE INDEX "AptitudePracticeRecord_questionId_idx" ON "public"."AptitudePracticeRecord"("questionId");

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizQuestion" ADD CONSTRAINT "AptitudeQuizQuestion_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."AptitudeQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizQuestion" ADD CONSTRAINT "AptitudeQuizQuestion_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "public"."AptitudeQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizDraw" ADD CONSTRAINT "AptitudeQuizDraw_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."AptitudeQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizAudience" ADD CONSTRAINT "AptitudeQuizAudience_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."AptitudeQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizAudience" ADD CONSTRAINT "AptitudeQuizAudience_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "public"."NamedCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizAttempt" ADD CONSTRAINT "AptitudeQuizAttempt_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."AptitudeQuiz"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudeQuizAttempt" ADD CONSTRAINT "AptitudeQuizAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudePracticeRecord" ADD CONSTRAINT "AptitudePracticeRecord_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AptitudePracticeRecord" ADD CONSTRAINT "AptitudePracticeRecord_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "public"."AptitudeQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written guards (catalogued in packages/db/test/support/guard-catalog.ts).
ALTER TABLE "public"."AptitudeQuiz" ADD CONSTRAINT "AptitudeQuiz_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 160);
ALTER TABLE "public"."AptitudeQuiz" ADD CONSTRAINT "AptitudeQuiz_settings_check" CHECK (
  "passPercent" BETWEEN 0 AND 100
  AND ("maxAttempts" IS NULL OR "maxAttempts" BETWEEN 1 AND 100)
  AND ("timeLimitMinutes" IS NULL OR "timeLimitMinutes" BETWEEN 1 AND 600)
  AND "marksPerCorrect" > 0 AND "marksPerCorrect" <= 100
  AND "negativeMarkFraction" BETWEEN 0 AND 1
  AND ("maxLeaves" IS NULL OR ("restricted" AND "maxLeaves" BETWEEN 1 AND 50))
  AND ("accessCode" IS NULL OR "accessCode" ~ '^[A-Z0-9]{4,12}$')
);
ALTER TABLE "public"."AptitudeQuiz" ADD CONSTRAINT "AptitudeQuiz_window_check" CHECK (
  "opensAt" IS NULL OR "closesAt" IS NULL OR "opensAt" < "closesAt"
);
ALTER TABLE "public"."AptitudeQuiz" ADD CONSTRAINT "AptitudeQuiz_closed_check" CHECK (("status" = 'CLOSED') = ("closedAt" IS NOT NULL));
ALTER TABLE "public"."AptitudeQuizDraw" ADD CONSTRAINT "AptitudeQuizDraw_shape_check" CHECK (
  "count" BETWEEN 1 AND 100 AND ("area" IS NULL OR "topic" IS NULL)
);
ALTER TABLE "public"."AptitudeQuizAudience" ADD CONSTRAINT "AptitudeQuizAudience_target_check" CHECK (
  ("cohortId" IS NOT NULL AND "batchYear" IS NULL AND "departmentCode" IS NULL AND "section" IS NULL)
  OR ("cohortId" IS NULL AND ("batchYear" IS NOT NULL OR "departmentCode" IS NOT NULL)
      AND ("section" IS NULL OR ("batchYear" IS NOT NULL AND "departmentCode" IS NOT NULL)))
);
ALTER TABLE "public"."AptitudeQuizAttempt" ADD CONSTRAINT "AptitudeQuizAttempt_numbers_check" CHECK (
  "attemptNumber" >= 1 AND "leaves" >= 0 AND "correctCount" >= 0 AND "wrongCount" >= 0 AND "unansweredCount" >= 0
);
-- Handed in and marked in one statement, or still open: never half of it.
ALTER TABLE "public"."AptitudeQuizAttempt" ADD CONSTRAINT "AptitudeQuizAttempt_finished_check" CHECK (
  ("submittedAt" IS NULL AND "ending" IS NULL AND "score" IS NULL AND "maxScore" IS NULL AND "percent" IS NULL)
  OR ("submittedAt" IS NOT NULL AND "ending" IS NOT NULL AND "score" IS NOT NULL AND "maxScore" IS NOT NULL AND "percent" BETWEEN 0 AND 100)
);
ALTER TABLE "public"."AptitudePracticeRecord" ADD CONSTRAINT "AptitudePracticeRecord_answered_check" CHECK (
  ("timesAnswered" = 0 AND "lastCorrect" IS NULL AND "lastAnsweredAt" IS NULL)
  OR ("timesAnswered" > 0 AND "lastCorrect" IS NOT NULL AND "lastAnsweredAt" IS NOT NULL)
);
-- One running attempt per student and quiz, whatever two tabs do.
CREATE UNIQUE INDEX "AptitudeQuizAttempt_one_open" ON "public"."AptitudeQuizAttempt"("quizId", "userId") WHERE "submittedAt" IS NULL;

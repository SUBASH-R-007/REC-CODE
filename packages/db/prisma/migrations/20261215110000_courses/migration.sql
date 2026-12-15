-- Courses (December 2026): see the comment above model Course in schema.prisma.

-- CreateEnum
CREATE TYPE "public"."CourseStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "public"."CourseItemKind" AS ENUM ('MATERIAL', 'QUIZ', 'PROBLEM');

-- CreateEnum
CREATE TYPE "public"."CourseMaterialKind" AS ENUM ('DOCUMENT', 'VIDEO');

-- CreateEnum
CREATE TYPE "public"."CourseMaterialState" AS ENUM ('PENDING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "public"."CourseQuizMode" AS ENUM ('GRADED', 'PRACTICE');

-- CreateTable
CREATE TABLE "public"."Course" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "status" "public"."CourseStatus" NOT NULL DEFAULT 'DRAFT',
    "sequential" BOOLEAN NOT NULL DEFAULT false,
    "quizWeight" INTEGER NOT NULL DEFAULT 70,
    "publishedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Course_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseTopic" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "releaseAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseTopic_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseItem" (
    "id" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "topicId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "kind" "public"."CourseItemKind" NOT NULL,
    "title" TEXT NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT true,
    "problemId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseMaterial" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "kind" "public"."CourseMaterialKind" NOT NULL,
    "fileName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "state" "public"."CourseMaterialState" NOT NULL DEFAULT 'PENDING',
    "pageCount" INTEGER,
    "durationSeconds" INTEGER,
    "minSeconds" INTEGER NOT NULL DEFAULT 120,
    "failure" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "claimedAt" TIMESTAMP(3),
    "convertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseMaterial_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseQuiz" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "mode" "public"."CourseQuizMode" NOT NULL,
    "maxAttempts" INTEGER,
    "timeLimitMinutes" INTEGER,
    "passPercent" INTEGER NOT NULL DEFAULT 50,
    "revealAnswers" BOOLEAN NOT NULL DEFAULT true,
    "shuffle" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "CourseQuiz_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseQuizQuestion" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "stem" TEXT NOT NULL,
    "options" TEXT[],
    "correctIndexes" INTEGER[],
    "points" INTEGER NOT NULL DEFAULT 1,
    "explanation" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseQuizQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseQuizAttempt" (
    "id" TEXT NOT NULL,
    "quizId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deadlineAt" TIMESTAMP(3),
    "layout" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "answers" JSONB,
    "score" DOUBLE PRECISION,
    "maxScore" DOUBLE PRECISION,

    CONSTRAINT "CourseQuizAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."CourseEnrollment" (
    "courseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "enrolledById" TEXT,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CourseEnrollment_pkey" PRIMARY KEY ("courseId","userId")
);

-- CreateTable
CREATE TABLE "public"."CourseItemProgress" (
    "userId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "courseId" TEXT NOT NULL,
    "activeSeconds" INTEGER NOT NULL DEFAULT 0,
    "pagesSeen" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "lastPingAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseItemProgress_pkey" PRIMARY KEY ("userId","itemId")
);

-- CreateIndex
CREATE UNIQUE INDEX "Course_slug_key" ON "public"."Course"("slug");

-- CreateIndex
CREATE INDEX "Course_status_idx" ON "public"."Course"("status");

-- CreateIndex
CREATE INDEX "CourseTopic_courseId_position_idx" ON "public"."CourseTopic"("courseId", "position");

-- CreateIndex
CREATE INDEX "CourseItem_topicId_position_idx" ON "public"."CourseItem"("topicId", "position");

-- CreateIndex
CREATE INDEX "CourseItem_problemId_idx" ON "public"."CourseItem"("problemId");

-- CreateIndex
CREATE UNIQUE INDEX "CourseItem_courseId_problemId_key" ON "public"."CourseItem"("courseId", "problemId");

-- CreateIndex
CREATE UNIQUE INDEX "CourseMaterial_itemId_key" ON "public"."CourseMaterial"("itemId");

-- CreateIndex
CREATE INDEX "CourseMaterial_state_createdAt_idx" ON "public"."CourseMaterial"("state", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CourseQuiz_itemId_key" ON "public"."CourseQuiz"("itemId");

-- CreateIndex
CREATE INDEX "CourseQuizQuestion_quizId_position_idx" ON "public"."CourseQuizQuestion"("quizId", "position");

-- CreateIndex
CREATE INDEX "CourseQuizAttempt_quizId_userId_idx" ON "public"."CourseQuizAttempt"("quizId", "userId");

-- CreateIndex
CREATE INDEX "CourseQuizAttempt_userId_courseId_idx" ON "public"."CourseQuizAttempt"("userId", "courseId");

-- CreateIndex
CREATE INDEX "CourseEnrollment_userId_idx" ON "public"."CourseEnrollment"("userId");

-- CreateIndex
CREATE INDEX "CourseItemProgress_courseId_userId_idx" ON "public"."CourseItemProgress"("courseId", "userId");

-- AddForeignKey
ALTER TABLE "public"."CourseTopic" ADD CONSTRAINT "CourseTopic_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "public"."Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseItem" ADD CONSTRAINT "CourseItem_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "public"."Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseItem" ADD CONSTRAINT "CourseItem_topicId_fkey" FOREIGN KEY ("topicId") REFERENCES "public"."CourseTopic"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseItem" ADD CONSTRAINT "CourseItem_problemId_fkey" FOREIGN KEY ("problemId") REFERENCES "public"."Problem"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseMaterial" ADD CONSTRAINT "CourseMaterial_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "public"."CourseItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseQuiz" ADD CONSTRAINT "CourseQuiz_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "public"."CourseItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseQuizQuestion" ADD CONSTRAINT "CourseQuizQuestion_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."CourseQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseQuizAttempt" ADD CONSTRAINT "CourseQuizAttempt_quizId_fkey" FOREIGN KEY ("quizId") REFERENCES "public"."CourseQuiz"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseQuizAttempt" ADD CONSTRAINT "CourseQuizAttempt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseEnrollment" ADD CONSTRAINT "CourseEnrollment_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "public"."Course"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseEnrollment" ADD CONSTRAINT "CourseEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseItemProgress" ADD CONSTRAINT "CourseItemProgress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."CourseItemProgress" ADD CONSTRAINT "CourseItemProgress_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "public"."CourseItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Hand-written guards (catalogued in packages/db/test/support/guard-catalog.ts).
ALTER TABLE "public"."Course" ADD CONSTRAINT "Course_quiz_weight_check" CHECK ("quizWeight" BETWEEN 0 AND 100);
ALTER TABLE "public"."Course" ADD CONSTRAINT "Course_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 160);
ALTER TABLE "public"."CourseTopic" ADD CONSTRAINT "CourseTopic_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 160);
ALTER TABLE "public"."CourseItem" ADD CONSTRAINT "CourseItem_problem_check" CHECK (("kind" = 'PROBLEM') = ("problemId" IS NOT NULL));
ALTER TABLE "public"."CourseItem" ADD CONSTRAINT "CourseItem_title_check" CHECK (length(btrim("title")) BETWEEN 1 AND 200);
ALTER TABLE "public"."CourseMaterial" ADD CONSTRAINT "CourseMaterial_numbers_check" CHECK (
  "bytes" > 0 AND "minSeconds" BETWEEN 0 AND 3600 AND "attempts" >= 0
  AND ("pageCount" IS NULL OR "pageCount" >= 1)
  AND ("durationSeconds" IS NULL OR "durationSeconds" >= 1)
);
ALTER TABLE "public"."CourseMaterial" ADD CONSTRAINT "CourseMaterial_ready_check" CHECK (
  "state" <> 'READY' OR ("kind" = 'DOCUMENT' AND "pageCount" IS NOT NULL) OR ("kind" = 'VIDEO' AND "durationSeconds" IS NOT NULL)
);
ALTER TABLE "public"."CourseQuiz" ADD CONSTRAINT "CourseQuiz_settings_check" CHECK (
  "passPercent" BETWEEN 0 AND 100
  AND ("maxAttempts" IS NULL OR "maxAttempts" BETWEEN 1 AND 100)
  AND ("timeLimitMinutes" IS NULL OR "timeLimitMinutes" BETWEEN 1 AND 600)
  AND ("mode" = 'GRADED' OR "maxAttempts" IS NULL)
);
ALTER TABLE "public"."CourseQuizQuestion" ADD CONSTRAINT "CourseQuizQuestion_shape_check" CHECK (
  cardinality("options") BETWEEN 2 AND 8
  AND cardinality("correctIndexes") BETWEEN 1 AND cardinality("options")
  AND "points" BETWEEN 1 AND 100
  AND length(btrim("stem")) >= 1
);
ALTER TABLE "public"."CourseItemProgress" ADD CONSTRAINT "CourseItemProgress_seconds_check" CHECK ("activeSeconds" >= 0);

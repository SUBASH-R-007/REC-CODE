-- How a student must open one practice problem (December 2026).
--
-- Problem.lockdown: NONE (as before) unless an admin turns it on for that
-- one problem. RESTRICTED is enforced by the page; SEB and RECX are verified
-- by the server on the page and on every Run and Submit.
--
-- A REC Exam Browser sitting can now be for a practice problem instead of
-- an assessment, so ExamBrowserSitting.assessmentId becomes optional and
-- problemId joins it. Exactly one of the two is set: a sitting for nothing
-- would hold a key that unlocks nothing, and one for both would be checked
-- against whichever the reader looked at first. Every existing row has an
-- assessment and no problem, so the CHECK holds on them as written.
--
-- No backfill: every problem starts at NONE.

-- CreateEnum
CREATE TYPE "public"."ProblemLockdown" AS ENUM ('NONE', 'RESTRICTED', 'SEB', 'RECX');

-- AlterTable
ALTER TABLE "public"."ExamBrowserSitting" ADD COLUMN     "problemId" TEXT,
ALTER COLUMN "assessmentId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "public"."Problem" ADD COLUMN     "lockdown" "public"."ProblemLockdown" NOT NULL DEFAULT 'NONE';

-- CreateIndex
CREATE INDEX "ExamBrowserSitting_userId_problemId_createdAt_idx" ON "public"."ExamBrowserSitting"("userId", "problemId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "public"."ExamBrowserSitting" ADD CONSTRAINT "ExamBrowserSitting_problemId_fkey" FOREIGN KEY ("problemId") REFERENCES "public"."Problem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Exactly one target.
ALTER TABLE "public"."ExamBrowserSitting"
  ADD CONSTRAINT "ExamBrowserSitting_one_target"
  CHECK (num_nonnulls("assessmentId", "problemId") = 1);

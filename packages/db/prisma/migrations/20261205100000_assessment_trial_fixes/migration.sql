-- Fixes from the first trial run of assessments (December 2026).
--
-- 1. AttemptAnswer: the newest code per question of a sitting, overwritten
--    on every save and never capped. AttemptSnapshot stops at 200 per
--    sitting, and past that the server held no newer copy of a candidate's
--    work: a reload restored older code, and an auto-submitted sitting had
--    nothing judged at all.
-- 2. AttemptCodeRevision: a short-lived, append-only history of every
--    save, run, "Submit code" and hand-in, whole, so staff can read what a
--    candidate wrote while the paper is still being sat.
-- 3. AttemptHandIn: the scheduler's record that it judged an auto-finished
--    sitting's code (AUTO_SUBMITTED, EXPIRED, TERMINATED created no
--    Submission before this, so their programs were never marked).
-- 4. Submission.checkAttemptId: which sitting a mid-sitting check belongs
--    to, backfilled below for checks made before this column existed.
-- 5. Assessment.proctorCode: an optional code read out in the room.
-- 6. AssessmentProblem.bankGroup: random sets ("n of these K, never the
--    same one twice").
-- 7. recx_refuse_published_assessment_change(), replaced: a paper's terms
--    may now be changed until it is CLOSED, and its proctor mode and
--    placement flag until it is OPEN.

-- CreateEnum
CREATE TYPE "public"."CodeRevisionTrigger" AS ENUM ('SAVE', 'RUN', 'CHECK', 'HAND_IN');

-- AlterTable
ALTER TABLE "public"."Submission" ADD COLUMN     "checkAttemptId" TEXT;

-- AlterTable
ALTER TABLE "public"."Assessment" ADD COLUMN     "proctorCode" TEXT;

-- AlterTable
ALTER TABLE "public"."AssessmentProblem" ADD COLUMN     "bankGroup" TEXT;

-- CreateTable
CREATE TABLE "public"."AttemptAnswer" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceSha256" TEXT NOT NULL,
    "atMs" INTEGER NOT NULL,
    "trigger" "public"."CodeRevisionTrigger" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AttemptAnswer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AttemptCodeRevision" (
    "id" TEXT NOT NULL,
    "attemptId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceSha256" TEXT NOT NULL,
    "atMs" INTEGER NOT NULL,
    "trigger" "public"."CodeRevisionTrigger" NOT NULL,
    "submissionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttemptCodeRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."AttemptHandIn" (
    "attemptId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "submissions" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AttemptHandIn_pkey" PRIMARY KEY ("attemptId")
);

-- CreateIndex
CREATE UNIQUE INDEX "AttemptAnswer_attemptId_questionId_key" ON "public"."AttemptAnswer"("attemptId", "questionId");

-- CreateIndex
CREATE INDEX "AttemptCodeRevision_attemptId_questionId_createdAt_idx" ON "public"."AttemptCodeRevision"("attemptId", "questionId", "createdAt");

-- CreateIndex
CREATE INDEX "AttemptCodeRevision_createdAt_idx" ON "public"."AttemptCodeRevision"("createdAt");

-- CreateIndex
CREATE INDEX "Submission_checkAttemptId_createdAt_idx" ON "public"."Submission"("checkAttemptId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AssessmentProblem_assessmentId_bankGroup_idx" ON "public"."AssessmentProblem"("assessmentId", "bankGroup");

-- AddForeignKey
ALTER TABLE "public"."AttemptAnswer" ADD CONSTRAINT "AttemptAnswer_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "public"."AssessmentAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AttemptCodeRevision" ADD CONSTRAINT "AttemptCodeRevision_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "public"."AssessmentAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AttemptHandIn" ADD CONSTRAINT "AttemptHandIn_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "public"."AssessmentAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Bounds ──────────────────────────────────────────────────────────────
-- The same 64 KB and sha256 rules a snapshot keeps.
ALTER TABLE "public"."AttemptAnswer"
  ADD CONSTRAINT "AttemptAnswer_source_check" CHECK (octet_length("source") <= 65536),
  ADD CONSTRAINT "AttemptAnswer_hash_check" CHECK ("sourceSha256" ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT "AttemptAnswer_atMs_check" CHECK ("atMs" >= 0);

ALTER TABLE "public"."AttemptCodeRevision"
  ADD CONSTRAINT "AttemptCodeRevision_source_check" CHECK (octet_length("source") <= 65536),
  ADD CONSTRAINT "AttemptCodeRevision_hash_check" CHECK ("sourceSha256" ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT "AttemptCodeRevision_atMs_check" CHECK ("atMs" >= 0);

ALTER TABLE "public"."AttemptHandIn"
  ADD CONSTRAINT "AttemptHandIn_source_check" CHECK ("source" IN ('ANSWERS', 'SNAPSHOTS', 'NONE')),
  ADD CONSTRAINT "AttemptHandIn_submissions_check" CHECK ("submissions" >= 0);

-- Six characters, no look-alikes (no 0/O, 1/I/L): it is read out loud in a
-- hall and typed by somebody nervous.
ALTER TABLE "public"."Assessment"
  ADD CONSTRAINT "Assessment_proctor_code_check" CHECK ("proctorCode" IS NULL OR "proctorCode" ~ '^[A-HJ-KM-NP-Z2-9]{6}$');

ALTER TABLE "public"."AssessmentProblem"
  ADD CONSTRAINT "AssessmentProblem_bank_group_check" CHECK ("bankGroup" IS NULL OR char_length("bankGroup") BETWEEN 1 AND 64);

-- ── AttemptCodeRevision is history ──────────────────────────────────────
-- Never rewritten. DELETE stays open for the scheduler's 30-day purge.
CREATE OR REPLACE FUNCTION recx_refuse_code_revision_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AttemptCodeRevision % is history and is never updated', OLD."id"
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AttemptCodeRevision_append_only"
  BEFORE UPDATE ON "public"."AttemptCodeRevision"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_code_revision_change();

-- ── A paper's terms are editable until it is CLOSED ─────────────────────
-- Phase 6a froze the window, duration, proctor mode, attempt limit and
-- placement flag the moment a paper left DRAFT. The trial run asked for
-- the opposite, and for good reason: a department that set the wrong
-- closing time, or one attempt too few, found out when the hall was
-- already booked, with no way to fix it but a new paper.
--
-- What stays true:
--   - every sitting copies what it needs at START (expiresAt, the proctor
--     mode, the layout), so a change reaches only the sittings that start
--     afterwards -- nobody's running clock moves;
--   - once OPEN, the proctor mode and placement flag are fixed, because
--     candidates may be sitting it under them right now;
--   - once CLOSED or ARCHIVED, all five are fixed: they are the terms the
--     paper was sat under. Reopening (CLOSED -> OPEN) makes them editable
--     again, and is its own audited act;
--   - ARCHIVED is terminal, and a published paper is never deleted.
CREATE OR REPLACE FUNCTION recx_refuse_published_assessment_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'Assessment % is published and cannot be deleted (archive it instead)', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW."id", NEW."createdById") IS DISTINCT FROM (OLD."id", OLD."createdById") THEN
    RAISE EXCEPTION 'Assessment %: id and createdById never change', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" IN ('CLOSED', 'ARCHIVED')
     AND (NEW."opensAt", NEW."closesAt", NEW."durationSec", NEW."proctorMode",
          NEW."affectsPlacementEligibility", NEW."maxAttempts")
         IS DISTINCT FROM
         (OLD."opensAt", OLD."closesAt", OLD."durationSec", OLD."proctorMode",
          OLD."affectsPlacementEligibility", OLD."maxAttempts") THEN
    RAISE EXCEPTION 'Assessment % is closed: its window, duration, proctor mode, attempt limit and placement flag are fixed', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;

  IF OLD."status" = 'OPEN'
     AND (NEW."proctorMode", NEW."affectsPlacementEligibility")
         IS DISTINCT FROM
         (OLD."proctorMode", OLD."affectsPlacementEligibility") THEN
    RAISE EXCEPTION 'Assessment % is open: its proctor mode and placement flag are fixed while candidates may be sitting it', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;

  -- ARCHIVED is terminal.
  IF OLD."status" = 'ARCHIVED' AND NEW."status" <> 'ARCHIVED' THEN
    RAISE EXCEPTION 'Assessment % is ARCHIVED (final): its status never changes', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- ── Backfill: link existing checks to their sittings ────────────────────
-- A check is an ASSESSMENT-origin submission with no assessmentAttemptId.
-- It belongs to the candidate's sitting it was made during, against a
-- version that sitting's layout names. One live sitting per candidate at a
-- time, so the window and the layout pin it to one.
UPDATE "public"."Submission" AS s
   SET "checkAttemptId" = a."id"
  FROM "public"."AssessmentAttempt" AS a
 WHERE s."origin" = 'ASSESSMENT'
   AND s."assessmentAttemptId" IS NULL
   AND s."checkAttemptId" IS NULL
   AND s."userId" = a."userId"
   AND s."createdAt" >= a."startedAt"
   AND s."createdAt" <= COALESCE(
         a."submittedAt",
         a."expiresAt" + make_interval(secs => a."pausedMs"::double precision / 1000)
       ) + interval '1 minute'
   AND position(s."problemVersionId" IN a."layout"::text) > 0;

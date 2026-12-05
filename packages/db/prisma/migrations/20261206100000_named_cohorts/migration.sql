-- Named cohorts, and an assessment set for chosen cohorts (December 2026).
--
-- "A student is not restricted to a single cohort." A student's CLASS stays
-- the batch, department and section on User (REC Learning's record). On top
-- of it:
--
-- 1. NamedCohort / NamedCohortMember: groups an admin names and fills from
--    any classes; a student may be in any number.
-- 2. AssessmentAudience: who an assessment is set for, when it is not
--    everybody -- any mix of named cohorts and classes; a candidate who
--    matches one may sit it. A paper with no rows here keeps its three
--    Assessment.audience* columns as before (all null = everybody), so no
--    existing paper changes meaning and nothing is backfilled.

-- CreateTable
CREATE TABLE "public"."NamedCohort" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "description" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NamedCohort_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."NamedCohortMember" (
    "cohortId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NamedCohortMember_pkey" PRIMARY KEY ("cohortId","userId")
);

-- CreateTable
CREATE TABLE "public"."AssessmentAudience" (
    "id" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "cohortId" TEXT,
    "batchYear" INTEGER,
    "departmentCode" TEXT,
    "section" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentAudience_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NamedCohort_nameKey_key" ON "public"."NamedCohort"("nameKey");

-- CreateIndex
CREATE INDEX "NamedCohortMember_userId_idx" ON "public"."NamedCohortMember"("userId");

-- CreateIndex
CREATE INDEX "AssessmentAudience_assessmentId_idx" ON "public"."AssessmentAudience"("assessmentId");

-- CreateIndex
CREATE INDEX "AssessmentAudience_cohortId_idx" ON "public"."AssessmentAudience"("cohortId");

-- AddForeignKey
ALTER TABLE "public"."NamedCohortMember" ADD CONSTRAINT "NamedCohortMember_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "public"."NamedCohort"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."NamedCohortMember" ADD CONSTRAINT "NamedCohortMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AssessmentAudience" ADD CONSTRAINT "AssessmentAudience_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "public"."Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AssessmentAudience" ADD CONSTRAINT "AssessmentAudience_cohortId_fkey" FOREIGN KEY ("cohortId") REFERENCES "public"."NamedCohort"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ── Bounds ──────────────────────────────────────────────────────────────
ALTER TABLE "public"."NamedCohort"
  ADD CONSTRAINT "NamedCohort_name_check" CHECK (char_length("name") BETWEEN 1 AND 80 AND btrim("name") <> ''),
  ADD CONSTRAINT "NamedCohort_name_key_check" CHECK (char_length("nameKey") BETWEEN 1 AND 80 AND "nameKey" = lower("nameKey")),
  ADD CONSTRAINT "NamedCohort_description_check" CHECK ("description" IS NULL OR char_length("description") <= 500);

-- A cohort row names a cohort and nothing else; a class row names no cohort
-- and at least a batch or a department (a class row naming nothing would be
-- "everybody", which is said by having no rows at all).
ALTER TABLE "public"."AssessmentAudience"
  ADD CONSTRAINT "AssessmentAudience_target_check" CHECK (
    ("cohortId" IS NOT NULL AND "batchYear" IS NULL AND "departmentCode" IS NULL AND "section" IS NULL)
    OR ("cohortId" IS NULL AND ("batchYear" IS NOT NULL OR "departmentCode" IS NOT NULL))
  ),
  ADD CONSTRAINT "AssessmentAudience_section_check" CHECK (
    "section" IS NULL OR ("batchYear" IS NOT NULL AND "departmentCode" IS NOT NULL)
  ),
  ADD CONSTRAINT "AssessmentAudience_class_check" CHECK (
    ("batchYear" IS NULL OR "batchYear" BETWEEN 2000 AND 2100)
    AND ("departmentCode" IS NULL OR char_length("departmentCode") BETWEEN 1 AND 16)
    AND ("section" IS NULL OR char_length("section") BETWEEN 1 AND 4)
  );

-- The same target twice is one target. Two partial indexes, one per kind
-- of row (partial, so Prisma's drift check leaves them alone). The class
-- one is NULLS NOT DISTINCT, because a class row's unset columns are part
-- of what it says ("CSE, every batch").
CREATE UNIQUE INDEX "AssessmentAudience_cohort_once"
  ON "public"."AssessmentAudience" ("assessmentId", "cohortId")
  WHERE "cohortId" IS NOT NULL;
CREATE UNIQUE INDEX "AssessmentAudience_class_once"
  ON "public"."AssessmentAudience" ("assessmentId", "batchYear", "departmentCode", "section")
  NULLS NOT DISTINCT
  WHERE "cohortId" IS NULL;

-- ── A closed paper's audience is who it was set for ─────────────────────
-- Rows are never edited (an audience is saved whole: removed and added).
-- They are added or removed only while the paper is DRAFT, PUBLISHED or
-- OPEN -- the same rule as its terms. A row whose paper is already gone is
-- the cascade from deleting a DRAFT, and passes.
CREATE OR REPLACE FUNCTION recx_refuse_closed_audience_change() RETURNS trigger AS $$
DECLARE
  paper_status "public"."AssessmentStatus";
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'AssessmentAudience % is never edited; remove it and add another', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT a."status" INTO paper_status
    FROM "public"."Assessment" a
   WHERE a."id" = CASE WHEN TG_OP = 'INSERT' THEN NEW."assessmentId" ELSE OLD."assessmentId" END;
  IF paper_status IN ('CLOSED', 'ARCHIVED') THEN
    RAISE EXCEPTION 'Assessment % is %: its audience is the one it was sat under',
      CASE WHEN TG_OP = 'INSERT' THEN NEW."assessmentId" ELSE OLD."assessmentId" END, paper_status
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AssessmentAudience_paper_editable"
  BEFORE INSERT OR UPDATE OR DELETE ON "public"."AssessmentAudience"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_closed_audience_change();

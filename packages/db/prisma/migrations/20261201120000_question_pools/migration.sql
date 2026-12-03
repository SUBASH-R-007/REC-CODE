-- Question pools: one question number, several problems, one per candidate.
--
-- A department setting a lab paper wants Q2 to be "one of these three", so
-- that the candidate at the next machine is not looking at the same problem.
-- AssessmentProblem stays the QUESTION -- its position, points, language
-- narrowing and moderation are unchanged -- and this table holds the other
-- problems it may be drawn from. Which one a candidate got is frozen into
-- their layout at start (`LayoutQuestion.problemVersionId`, which every exam
-- route already reads), so marking, rejudging and moderation follow the
-- question and need no special case.
--
-- The draw is made in `startOrResumeAttempt`: at random from the attempt's
-- seed, never the problem the previous candidate to start in the same hall
-- was given, under an advisory lock so two candidates starting at once
-- cannot both be compared against the same predecessor.

-- CreateTable
CREATE TABLE "public"."AssessmentProblemAlternative" (
    "id" TEXT NOT NULL,
    "assessmentProblemId" TEXT NOT NULL,
    "assessmentId" TEXT NOT NULL,
    "problemVersionId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssessmentProblemAlternative_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AssessmentProblemAlternative_problemVersionId_idx" ON "public"."AssessmentProblemAlternative"("problemVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentProblemAlternative_assessmentProblemId_problemVer_key" ON "public"."AssessmentProblemAlternative"("assessmentProblemId", "problemVersionId");

-- CreateIndex
CREATE UNIQUE INDEX "AssessmentProblemAlternative_assessmentId_problemVersionId_key" ON "public"."AssessmentProblemAlternative"("assessmentId", "problemVersionId");

-- AddForeignKey
ALTER TABLE "public"."AssessmentProblemAlternative" ADD CONSTRAINT "AssessmentProblemAlternative_assessmentProblemId_fkey" FOREIGN KEY ("assessmentProblemId") REFERENCES "public"."AssessmentProblem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AssessmentProblemAlternative" ADD CONSTRAINT "AssessmentProblemAlternative_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "public"."Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."AssessmentProblemAlternative" ADD CONSTRAINT "AssessmentProblemAlternative_problemVersionId_fkey" FOREIGN KEY ("problemVersionId") REFERENCES "public"."ProblemVersion"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────────────────────────────────────────────────────
-- Hand-written below, listed in packages/db/test/support/guard-catalog.ts.
-- Every refusal raises ERRCODE check_violation (SQLSTATE 23514).
--
-- An alternative is pinned exactly as a question is: a frozen revision, on
-- the question's own paper, never changed afterwards. And one paper holds a
-- revision once, whichever table it is in -- otherwise a candidate's
-- submission against that revision could belong to two questions. No unique
-- index can span the two tables, so one function guards both, told apart by
-- TG_TABLE_NAME, as AssessmentMcq_position_free does.
CREATE OR REPLACE FUNCTION recx_refuse_misplaced_question_alternative() RETURNS trigger AS $$
DECLARE
  frozen timestamp(3);
  owner  text;
BEGIN
  IF TG_TABLE_NAME = 'AssessmentProblem' THEN
    IF EXISTS (
      SELECT 1 FROM "public"."AssessmentProblemAlternative" a
       WHERE a."assessmentId" = NEW."assessmentId"
         AND a."problemVersionId" = NEW."problemVersionId"
    ) THEN
      RAISE EXCEPTION 'AssessmentProblem %: problem version % is already an alternative of a question on this paper', NEW."id", NEW."problemVersionId"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (NEW."assessmentProblemId", NEW."assessmentId", NEW."problemVersionId")
       IS DISTINCT FROM
       (OLD."assessmentProblemId", OLD."assessmentId", OLD."problemVersionId") THEN
      RAISE EXCEPTION 'AssessmentProblemAlternative %: assessmentProblemId, assessmentId and problemVersionId never change', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  SELECT q."assessmentId" INTO owner
    FROM "public"."AssessmentProblem" q
   WHERE q."id" = NEW."assessmentProblemId";
  IF owner IS DISTINCT FROM NEW."assessmentId" THEN
    RAISE EXCEPTION 'AssessmentProblemAlternative %: assessmentId % is not the assessment of question %', NEW."id", NEW."assessmentId", NEW."assessmentProblemId"
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT v."frozenAt" INTO frozen
    FROM "public"."ProblemVersion" v
   WHERE v."id" = NEW."problemVersionId";
  IF frozen IS NULL THEN
    RAISE EXCEPTION 'AssessmentProblemAlternative %: problem version % is not frozen; an assessment pins a published revision, never a draft or the live pointer', NEW."id", NEW."problemVersionId"
      USING ERRCODE = 'check_violation';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "public"."AssessmentProblem" q
     WHERE q."assessmentId" = NEW."assessmentId"
       AND q."problemVersionId" = NEW."problemVersionId"
  ) THEN
    RAISE EXCEPTION 'AssessmentProblemAlternative %: problem version % is already a question on this paper', NEW."id", NEW."problemVersionId"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "AssessmentProblemAlternative_pinned"
  BEFORE INSERT OR UPDATE ON "public"."AssessmentProblemAlternative"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_misplaced_question_alternative();

CREATE TRIGGER "AssessmentProblem_not_an_alternative"
  BEFORE INSERT OR UPDATE ON "public"."AssessmentProblem"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_misplaced_question_alternative();

-- The two refusals a question's pin already has, on the alternative's pin
-- too. Both functions read only NEW."id" and NEW."problemVersionId", so
-- they serve this table unchanged; a pool is not a way round either rule.
CREATE TRIGGER "AssessmentProblemAlternative_no_interactive"
  BEFORE INSERT OR UPDATE ON "public"."AssessmentProblemAlternative"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_interactive_assessment_problem();

CREATE TRIGGER "AssessmentProblemAlternative_no_quality_hold"
  BEFORE INSERT OR UPDATE ON "public"."AssessmentProblemAlternative"
  FOR EACH ROW EXECUTE FUNCTION recx_refuse_held_assessment_problem();

-- Publishing a problem revision without validation.
--
-- Until now a revision published only after its reference solutions had
-- been judged on real judge nodes (src/lib/judge/validation.ts). Staff may
-- now waive that, explicitly: the approver ticks "Approve without
-- validation" and the publisher "Publish without validation". Every other
-- gate stays (content errors, function tests, a retired problem, the
-- two-person approval, optimistic concurrency, the frozen-version rules),
-- and the language limits fall back to the declared base limit and each
-- language's fallback multiplier when there are no measured timings.
--
-- No existing guard refuses this: nothing in the database requires a
-- ValidationRun or a measured ProblemLanguageLimit before frozenAt is set.
-- These two columns only RECORD the waiver where the authoring pages can
-- show it; the audit rows (problem.review.approved, problem.published,
-- SENSITIVE) carry validationSkipped: true as well.

-- AlterTable
ALTER TABLE "public"."ProblemReview" ADD COLUMN     "validationSkipped" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "public"."ProblemVersion" ADD COLUMN     "publishedWithoutValidation" BOOLEAN NOT NULL DEFAULT false;

-- Hand-written guards.

-- Only an approval can waive validation: a submit, return or revoke that
-- said "validation skipped" would be a row nobody could read correctly.
ALTER TABLE "public"."ProblemReview"
  ADD CONSTRAINT "ProblemReview_validation_skipped_approval_only"
  CHECK (NOT "validationSkipped" OR "action" = 'APPROVED');

-- Only a published (frozen) revision was published without validation. The
-- publish transition sets the flag in the same UPDATE that sets frozenAt,
-- and ProblemVersion_frozen_guard refuses any later change, so the flag is
-- as permanent as the revision it describes. Adding the column with a
-- constant default does not fire row triggers, so frozen rows are untouched.
ALTER TABLE "public"."ProblemVersion"
  ADD CONSTRAINT "ProblemVersion_validation_skipped_when_frozen"
  CHECK (NOT "publishedWithoutValidation" OR "frozenAt" IS NOT NULL);

-- Publishing a new problem without a second admin's review.
--
-- Until now every revision needed a second admin's approval before it could
-- be published (src/lib/authoring/review.ts). The author of a NEW problem
-- (one that has never been published) may now publish its first revision
-- directly with "Publish now". The originality attestation is still
-- required and is recorded as a SUBMITTED review row; content errors, a
-- retired problem, concurrency and the frozen-version rules all still
-- apply. A new revision of a live problem still needs a second admin.
--
-- No existing guard refuses this: nothing in the database requires
-- approvedAt before frozenAt is set. This column only RECORDS the waiver
-- where the authoring pages can show it; the problem.published audit row
-- (SENSITIVE) carries reviewSkipped: true as well.

-- AlterTable
ALTER TABLE "public"."ProblemVersion" ADD COLUMN     "publishedWithoutReview" BOOLEAN NOT NULL DEFAULT false;

-- Hand-written guard: only a published (frozen) revision was published
-- without review. The publish transition sets the flag in the same UPDATE
-- that sets frozenAt, and ProblemVersion_frozen_guard refuses any later
-- change. Adding the column with a constant default fires no row triggers.
ALTER TABLE "public"."ProblemVersion"
  ADD CONSTRAINT "ProblemVersion_review_skipped_when_frozen"
  CHECK (NOT "publishedWithoutReview" OR "frozenAt" IS NOT NULL);

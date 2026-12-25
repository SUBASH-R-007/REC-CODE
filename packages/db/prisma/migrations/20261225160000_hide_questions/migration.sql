-- Hiding a reported question (December 2026).
--
-- A moderator could hide a reported post but not a reported question, so an
-- upheld report about a question changed nothing. The same three columns and
-- the same rules as DiscussionPost: who, why and when, all or none, and a
-- reason long enough to be one, because the asker is shown it.
ALTER TABLE "public"."DoubtThread" ADD COLUMN "hiddenById" TEXT,
ADD COLUMN "hiddenReason" TEXT,
ADD COLUMN "hiddenAt" TIMESTAMP(3);

ALTER TABLE "public"."DoubtThread" ADD CONSTRAINT "DoubtThread_hiddenById_fkey" FOREIGN KEY ("hiddenById") REFERENCES "public"."User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."DoubtThread"
  ADD CONSTRAINT "DoubtThread_hidden_pair_check"
  CHECK (
    ("hiddenById" IS NULL AND "hiddenReason" IS NULL AND "hiddenAt" IS NULL)
    OR ("hiddenById" IS NOT NULL AND "hiddenReason" IS NOT NULL AND "hiddenAt" IS NOT NULL)
  );

ALTER TABLE "public"."DoubtThread"
  ADD CONSTRAINT "DoubtThread_hidden_reason_size_check"
  CHECK ("hiddenReason" IS NULL OR (length("hiddenReason") >= 10 AND length("hiddenReason") <= 500));

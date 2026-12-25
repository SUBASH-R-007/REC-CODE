-- Closing and archiving a contest, and finding a problem by its code
-- (December 2026).
--
-- closedAt: staff ended the contest before its time. A running one ends at
-- that moment (endsAt moves back to it); one that had not started is
-- CANCELLED and its window stays as it was announced.
-- archivedAt: it has left the lists. Nothing else about it changes.
ALTER TABLE "public"."Contest" ADD COLUMN "closedAt" TIMESTAMP(3),
ADD COLUMN "archivedAt" TIMESTAMP(3);

-- Serves `displayCode ILIKE '%0014%'` in the catalogue, as
-- Problem_title_trgm_idx serves the titles.
CREATE INDEX "Problem_displayCode_trgm_idx" ON "public"."Problem" USING gin ("displayCode" gin_trgm_ops);

-- A draft is deleted, not closed or put away.
ALTER TABLE "public"."Contest"
  ADD CONSTRAINT "Contest_closed_check"
  CHECK ("status" <> 'DRAFT' OR ("closedAt" IS NULL AND "archivedAt" IS NULL));

-- The Phase 5 guard, with one door in the "window is fixed" rule: closing.
-- Everything else in it is unchanged from 20261019120000_phase5_contests.
CREATE OR REPLACE FUNCTION recx_refuse_contest_rating_rewrite() RETURNS trigger AS $$
DECLARE
  at_now timestamp(3) := statement_timestamp() AT TIME ZONE 'UTC';
BEGIN
  IF OLD."ratingComputedAt" IS NOT NULL
     AND NEW."ratingComputedAt" IS DISTINCT FROM OLD."ratingComputedAt" THEN
    RAISE EXCEPTION 'Contest % was rated at %: ratingComputedAt is final', OLD."id", OLD."ratingComputedAt"
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD."ratedParticipants" IS NOT NULL
     AND NEW."ratedParticipants" IS DISTINCT FROM OLD."ratedParticipants" THEN
    RAISE EXCEPTION 'Contest %: ratedParticipants is written with the rating and is then final', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  -- The two are written by the same UPDATE.
  IF (NEW."ratingComputedAt" IS NULL) <> (NEW."ratedParticipants" IS NULL) THEN
    RAISE EXCEPTION 'Contest %: ratingComputedAt and ratedParticipants are set together', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  -- A rated contest is never un-rated, and never reopens.
  IF OLD."status" = 'RATED' AND NEW."status" <> 'RATED' THEN
    RAISE EXCEPTION 'Contest % is RATED (final): its status never changes', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  -- Closed once, and never reopened.
  IF OLD."closedAt" IS NOT NULL AND NEW."closedAt" IS DISTINCT FROM OLD."closedAt" THEN
    RAISE EXCEPTION 'Contest % was closed at %: closing is final', OLD."id", OLD."closedAt"
      USING ERRCODE = 'check_violation';
  END IF;
  -- The window is fixed once the contest is open to students, except that
  -- closing a running contest ends it NOW: never later than announced, and
  -- never at an earlier moment, which would discard answers already given.
  IF OLD."status" <> 'DRAFT'
     AND (NEW."startsAt", NEW."endsAt", NEW."kind", NEW."isRated") IS DISTINCT FROM
         (OLD."startsAt", OLD."endsAt", OLD."kind", OLD."isRated")
     AND NOT (
       OLD."closedAt" IS NULL
       AND NEW."closedAt" IS NOT NULL
       AND NEW."endsAt" = NEW."closedAt"
       AND NEW."endsAt" < OLD."endsAt"
       AND NEW."endsAt" BETWEEN at_now - interval '1 minute' AND at_now + interval '1 minute'
       AND (NEW."startsAt", NEW."kind", NEW."isRated") IS NOT DISTINCT FROM
           (OLD."startsAt", OLD."kind", OLD."isRated")
     ) THEN
    RAISE EXCEPTION 'Contest % is published: its window, kind and rated flag are fixed', OLD."id"
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

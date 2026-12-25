-- What students have already got right in topic practice (December 2026).
--
-- Practice pays XP once per question, on the first correct answer, and the
-- ledger names the question in its key ('aptitude:<userId>:<questionId>').
-- That is the only per-question record of practice before
-- AptitudePracticeRecord existed, so it is where the record starts from:
-- without it, every student would be offered the questions they had already
-- solved as if they were new. Wrong answers were never recorded by question
-- and stay unknown.
INSERT INTO "public"."AptitudePracticeRecord" ("userId", "questionId", "timesAnswered", "lastCorrect", "lastAnsweredAt")
SELECT e."userId", q."id", 1, true, e."occurredAt"
FROM "public"."XpEvent" e
JOIN "public"."AptitudeQuestion" q ON q."id" = split_part(e."idempotencyKey", ':', 3)
WHERE e."kind" = 'APTITUDE' AND e."amount" > 0 AND e."idempotencyKey" LIKE 'aptitude:%'
ON CONFLICT ("userId", "questionId") DO NOTHING;

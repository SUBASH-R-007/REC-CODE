-- Google sign-in (December 2026).
--
-- signedInBy: which door a session came through. NULL for every session that
-- already exists and for one finished with an authenticator code. It is read
-- in one place: an account still holding a password its department chose may
-- skip replacing it only when the session did NOT come from that password.
CREATE TYPE "public"."SessionDoor" AS ENUM ('PASSWORD', 'LMS', 'GOOGLE', 'EXAM_BROWSER');
ALTER TABLE "public"."Session" ADD COLUMN "signedInBy" "public"."SessionDoor";

-- Google sign-in finds the account by email whatever its capitals, so two
-- accounts must never differ only by them. The existing unique index is
-- case-sensitive and stays, for the lookups that use it.
CREATE UNIQUE INDEX "User_email_lower_key" ON "public"."User" (lower("email"));

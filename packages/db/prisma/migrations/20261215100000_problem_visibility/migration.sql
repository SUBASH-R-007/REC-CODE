-- Who may open a published problem (December 2026). Every existing problem
-- stays PUBLIC.
CREATE TYPE "public"."ProblemVisibility" AS ENUM ('PUBLIC', 'HIDDEN', 'COURSE');
ALTER TABLE "public"."Problem" ADD COLUMN     "visibility" "public"."ProblemVisibility" NOT NULL DEFAULT 'PUBLIC';

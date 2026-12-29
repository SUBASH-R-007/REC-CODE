-- Course grades are shown on purpose (December 2026).
--
-- gradesEnabled: whether this course gives letter grades at all.
-- gradesPublishedAt: when staff showed students their score and grade; NULL
-- while they are hidden. Every course starts hidden, those already running
-- included: until now a grade showed as soon as anything was marked.
ALTER TABLE "public"."Course" ADD COLUMN "gradesEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "public"."Course" ADD COLUMN "gradesPublishedAt" TIMESTAMP(3);

-- A course without grades has none to show, so turning them back on can
-- never show them again by itself.
ALTER TABLE "public"."Course" ADD CONSTRAINT "Course_grades_published_check"
  CHECK ("gradesPublishedAt" IS NULL OR "gradesEnabled");

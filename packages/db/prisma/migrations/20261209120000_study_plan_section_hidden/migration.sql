-- A sheet section staff can hide from students (December 2026). Every
-- existing section stays visible.
ALTER TABLE "public"."StudyPlanSection" ADD COLUMN     "hidden" BOOLEAN NOT NULL DEFAULT false;

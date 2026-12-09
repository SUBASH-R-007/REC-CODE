-- Who enrols students on a study plan (December 2026).
--
-- SELF is how every plan has always worked, and every existing plan stays
-- SELF. STAFF is for a sheet an admin assigns: staff enrol and remove
-- students, and a student can neither enrol nor leave (the server actions
-- enforce that; this migration only stores the choice).

-- CreateEnum
CREATE TYPE "public"."StudyPlanEnrollmentMode" AS ENUM ('SELF', 'STAFF');

-- AlterTable
ALTER TABLE "public"."StudyPlan" ADD COLUMN     "enrollmentMode" "public"."StudyPlanEnrollmentMode" NOT NULL DEFAULT 'SELF';

-- Only a sheet may be staff-enrolled: a track is a self-paced path.
ALTER TABLE "public"."StudyPlan" ADD CONSTRAINT "StudyPlan_staff_enrollment_sheet_only"
  CHECK ("kind" = 'SHEET' OR "enrollmentMode" = 'SELF');

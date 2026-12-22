-- More control over a course (December 2026).
--
-- A single item can be hidden from students, not only a whole topic; every
-- existing item stays shown.
ALTER TABLE "public"."CourseItem" ADD COLUMN "hidden" BOOLEAN NOT NULL DEFAULT false;

-- Staff can mark an item done for a student (work handed in on paper, an
-- excused quiz). NULL = the student finished it themselves.
ALTER TABLE "public"."CourseItemProgress" ADD COLUMN "markedById" TEXT;

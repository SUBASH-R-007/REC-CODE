-- No full mock is shown to students until an admin adds it (December 2026).
-- Every existing pattern starts hidden, including the ones the content script
-- published: an admin chooses which mocks students see on /admin/aptitude/mocks.
ALTER TABLE "public"."MockPattern" ADD COLUMN "visibleToStudents" BOOLEAN NOT NULL DEFAULT false;

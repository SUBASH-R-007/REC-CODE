-- Java compiles start faster: the options javac's own JVM is given.
--
-- LanguageConfig rows are what the judge runs, and only the seed copies the
-- catalog into them, so a database already in use needs telling. The class
-- files are byte for byte the same either way, so what a submission was
-- judged on has not changed and the row is updated rather than replaced
-- (a new row is for a new toolchain). The RUN command is not touched.
--
-- A judge without lib/recx-javac.jsa yet accepts these options and compiles
-- without the archive, so the web app and the judge can be updated in either
-- order. Only the row with the exact old command is changed: one an operator
-- has altered is left alone.
UPDATE "LanguageConfig"
SET "runtime" = jsonb_set(
  "runtime",
  '{compile,argv}',
  '["/opt/toolchains/temurin-21.0.4+7/bin/javac", "-J-XX:+UseSerialGC", "-J-XX:ActiveProcessorCount=1", "-J-XX:TieredStopAtLevel=1", "-J-XX:SharedArchiveFile=/opt/toolchains/temurin-21.0.4+7/lib/recx-javac.jsa", "-J-Xshare:auto", "-J-Xlog:disable", "-encoding", "UTF-8", "-d", ".", "Main.java"]'::jsonb
)
WHERE "key" = 'java21'
  AND "toolchainId" = 'temurin-21.0.4+7'
  AND "runtime" #> '{compile,argv}' =
    '["/opt/toolchains/temurin-21.0.4+7/bin/javac", "-J-XX:+UseSerialGC", "-J-XX:ActiveProcessorCount=1", "-encoding", "UTF-8", "-d", ".", "Main.java"]'::jsonb;

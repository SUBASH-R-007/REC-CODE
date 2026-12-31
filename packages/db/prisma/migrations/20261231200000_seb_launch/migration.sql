-- Automatic sign-in for Safe Exam Browser: one row per press of "Open in
-- Safe Exam Browser". New table only; nothing existing changes.

-- CreateTable
CREATE TABLE "public"."SebLaunch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assessmentId" TEXT,
    "problemId" TEXT,
    "codeHash" TEXT NOT NULL,
    "mintedInSessionId" TEXT NOT NULL,
    "ipHashMinted" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "spentAt" TIMESTAMP(3),
    "sessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SebLaunch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SebLaunch_codeHash_key" ON "public"."SebLaunch"("codeHash");

-- CreateIndex
CREATE UNIQUE INDEX "SebLaunch_sessionId_key" ON "public"."SebLaunch"("sessionId");

-- CreateIndex
CREATE INDEX "SebLaunch_userId_assessmentId_idx" ON "public"."SebLaunch"("userId", "assessmentId");

-- CreateIndex
CREATE INDEX "SebLaunch_userId_problemId_idx" ON "public"."SebLaunch"("userId", "problemId");

-- AddForeignKey
ALTER TABLE "public"."SebLaunch" ADD CONSTRAINT "SebLaunch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."SebLaunch" ADD CONSTRAINT "SebLaunch_assessmentId_fkey" FOREIGN KEY ("assessmentId") REFERENCES "public"."Assessment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."SebLaunch" ADD CONSTRAINT "SebLaunch_problemId_fkey" FOREIGN KEY ("problemId") REFERENCES "public"."Problem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."SebLaunch" ADD CONSTRAINT "SebLaunch_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "public"."Session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The code is a way into an account, so a column holding one rather than its
-- sha256 is refused here.
ALTER TABLE "public"."SebLaunch"
  ADD CONSTRAINT "SebLaunch_code_is_a_digest"
  CHECK ("codeHash" ~ '^[0-9a-f]{64}$');

ALTER TABLE "public"."SebLaunch"
  ADD CONSTRAINT "SebLaunch_expiry_follows_creation"
  CHECK ("expiresAt" > "createdAt");

ALTER TABLE "public"."SebLaunch"
  ADD CONSTRAINT "SebLaunch_one_target"
  CHECK (num_nonnulls("assessmentId", "problemId") = 1);

-- A session exists only because a code was spent for it.
ALTER TABLE "public"."SebLaunch"
  ADD CONSTRAINT "SebLaunch_session_implies_spent"
  CHECK ("sessionId" IS NULL OR "spentAt" IS NOT NULL);

ALTER TABLE "public"."SebLaunch"
  ADD CONSTRAINT "SebLaunch_ip_is_hashed"
  CHECK ("ipHashMinted" IS NULL OR "ipHashMinted" ~ '^[0-9a-f]{64}$');

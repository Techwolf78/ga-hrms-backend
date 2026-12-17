-- CreateEnum (idempotent)
DO $$ BEGIN
  CREATE TYPE "OfferStatus" AS ENUM ('NOT_SENT', 'SENT', 'ACCEPTED', 'REJECTED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- AlterTable
ALTER TABLE "Employee"
ADD COLUMN IF NOT EXISTS "offerRejectionReason" TEXT,
ADD COLUMN IF NOT EXISTS "offerRespondedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "offerSentAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "offerSnapshot" JSONB,
ADD COLUMN IF NOT EXISTS "offerStatus" "OfferStatus" NOT NULL DEFAULT 'NOT_SENT',
ADD COLUMN IF NOT EXISTS "offerTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "offerTokenHash" TEXT,
ADD COLUMN IF NOT EXISTS "probationCompletedAt" TEXT;

ALTER TABLE "Employee" ALTER COLUMN "email" DROP NOT NULL;

-- CreateTable (idempotent)
CREATE TABLE IF NOT EXISTS "PayrollHold" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollHold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (idempotent)
CREATE UNIQUE INDEX IF NOT EXISTS "PayrollHold_month_employeeId_key" ON "PayrollHold"("month", "employeeId");

-- CreateIndex (idempotent)
CREATE UNIQUE INDEX IF NOT EXISTS "Employee_offerTokenHash_key" ON "Employee"("offerTokenHash");

-- CreateIndex (idempotent)
CREATE INDEX IF NOT EXISTS "OnboardingConfig_version_idx" ON "OnboardingConfig"("version");

-- Backfill existing active / verified employees so they are not blocked
UPDATE "Employee"
SET "offerStatus" = 'ACCEPTED',
    "offerLetterAccepted" = true
WHERE "onboardingCompleted" = true OR "status" = 'ACTIVE';

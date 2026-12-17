-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('NOT_SENT', 'SENT', 'ACCEPTED', 'REJECTED');

-- AlterTable
ALTER TABLE "Employee" ADD COLUMN     "offerRejectionReason" TEXT,
ADD COLUMN     "offerRespondedAt" TIMESTAMP(3),
ADD COLUMN     "offerSentAt" TIMESTAMP(3),
ADD COLUMN     "offerSnapshot" JSONB,
ADD COLUMN     "offerStatus" "OfferStatus" NOT NULL DEFAULT 'NOT_SENT',
ADD COLUMN     "offerTokenExpiresAt" TIMESTAMP(3),
ADD COLUMN     "offerTokenHash" TEXT,
ADD COLUMN     "probationCompletedAt" TEXT,
ALTER COLUMN "email" DROP NOT NULL;

-- CreateTable
CREATE TABLE "PayrollHold" (
    "id" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PayrollHold_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayrollHold_month_employeeId_key" ON "PayrollHold"("month", "employeeId");

-- CreateIndex
CREATE UNIQUE INDEX "Employee_offerTokenHash_key" ON "Employee"("offerTokenHash");

-- CreateIndex
CREATE INDEX "OnboardingConfig_version_idx" ON "OnboardingConfig"("version");

-- Backfill existing active / verified employees so they are not blocked
UPDATE "Employee"
SET "offerStatus" = 'ACCEPTED',
    "offerLetterAccepted" = true
WHERE "onboardingCompleted" = true OR "status" = 'ACTIVE';

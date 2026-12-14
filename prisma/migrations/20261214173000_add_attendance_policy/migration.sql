-- AlterTable
ALTER TABLE "CompanySettings"
  ADD COLUMN IF NOT EXISTS "attendancePolicy" JSONB;


-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "KraTemplateScope" AS ENUM ('ORGANIZATION', 'DEPARTMENT', 'DESIGNATION');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "KraTemplateStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateEnum
DO $$ BEGIN
  CREATE TYPE "KraAssignmentStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ACKNOWLEDGED', 'LOCKED');
EXCEPTION
  WHEN duplicate_object THEN null;
END $$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "KraTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "scope" "KraTemplateScope" NOT NULL DEFAULT 'DEPARTMENT',
    "departmentId" TEXT,
    "designationId" TEXT,
    "status" "KraTemplateStatus" NOT NULL DEFAULT 'DRAFT',
    "items" JSONB NOT NULL DEFAULT '[]',
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KraTemplate_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "EmployeeKraAssignment"
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "status" "KraAssignmentStatus" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN IF NOT EXISTS "templateId" TEXT,
  ADD COLUMN IF NOT EXISTS "effectiveFrom" TEXT,
  ADD COLUMN IF NOT EXISTS "effectiveTo" TEXT,
  ADD COLUMN IF NOT EXISTS "acknowledgedAt" TEXT,
  ADD COLUMN IF NOT EXISTS "clarificationNote" TEXT,
  ADD COLUMN IF NOT EXISTS "history" JSONB NOT NULL DEFAULT '[]';

-- AlterTable
ALTER TABLE "EmployeeAppraisalRecord"
  ADD COLUMN IF NOT EXISTS "kraSnapshot" JSONB;


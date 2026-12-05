-- AlterTable
ALTER TABLE "EmployeeAppraisalRecord" ADD COLUMN IF NOT EXISTS "selfAssessmentDraft" JSONB;
ALTER TABLE "EmployeeAppraisalRecord" ADD COLUMN IF NOT EXISTS "meetingDetails" JSONB;

-- AlterTable
ALTER TABLE "PunchLog" ADD COLUMN "date" TEXT;

-- Backfill existing PunchLog rows from AttendanceRecord
UPDATE "PunchLog" p
SET "date" = a."date"
FROM "AttendanceRecord" a
WHERE p."attendanceRecordId" = a."id"
  AND p."date" IS NULL;

-- CreateIndex
CREATE INDEX "PunchLog_date_idx" ON "PunchLog"("date");


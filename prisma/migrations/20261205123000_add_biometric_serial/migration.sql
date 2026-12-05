-- AlterTable
ALTER TABLE "PunchLog" ADD COLUMN "biometricSerial" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "PunchLog_biometricSerial_key" ON "PunchLog"("biometricSerial");

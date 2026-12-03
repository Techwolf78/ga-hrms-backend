-- CreateEnum
CREATE TYPE "AppraisalCycleStatus" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED', 'CLOSED');

-- CreateEnum
CREATE TYPE "AppraisalWorkflowStatus" AS ENUM ('NOT_STARTED', 'SELF_ASSESSMENT_PENDING', 'MANAGER_REVIEW_PENDING', 'HIGHER_REVIEW_PENDING', 'HR_REVIEW_PENDING', 'MANAGEMENT_REVIEW_PENDING', 'RETURNED', 'APPROVED', 'PUBLISHED');

-- CreateTable
CREATE TABLE "AppraisalCycle" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "assessmentStartDate" TEXT NOT NULL,
    "assessmentEndDate" TEXT NOT NULL,
    "selfAssessmentOpenDate" TEXT NOT NULL,
    "selfAssessmentCloseDate" TEXT NOT NULL,
    "managerReviewDeadline" TEXT NOT NULL,
    "hrReviewDeadline" TEXT NOT NULL,
    "managementApprovalDeadline" TEXT NOT NULL,
    "eligibleDepartmentIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "eligibleBranchIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "AppraisalCycleStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppraisalCycle_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeKraAssignment" (
    "id" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeKraAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmployeeAppraisalRecord" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "employeeId" TEXT NOT NULL,
    "employeeName" TEXT NOT NULL,
    "departmentId" TEXT NOT NULL,
    "designationTitle" TEXT NOT NULL,
    "status" "AppraisalWorkflowStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "workflowSteps" JSONB NOT NULL DEFAULT '[]',
    "assessments" JSONB NOT NULL DEFAULT '[]',
    "hrEvaluation" JSONB,
    "finalDecision" JSONB,
    "publishedAt" TEXT,
    "auditLogs" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EmployeeAppraisalRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeKraAssignment_employeeId_cycleId_key" ON "EmployeeKraAssignment"("employeeId", "cycleId");

-- CreateIndex
CREATE UNIQUE INDEX "EmployeeAppraisalRecord_cycleId_employeeId_key" ON "EmployeeAppraisalRecord"("cycleId", "employeeId");

-- AddForeignKey
ALTER TABLE "EmployeeKraAssignment" ADD CONSTRAINT "EmployeeKraAssignment_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AppraisalCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmployeeAppraisalRecord" ADD CONSTRAINT "EmployeeAppraisalRecord_cycleId_fkey" FOREIGN KEY ("cycleId") REFERENCES "AppraisalCycle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

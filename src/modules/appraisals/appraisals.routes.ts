import { Router, Request, Response } from "express";
import { AppraisalCycleStatus, AppraisalWorkflowStatus, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";

export const appraisalsRouter = Router();

// --- CYCLES ---

appraisalsRouter.get(
  "/cycles",
  asyncHandler(async (_req: Request, res: Response) => {
    const cycles = await prisma.appraisalCycle.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: cycles });
  })
);

appraisalsRouter.post(
  "/cycles",
  asyncHandler(async (req: Request, res: Response) => {
    const {
      name,
      description,
      assessmentStartDate,
      assessmentEndDate,
      selfAssessmentOpenDate,
      selfAssessmentCloseDate,
      managerReviewDeadline,
      hrReviewDeadline,
      managementApprovalDeadline,
      eligibleDepartmentIds,
      eligibleBranchIds,
      status,
    } = req.body;

    if (!name || !assessmentStartDate || !assessmentEndDate) {
      throw new ApiError(400, "name, assessmentStartDate, and assessmentEndDate are required");
    }

    const cycle = await prisma.appraisalCycle.create({
      data: {
        name,
        description: description ?? "",
        assessmentStartDate,
        assessmentEndDate,
        selfAssessmentOpenDate: selfAssessmentOpenDate ?? assessmentStartDate,
        selfAssessmentCloseDate: selfAssessmentCloseDate ?? assessmentEndDate,
        managerReviewDeadline: managerReviewDeadline ?? assessmentEndDate,
        hrReviewDeadline: hrReviewDeadline ?? assessmentEndDate,
        managementApprovalDeadline: managementApprovalDeadline ?? assessmentEndDate,
        eligibleDepartmentIds: Array.isArray(eligibleDepartmentIds) ? eligibleDepartmentIds : [],
        eligibleBranchIds: Array.isArray(eligibleBranchIds) ? eligibleBranchIds : [],
        status: (status as AppraisalCycleStatus) ?? "DRAFT",
      },
    });

    res.status(201).json({ success: true, data: cycle });
  })
);

appraisalsRouter.patch(
  "/cycles/:id/status",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { status } = req.body as { status?: AppraisalCycleStatus };
    if (!status) {
      throw new ApiError(400, "status is required");
    }

    const cycle = await prisma.appraisalCycle.update({
      where: { id },
      data: { status },
    });

    res.json({ success: true, data: cycle });
  })
);

// --- KRA ASSIGNMENTS ---

appraisalsRouter.get(
  "/kra-assignments",
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const assignments = await prisma.employeeKraAssignment.findMany({
      where: cycleId ? { cycleId } : undefined,
    });
    res.json({ success: true, data: assignments });
  })
);

appraisalsRouter.put(
  "/kra-assignments",
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, cycleId, items } = req.body;
    if (!employeeId || !cycleId) {
      throw new ApiError(400, "employeeId and cycleId are required");
    }

    const assignment = await prisma.employeeKraAssignment.upsert({
      where: { employeeId_cycleId: { employeeId, cycleId } },
      update: { items: (items ?? []) as Prisma.InputJsonValue },
      create: {
        employeeId,
        cycleId,
        items: (items ?? []) as Prisma.InputJsonValue,
      },
    });

    res.json({ success: true, data: assignment });
  })
);

// --- EMPLOYEE APPRAISAL RECORDS ---

appraisalsRouter.get(
  "/records",
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const employeeId = typeof req.query.employeeId === "string" ? req.query.employeeId : undefined;

    const records = await prisma.employeeAppraisalRecord.findMany({
      where: {
        ...(cycleId ? { cycleId } : {}),
        ...(employeeId ? { employeeId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    res.json({ success: true, data: records });
  })
);

appraisalsRouter.post(
  "/records",
  asyncHandler(async (req: Request, res: Response) => {
    const {
      cycleId,
      employeeId,
      employeeName,
      departmentId,
      designationTitle,
      status,
      workflowSteps,
      assessments,
      selfAssessmentDraft,
      hrEvaluation,
      finalDecision,
      publishedAt,
      auditLogs,
    } = req.body;

    if (!cycleId || !employeeId || !employeeName) {
      throw new ApiError(400, "cycleId, employeeId, and employeeName are required");
    }

    const record = await prisma.employeeAppraisalRecord.upsert({
      where: { cycleId_employeeId: { cycleId, employeeId } },
      update: {
        employeeName,
        departmentId: departmentId ?? "",
        designationTitle: designationTitle ?? "",
        status: (status as AppraisalWorkflowStatus) ?? "NOT_STARTED",
        workflowSteps: (workflowSteps ?? []) as Prisma.InputJsonValue,
        assessments: (assessments ?? []) as Prisma.InputJsonValue,
        hrEvaluation: hrEvaluation ? (hrEvaluation as Prisma.InputJsonValue) : Prisma.JsonNull,
        finalDecision: finalDecision ? (finalDecision as Prisma.InputJsonValue) : Prisma.JsonNull,
        publishedAt: publishedAt ?? null,
        auditLogs: (auditLogs ?? []) as Prisma.InputJsonValue,
      },
      create: {
        cycleId,
        employeeId,
        employeeName,
        departmentId: departmentId ?? "",
        designationTitle: designationTitle ?? "",
        status: (status as AppraisalWorkflowStatus) ?? "NOT_STARTED",
        workflowSteps: (workflowSteps ?? []) as Prisma.InputJsonValue,
        assessments: (assessments ?? []) as Prisma.InputJsonValue,
        hrEvaluation: hrEvaluation ? (hrEvaluation as Prisma.InputJsonValue) : Prisma.JsonNull,
        finalDecision: finalDecision ? (finalDecision as Prisma.InputJsonValue) : Prisma.JsonNull,
        publishedAt: publishedAt ?? null,
        auditLogs: (auditLogs ?? []) as Prisma.InputJsonValue,
      },
    });

    res.status(201).json({ success: true, data: record });
  })
);

appraisalsRouter.patch(
  "/records/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const {
      status,
      workflowSteps,
      assessments,
      selfAssessmentDraft,
      hrEvaluation,
      finalDecision,
      publishedAt,
      auditLogs,
    } = req.body;

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const updated = await prisma.employeeAppraisalRecord.update({
      where: { id },
      data: {
        ...(status !== undefined ? { status: status as AppraisalWorkflowStatus } : {}),
        ...(workflowSteps !== undefined ? { workflowSteps: workflowSteps as Prisma.InputJsonValue } : {}),
        ...(assessments !== undefined ? { assessments: assessments as Prisma.InputJsonValue } : {}),
        ...(selfAssessmentDraft !== undefined
          ? {
              selfAssessmentDraft: selfAssessmentDraft
                ? (selfAssessmentDraft as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            }
          : {}),
        ...(hrEvaluation !== undefined
          ? { hrEvaluation: hrEvaluation ? (hrEvaluation as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
        ...(finalDecision !== undefined
          ? { finalDecision: finalDecision ? (finalDecision as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
        ...(publishedAt !== undefined ? { publishedAt } : {}),
        ...(auditLogs !== undefined ? { auditLogs: auditLogs as Prisma.InputJsonValue } : {}),
      },
    });

    res.json({ success: true, data: updated });
  })
);

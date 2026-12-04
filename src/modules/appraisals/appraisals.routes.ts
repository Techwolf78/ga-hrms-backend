import { Router, Request, Response } from "express";
import { AppraisalCycleStatus, AppraisalWorkflowStatus, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { authenticate } from "../../middleware/auth";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";

interface WorkflowStepJson {
  stepOrder: number;
  stageRole: "EMPLOYEE" | "MANAGER" | "HR" | "MANAGEMENT";
  levelLabel: string;
  reviewerEmployeeId?: string;
  reviewerName: string;
  status: "PENDING" | "ACTIVE" | "SUBMITTED" | "SKIPPED";
  submittedAt?: string;
}

interface AssessmentJson {
  id: string;
  appraisalRecordId: string;
  stepOrder: number;
  stageRole: "EMPLOYEE" | "MANAGER" | "HR" | "MANAGEMENT";
  levelLabel: string;
  reviewerEmployeeId?: string;
  reviewerName: string;
  overallRating: number;
  kraRatings: unknown[];
  comments: string;
  evidenceNotes?: string;
  selfAssessmentData?: unknown;
  submittedAt: string;
}

interface MeetingReportJson {
  source?: "TEAMS_TRANSCRIPT" | "MANUAL_MEETING_REPORT";
  notesOrTranscript?: string;
  fileName?: string;
  fileDataUrl?: string;
  discussedAt?: string;
  confirmed?: boolean;
  submittedBy?: string;
  submittedAt?: string;
}

interface MeetingDetailsJson {
  meetingStatus?: "NOT_SCHEDULED" | "SCHEDULED" | "COMPLETED" | "REPORT_SUBMITTED";
  teamsMeetingUrl?: string;
  scheduledAt?: string;
  completedAt?: string;
  report?: MeetingReportJson;
}

function asArray<T>(val: Prisma.JsonValue | unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

function isLevelOneManagerStep(step: { stageRole?: string; levelLabel?: string; stepOrder?: number }): boolean {
  return step.stageRole === "MANAGER" && (step.levelLabel === "Level 1 Manager" || step.stepOrder === 2);
}

function hasValidMeetingReport(meetingDetails: unknown): boolean {
  if (!meetingDetails || typeof meetingDetails !== "object") return false;
  const md = meetingDetails as MeetingDetailsJson;
  const report = md.report;
  if (!report || report.confirmed !== true) return false;
  if (report.source !== "TEAMS_TRANSCRIPT" && report.source !== "MANUAL_MEETING_REPORT") return false;
  const hasNotes = typeof report.notesOrTranscript === "string" && report.notesOrTranscript.trim().length > 0;
  const hasFile = typeof report.fileName === "string" && report.fileName.trim().length > 0;
  return hasNotes || hasFile;
}

function getStatusForActiveStep(step?: WorkflowStepJson): AppraisalWorkflowStatus {
  if (!step) return "APPROVED";
  switch (step.stageRole) {
    case "EMPLOYEE":
      return "SELF_ASSESSMENT_PENDING";
    case "MANAGER":
      return step.levelLabel.startsWith("Level 1")
        ? "MANAGER_REVIEW_PENDING"
        : "HIGHER_REVIEW_PENDING";
    case "HR":
      return "HR_REVIEW_PENDING";
    case "MANAGEMENT":
      return "MANAGEMENT_REVIEW_PENDING";
    default:
      return "NOT_STARTED";
  }
}

export const appraisalsRouter = Router();
appraisalsRouter.use(authenticate);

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
      meetingDetails,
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
        ...(selfAssessmentDraft !== undefined
          ? { selfAssessmentDraft: selfAssessmentDraft ? (selfAssessmentDraft as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
        ...(meetingDetails !== undefined
          ? { meetingDetails: meetingDetails ? (meetingDetails as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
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
        ...(selfAssessmentDraft !== undefined
          ? { selfAssessmentDraft: selfAssessmentDraft ? (selfAssessmentDraft as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
        ...(meetingDetails !== undefined
          ? { meetingDetails: meetingDetails ? (meetingDetails as Prisma.InputJsonValue) : Prisma.JsonNull }
          : {}),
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
  "/records/:id/meeting",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { meetingStatus, teamsMeetingUrl, scheduledAt, completedAt, report, actorName } = req.body as MeetingDetailsJson & {
      actorName?: string;
    };

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const assessments = asArray<AssessmentJson>(existing.assessments);
    if (!assessments.some((a) => a.stageRole === "EMPLOYEE")) {
      throw new ApiError(400, "Employee must submit their self-assessment before scheduling or recording a discussion meeting.");
    }

    const now = new Date().toISOString();
    const prev = (existing.meetingDetails as MeetingDetailsJson | null) ?? {};
    const nextMeeting: MeetingDetailsJson = {
      ...prev,
      ...(meetingStatus !== undefined ? { meetingStatus } : {}),
      ...(teamsMeetingUrl !== undefined ? { teamsMeetingUrl } : {}),
      ...(scheduledAt !== undefined ? { scheduledAt } : {}),
      ...(completedAt !== undefined ? { completedAt } : {}),
      ...(report !== undefined
        ? {
            report: {
              ...report,
              submittedBy: report.submittedBy || actorName || req.user?.email || "Reporting Manager",
              submittedAt: now,
            },
            meetingStatus: "REPORT_SUBMITTED",
          }
        : {}),
    };

    if (report !== undefined && !hasValidMeetingReport(nextMeeting)) {
      throw new ApiError(
        400,
        "Meeting report requires a valid source (TEAMS_TRANSCRIPT or MANUAL_MEETING_REPORT), transcript/discussion notes or attachment, and confirmation."
      );
    }

    const existingLogs = asArray<Record<string, unknown>>(existing.auditLogs);
    const logAction = report !== undefined ? "Discussion Meeting Report Submitted" : "Discussion Meeting Updated";

    const updated = await prisma.employeeAppraisalRecord.update({
      where: { id },
      data: {
        meetingDetails: nextMeeting as Prisma.InputJsonValue,
        auditLogs: [
          ...existingLogs,
          {
            id: `aud-${Date.now()}`,
            action: logAction,
            actorName: actorName || req.user?.email || "Reporting Manager",
            timestamp: now,
            details: nextMeeting.report?.source || nextMeeting.meetingStatus,
          },
        ] as Prisma.InputJsonValue,
      },
    });

    res.json({ success: true, data: updated });
  })
);

appraisalsRouter.post(
  "/records/:id/submit-step",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { stepOrder, stageRole, levelLabel, reviewerEmployeeId, reviewerName, overallRating, kraRatings, comments, evidenceNotes, selfAssessmentData } =
      req.body as Partial<AssessmentJson>;

    if (!stepOrder || !stageRole || !levelLabel || typeof overallRating !== "number" || overallRating < 1 || overallRating > 5) {
      throw new ApiError(400, "Valid stepOrder, stageRole, levelLabel, and overallRating (1-5) are required");
    }

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const workflowSteps = asArray<WorkflowStepJson>(existing.workflowSteps);
    const assessments = asArray<AssessmentJson>(existing.assessments);
    const activeStep = workflowSteps.find((s) => s.stepOrder === stepOrder && s.status === "ACTIVE");

    if (!activeStep || activeStep.stageRole !== stageRole) {
      throw new ApiError(409, "This appraisal step is not active or has already been submitted.");
    }

    if (stageRole === "MANAGER") {
      const hasSelf = assessments.some((a) => a.stageRole === "EMPLOYEE");
      if (!hasSelf) {
        throw new ApiError(400, "Employee must submit self-assessment before manager evaluation.");
      }
      if (isLevelOneManagerStep(activeStep) && !hasValidMeetingReport(existing.meetingDetails)) {
        throw new ApiError(
          400,
          "Reporting manager must attach a Teams transcript or discussion meeting report before submitting Level 1 Manager ratings."
        );
      }
    }

    const now = new Date().toISOString();
    const newAssessment: AssessmentJson = {
      id: `asmt-${Date.now()}`,
      appraisalRecordId: id,
      stepOrder,
      stageRole,
      levelLabel,
      reviewerEmployeeId,
      reviewerName: reviewerName || activeStep.reviewerName,
      overallRating,
      kraRatings: Array.isArray(kraRatings) ? kraRatings : [],
      comments: comments || "",
      evidenceNotes,
      selfAssessmentData,
      submittedAt: now,
    };

    const updatedSteps = workflowSteps.map((s) => {
      if (s.stepOrder === stepOrder) return { ...s, status: "SUBMITTED" as const, submittedAt: now };
      if (s.stepOrder === stepOrder + 1) return { ...s, status: "ACTIVE" as const };
      return s;
    });

    const nextActive = updatedSteps.find((s) => s.status === "ACTIVE");
    const existingLogs = asArray<Record<string, unknown>>(existing.auditLogs);

    const updated = await prisma.employeeAppraisalRecord.update({
      where: { id },
      data: {
        workflowSteps: updatedSteps as unknown as Prisma.InputJsonValue,
        assessments: [...assessments, newAssessment] as unknown as Prisma.InputJsonValue,
        status: getStatusForActiveStep(nextActive),
        ...(stageRole === "EMPLOYEE" ? { selfAssessmentDraft: Prisma.JsonNull } : {}),
        auditLogs: [
          ...existingLogs,
          {
            id: `aud-${Date.now()}`,
            action: `${levelLabel} Submitted`,
            actorName: newAssessment.reviewerName,
            timestamp: now,
          },
        ] as Prisma.InputJsonValue,
      },
    });

    res.json({ success: true, data: updated });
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
      meetingDetails,
      hrEvaluation,
      finalDecision,
      publishedAt,
      auditLogs,
    } = req.body;

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const nextAssessments = assessments !== undefined ? asArray<AssessmentJson>(assessments) : asArray<AssessmentJson>(existing.assessments);
    const nextMeeting = meetingDetails !== undefined ? meetingDetails : existing.meetingDetails;
    const hasLevel1ManagerAssessment = nextAssessments.some((a) => isLevelOneManagerStep(a));
    if (hasLevel1ManagerAssessment && !hasValidMeetingReport(nextMeeting)) {
      throw new ApiError(
        400,
        "Level 1 Manager rating cannot be saved without a verified discussion meeting report or Teams transcript."
      );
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
        ...(meetingDetails !== undefined
          ? {
              meetingDetails: meetingDetails
                ? (meetingDetails as Prisma.InputJsonValue)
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

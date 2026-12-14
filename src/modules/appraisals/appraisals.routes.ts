import { Router, Request, Response } from "express";
import {
  AppraisalCycleStatus,
  AppraisalWorkflowStatus,
  KraAssignmentStatus,
  KraTemplateScope,
  KraTemplateStatus,
  Prisma,
} from "@prisma/client";
import { prisma } from "../../config/prisma";
import { authenticate, requirePermission, requireRole } from "../../middleware/auth";
import { ApiError } from "../../utils/apiError";
import { recordAuditLog } from "../../utils/audit";
import { asyncHandler } from "../../utils/asyncHandler";
import {
  activateCycleSnapshot,
  asArray,
  AssessmentJson,
  getStatusForActiveStep,
  getSubordinateIdSet,
  hasValidMeetingReport,
  isAdminRole,
  isLevelOneManagerStep,
  KraItemJson,
  MeetingDetailsJson,
  notifyAdminRoles,
  notifyEmployeeIds,
  resolveCallerEmployee,
  sanitizeRecordForCaller,
  validateKraWeightage,
  WorkflowStepJson,
} from "./appraisals.service";

export const appraisalsRouter = Router();
appraisalsRouter.use(authenticate);

// --- CYCLES ---

appraisalsRouter.get(
  "/cycles",
  requirePermission("appraisal:read"),
  asyncHandler(async (_req: Request, res: Response) => {
    const cycles = await prisma.appraisalCycle.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.json({ success: true, data: cycles });
  })
);

appraisalsRouter.post(
  "/cycles",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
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

    let activationSummary: { initializedCount: number; missingKraEmployees: Array<{ id: string; employeeCode: string; name: string; departmentId: string }> } | null = null;
    if (cycle.status === "ACTIVE") {
      activationSummary = await activateCycleSnapshot(cycle.id, req.user?.email || "HR Admin");
    }

    await recordAuditLog({
      req,
      action: "Appraisal Cycle Created",
      module: "Appraisals",
      recordId: cycle.id,
      details: `Created cycle "${cycle.name}" (${cycle.status})`,
    });

    res.status(201).json({
      success: true,
      data: cycle,
      meta: activationSummary,
    });
  })
);

appraisalsRouter.patch(
  "/cycles/:id/status",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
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

    let activationSummary: { initializedCount: number; missingKraEmployees: Array<{ id: string; employeeCode: string; name: string; departmentId: string }> } | null = null;
    if (status === "ACTIVE") {
      activationSummary = await activateCycleSnapshot(cycle.id, req.user?.email || "HR Admin");
    }

    await recordAuditLog({
      req,
      action: "Appraisal Cycle Status Updated",
      module: "Appraisals",
      recordId: cycle.id,
      details: `Updated cycle "${cycle.name}" status to ${status}`,
    });

    res.json({ success: true, data: cycle, meta: activationSummary });
  })
);

// --- OVERVIEW & COVERAGE ---

appraisalsRouter.get(
  "/overview",
  requirePermission("appraisal:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);

    const activeCycle = cycleId
      ? await prisma.appraisalCycle.findUnique({ where: { id: cycleId } })
      : await prisma.appraisalCycle.findFirst({
          orderBy: { createdAt: "desc" },
          where: { status: "ACTIVE" },
        }) || (await prisma.appraisalCycle.findFirst({ orderBy: { createdAt: "desc" } }));

    const allEmployees = await prisma.employee.findMany({
      where: { status: "ACTIVE" },
      select: {
        id: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        departmentId: true,
        branchId: true,
        managerId: true,
        department: { select: { name: true } },
        designation: { select: { title: true } },
      },
    });

    let scopedEmployees = allEmployees;
    if (!isAdminRole(role)) {
      if (role === "MANAGER") {
        const subIds = await getSubordinateIdSet(callerEmp?.id);
        scopedEmployees = allEmployees.filter((e) => subIds.has(e.id));
      } else {
        scopedEmployees = callerEmp
          ? allEmployees.filter((e) => e.id === callerEmp.id)
          : [];
      }
    }

    const assignments = activeCycle
      ? await prisma.employeeKraAssignment.findMany({
          where: { cycleId: activeCycle.id },
        })
      : [];
    const records = activeCycle
      ? await prisma.employeeAppraisalRecord.findMany({
          where: { cycleId: activeCycle.id },
        })
      : [];

    const assignedSet = new Set<string>();
    for (const a of assignments) {
      if (asArray(a.items).length > 0) {
        assignedSet.add(a.employeeId);
      }
    }

    const missingKraEmployees = scopedEmployees
      .filter((e) => !assignedSet.has(e.id) && !assignedSet.has(e.employeeCode))
      .map((e) => ({
        id: e.id,
        employeeCode: e.employeeCode,
        name: `${e.firstName} ${e.lastName}`,
        departmentId: e.departmentId,
        departmentName: e.department?.name || "General",
        designationTitle: e.designation?.title || "Team Member",
      }));

    const deptCoverageMap = new Map<string, { departmentId: string; departmentName: string; total: number; assigned: number }>();
    for (const e of scopedEmployees) {
      const deptName = e.department?.name || "General";
      const cur = deptCoverageMap.get(e.departmentId) || {
        departmentId: e.departmentId,
        departmentName: deptName,
        total: 0,
        assigned: 0,
      };
      cur.total += 1;
      if (assignedSet.has(e.id) || assignedSet.has(e.employeeCode)) {
        cur.assigned += 1;
      }
      deptCoverageMap.set(e.departmentId, cur);
    }

    res.json({
      success: true,
      data: {
        cycleId: activeCycle?.id || null,
        totalEmployees: scopedEmployees.length,
        kraAssignedCount: scopedEmployees.length - missingKraEmployees.length,
        pendingAssignmentCount: missingKraEmployees.length,
        missingKraEmployees,
        departmentCoverage: Array.from(deptCoverageMap.values()),
        stageCounts: {
          selfPending: records.filter((r) => r.status === "SELF_ASSESSMENT_PENDING").length,
          managerPending: records.filter((r) => r.status === "MANAGER_REVIEW_PENDING" || r.status === "HIGHER_REVIEW_PENDING").length,
          hrPending: records.filter((r) => r.status === "HR_REVIEW_PENDING").length,
          managementPending: records.filter((r) => r.status === "MANAGEMENT_REVIEW_PENDING").length,
          approved: records.filter((r) => r.status === "APPROVED").length,
          published: records.filter((r) => r.status === "PUBLISHED").length,
        },
      },
    });
  })
);

// --- KRA TEMPLATES ---

appraisalsRouter.get(
  "/templates",
  requirePermission("appraisal:read"),
  asyncHandler(async (_req: Request, res: Response) => {
    const templates = await prisma.kraTemplate.findMany({
      orderBy: { updatedAt: "desc" },
    });
    res.json({ success: true, data: templates });
  })
);

appraisalsRouter.post(
  "/templates",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
  asyncHandler(async (req: Request, res: Response) => {
    const { name, description, scope, departmentId, designationId, status, items } = req.body as {
      name?: string;
      description?: string;
      scope?: KraTemplateScope;
      departmentId?: string | null;
      designationId?: string | null;
      status?: KraTemplateStatus;
      items?: KraItemJson[];
    };

    if (!name || !name.trim()) {
      throw new ApiError(400, "Template name is required");
    }

    const template = await prisma.kraTemplate.create({
      data: {
        name: name.trim(),
        description: description?.trim() || "",
        scope: scope || "DEPARTMENT",
        departmentId: departmentId || null,
        designationId: designationId || null,
        status: status || "ACTIVE",
        items: (Array.isArray(items) ? items : []) as unknown as Prisma.InputJsonValue,
        createdBy: req.user?.email || "HR Admin",
      },
    });

    await recordAuditLog({
      req,
      action: "KRA Template Created",
      module: "Appraisals",
      recordId: template.id,
      details: `Created KRA template "${template.name}" (${template.scope})`,
    });

    res.status(201).json({ success: true, data: template });
  })
);

appraisalsRouter.patch(
  "/templates/:id",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { name, description, scope, departmentId, designationId, status, items } = req.body as {
      name?: string;
      description?: string;
      scope?: KraTemplateScope;
      departmentId?: string | null;
      designationId?: string | null;
      status?: KraTemplateStatus;
      items?: KraItemJson[];
    };

    const existing = await prisma.kraTemplate.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "KRA template not found");
    }

    const updated = await prisma.kraTemplate.update({
      where: { id },
      data: {
        ...(name !== undefined ? { name: name.trim() } : {}),
        ...(description !== undefined ? { description: description.trim() } : {}),
        ...(scope !== undefined ? { scope } : {}),
        ...(departmentId !== undefined ? { departmentId } : {}),
        ...(designationId !== undefined ? { designationId } : {}),
        ...(status !== undefined ? { status } : {}),
        ...(items !== undefined ? { items: items as unknown as Prisma.InputJsonValue } : {}),
      },
    });

    await recordAuditLog({
      req,
      action: "KRA Template Updated",
      module: "Appraisals",
      recordId: id,
      details: `Updated KRA template "${updated.name}" (status: ${updated.status})`,
    });

    res.json({ success: true, data: updated });
  })
);

appraisalsRouter.post(
  "/templates/:id/duplicate",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const source = await prisma.kraTemplate.findUnique({ where: { id } });
    if (!source) {
      throw new ApiError(404, "Source KRA template not found");
    }

    const copy = await prisma.kraTemplate.create({
      data: {
        name: `${source.name} (Copy)`,
        description: source.description,
        scope: source.scope,
        departmentId: source.departmentId,
        designationId: source.designationId,
        status: "DRAFT",
        items: source.items as Prisma.InputJsonValue,
        createdBy: req.user?.email || "HR Admin",
      },
    });

    res.status(201).json({ success: true, data: copy });
  })
);

appraisalsRouter.delete(
  "/templates/:id",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await prisma.kraTemplate.delete({ where: { id } });
    await recordAuditLog({
      req,
      action: "KRA Template Deleted",
      module: "Appraisals",
      recordId: id,
      details: `Deleted KRA template ${id}`,
    });
    res.json({ success: true, data: { deleted: true } });
  })
);

// --- KRA ASSIGNMENTS ---

appraisalsRouter.get(
  "/kra-assignments",
  requirePermission("appraisal:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);

    const assignments = await prisma.employeeKraAssignment.findMany({
      where: cycleId ? { cycleId } : undefined,
    });

    if (isAdminRole(role)) {
      res.json({ success: true, data: assignments });
      return;
    }

    const subordinateIds =
      role === "MANAGER" ? await getSubordinateIdSet(callerEmp?.id) : new Set<string>();

    const scoped = assignments.filter((a) => {
      const isSelf =
        Boolean(callerEmp) &&
        (a.employeeId === callerEmp!.id || a.employeeId === callerEmp!.employeeCode);
      if (isSelf) return true;
      return role === "MANAGER" && subordinateIds.has(a.employeeId);
    });

    res.json({ success: true, data: scoped });
  })
);

appraisalsRouter.put(
  "/kra-assignments",
  requirePermission("appraisal:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, cycleId, items, status, templateId, effectiveFrom, effectiveTo } = req.body as {
      employeeId?: string;
      cycleId?: string;
      items?: KraItemJson[];
      status?: KraAssignmentStatus;
      templateId?: string | null;
      effectiveFrom?: string | null;
      effectiveTo?: string | null;
    };
    if (!employeeId || !cycleId) {
      throw new ApiError(400, "employeeId and cycleId are required");
    }

    const role = req.user!.role;
    if (!isAdminRole(role)) {
      const callerEmp = await resolveCallerEmployee(req.user);
      const isSelf =
        Boolean(callerEmp) &&
        (employeeId === callerEmp!.id || employeeId === callerEmp!.employeeCode);
      if (isSelf) {
        throw new ApiError(403, "You cannot assign or edit your own KRAs/KPIs.");
      }
      const subordinateIds = await getSubordinateIdSet(callerEmp?.id);
      if (!subordinateIds.has(employeeId)) {
        throw new ApiError(403, "Managers can only assign KRAs to employees in their reporting hierarchy.");
      }
    }

    const existing = await prisma.employeeKraAssignment.findUnique({
      where: { employeeId_cycleId: { employeeId, cycleId } },
    });

    if (
      existing &&
      (existing.status === "LOCKED" || existing.status === "ACKNOWLEDGED") &&
      !isAdminRole(role)
    ) {
      throw new ApiError(
        409,
        "This KRA assignment is acknowledged/locked. Create an authorized revision instead of overwriting."
      );
    }

    const itemList = Array.isArray(items) ? items : [];
    const targetStatus: KraAssignmentStatus = status || (existing?.status ?? "DRAFT");
    if (targetStatus === "PUBLISHED" || targetStatus === "LOCKED") {
      const totalWeight = validateKraWeightage(itemList);
      if (Math.abs(totalWeight - 100) > 0.01) {
        throw new ApiError(400, `KRA weightages must total 100% before publishing (currently ${totalWeight}%).`);
      }
    }

    const assignment = await prisma.employeeKraAssignment.upsert({
      where: { employeeId_cycleId: { employeeId, cycleId } },
      update: {
        items: itemList as unknown as Prisma.InputJsonValue,
        status: targetStatus,
        ...(templateId !== undefined ? { templateId } : {}),
        ...(effectiveFrom !== undefined ? { effectiveFrom } : {}),
        ...(effectiveTo !== undefined ? { effectiveTo } : {}),
      },
      create: {
        employeeId,
        cycleId,
        items: itemList as unknown as Prisma.InputJsonValue,
        status: targetStatus,
        templateId: templateId ?? null,
        effectiveFrom: effectiveFrom ?? null,
        effectiveTo: effectiveTo ?? null,
      },
    });

    if (targetStatus === "PUBLISHED") {
      await notifyEmployeeIds({
        employeeIds: [employeeId],
        title: "New KRA / KPI Objectives Assigned",
        message: "Your reporting manager has published your KRA/KPI objectives. Please review and acknowledge them in Performance Management.",
        sendEmail: true,
      });
    }

    await recordAuditLog({
      req,
      action: `Employee KRA Assignment ${targetStatus}`,
      module: "Appraisals",
      recordId: assignment.id,
      details: `Saved KRA assignment v${assignment.version} (${targetStatus}) for ${employeeId} in cycle ${cycleId}`,
    });

    res.json({ success: true, data: assignment });
  })
);

appraisalsRouter.post(
  "/kra-assignments/revise",
  requirePermission("appraisal:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, cycleId, items, reason, effectiveFrom, effectiveTo, publish } = req.body as {
      employeeId?: string;
      cycleId?: string;
      items?: KraItemJson[];
      reason?: string;
      effectiveFrom?: string;
      effectiveTo?: string;
      publish?: boolean;
    };

    if (!employeeId || !cycleId || !Array.isArray(items)) {
      throw new ApiError(400, "employeeId, cycleId, and items are required");
    }

    const role = req.user!.role;
    if (!isAdminRole(role)) {
      const callerEmp = await resolveCallerEmployee(req.user);
      const subordinateIds = await getSubordinateIdSet(callerEmp?.id);
      if (!subordinateIds.has(employeeId)) {
        throw new ApiError(403, "Managers can only revise KRAs for employees in their reporting hierarchy.");
      }
    }

    const existing = await prisma.employeeKraAssignment.findUnique({
      where: { employeeId_cycleId: { employeeId, cycleId } },
    });
    if (!existing) {
      throw new ApiError(404, "Existing KRA assignment not found to revise.");
    }

    const nextStatus: KraAssignmentStatus = publish ? "PUBLISHED" : "DRAFT";
    if (nextStatus === "PUBLISHED") {
      const totalWeight = validateKraWeightage(items);
      if (Math.abs(totalWeight - 100) > 0.01) {
        throw new ApiError(400, `Revised KRA weightages must total 100% to publish (currently ${totalWeight}%).`);
      }
    }

    const prevHistory = asArray<Record<string, unknown>>(existing.history);
    const snapshot = {
      version: existing.version,
      status: existing.status,
      items: existing.items,
      effectiveFrom: existing.effectiveFrom,
      effectiveTo: existing.effectiveTo,
      acknowledgedAt: existing.acknowledgedAt,
      archivedAt: new Date().toISOString(),
      reason: reason?.trim() || "Revised assignment",
      revisedBy: req.user?.email || "Admin",
    };

    const revised = await prisma.employeeKraAssignment.update({
      where: { id: existing.id },
      data: {
        version: existing.version + 1,
        status: nextStatus,
        items: items as unknown as Prisma.InputJsonValue,
        effectiveFrom: effectiveFrom ?? existing.effectiveFrom,
        effectiveTo: effectiveTo ?? existing.effectiveTo,
        acknowledgedAt: null,
        clarificationNote: null,
        history: [...prevHistory, snapshot] as Prisma.InputJsonValue,
      },
    });

    if (nextStatus === "PUBLISHED") {
      await notifyEmployeeIds({
        employeeIds: [employeeId],
        title: `KRA Objectives Revised (v${revised.version})`,
        message: `Your KRA/KPI objectives have been revised (${reason?.trim() || "updated targets"}). Please review and acknowledge v${revised.version}.`,
        sendEmail: true,
      });
    }

    await recordAuditLog({
      req,
      action: "Employee KRA Assignment Revised",
      module: "Appraisals",
      recordId: revised.id,
      details: `Revised KRA assignment to v${revised.version} for ${employeeId}. Reason: ${reason?.trim() || "N/A"}`,
    });

    res.json({ success: true, data: revised });
  })
);

appraisalsRouter.post(
  "/kra-assignments/acknowledge",
  requirePermission("appraisal:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const { cycleId } = req.body as { cycleId?: string };
    if (!cycleId) {
      throw new ApiError(400, "cycleId is required");
    }

    const callerEmp = await resolveCallerEmployee(req.user);
    if (!callerEmp) {
      throw new ApiError(403, "Employee profile not linked to your account.");
    }

    const assignment = await prisma.employeeKraAssignment.findFirst({
      where: {
        cycleId,
        OR: [{ employeeId: callerEmp.id }, { employeeId: callerEmp.employeeCode }],
      },
    });
    if (!assignment) {
      throw new ApiError(404, "KRA assignment not found for this cycle.");
    }

    const now = new Date().toISOString();
    const updated = await prisma.employeeKraAssignment.update({
      where: { id: assignment.id },
      data: {
        status: "LOCKED",
        acknowledgedAt: now,
      },
    });

    await recordAuditLog({
      req,
      action: "Employee KRA Assignment Acknowledged",
      module: "Appraisals",
      recordId: updated.id,
      details: `${callerEmp.employeeCode} acknowledged KRA assignment v${updated.version}`,
    });

    res.json({ success: true, data: updated });
  })
);

appraisalsRouter.post(
  "/kra-assignments/clarify",
  requirePermission("appraisal:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const { cycleId, note } = req.body as { cycleId?: string; note?: string };
    if (!cycleId || !note || !note.trim()) {
      throw new ApiError(400, "cycleId and clarification note are required");
    }

    const callerEmp = await resolveCallerEmployee(req.user);
    if (!callerEmp) {
      throw new ApiError(403, "Employee profile not linked to your account.");
    }

    const assignment = await prisma.employeeKraAssignment.findFirst({
      where: {
        cycleId,
        OR: [{ employeeId: callerEmp.id }, { employeeId: callerEmp.employeeCode }],
      },
    });
    if (!assignment) {
      throw new ApiError(404, "KRA assignment not found for this cycle.");
    }

    const updated = await prisma.employeeKraAssignment.update({
      where: { id: assignment.id },
      data: { clarificationNote: note.trim() },
    });

    if (callerEmp.managerId) {
      await notifyEmployeeIds({
        employeeIds: [callerEmp.managerId],
        title: `KRA Clarification Requested (${callerEmp.firstName} ${callerEmp.lastName})`,
        message: `${callerEmp.firstName} ${callerEmp.lastName} requested clarification on KRA v${assignment.version}: "${note.trim()}"`,
        sendEmail: true,
      });
    }
    await notifyAdminRoles({
      roles: ["HR_ADMIN", "SUPER_ADMIN"],
      title: `KRA Clarification Requested (${callerEmp.employeeCode})`,
      message: `${callerEmp.firstName} ${callerEmp.lastName} raised a KRA clarification: "${note.trim()}"`,
    });

    res.json({ success: true, data: updated });
  })
);

// --- EMPLOYEE APPRAISAL RECORDS ---

appraisalsRouter.get(
  "/records",
  requirePermission("appraisal:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const cycleId = typeof req.query.cycleId === "string" ? req.query.cycleId : undefined;
    const employeeId = typeof req.query.employeeId === "string" ? req.query.employeeId : undefined;
    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);

    const records = await prisma.employeeAppraisalRecord.findMany({
      where: {
        ...(cycleId ? { cycleId } : {}),
        ...(employeeId ? { employeeId } : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    if (isAdminRole(role)) {
      res.json({ success: true, data: records });
      return;
    }

    const subordinateIds =
      role === "MANAGER" ? await getSubordinateIdSet(callerEmp?.id) : new Set<string>();

    const scoped = records
      .filter((rec) => {
        const isSelf =
          Boolean(callerEmp) &&
          (rec.employeeId === callerEmp!.id || rec.employeeId === callerEmp!.employeeCode);
        if (isSelf) return true;
        if (role !== "MANAGER") return false;
        if (subordinateIds.has(rec.employeeId)) return true;
        const steps = asArray<WorkflowStepJson>(rec.workflowSteps);
        return Boolean(
          callerEmp &&
            steps.some(
              (s) =>
                s.stageRole === "MANAGER" &&
                (s.reviewerEmployeeId === callerEmp.id ||
                  s.reviewerEmployeeId === callerEmp.employeeCode)
            )
        );
      })
      .map((rec) => sanitizeRecordForCaller(rec, role, callerEmp));

    res.json({ success: true, data: scoped });
  })
);

appraisalsRouter.post(
  "/records",
  requireRole("SUPER_ADMIN", "HR_ADMIN"),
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
  requirePermission("appraisal:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { meetingStatus, teamsMeetingUrl, scheduledAt, completedAt, report, actorName } = req.body as MeetingDetailsJson & {
      actorName?: string;
    };

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);
    if (!isAdminRole(role)) {
      const isSelf =
        Boolean(callerEmp) &&
        (existing.employeeId === callerEmp!.id || existing.employeeId === callerEmp!.employeeCode);
      if (isSelf) {
        throw new ApiError(403, "Employees cannot submit manager discussion meeting reports.");
      }
      const subordinateIds = await getSubordinateIdSet(callerEmp?.id);
      const workflowSteps = asArray<WorkflowStepJson>(existing.workflowSteps);
      const isAssignedReviewer =
        Boolean(callerEmp) &&
        workflowSteps.some(
          (s) =>
            s.stageRole === "MANAGER" &&
            (s.reviewerEmployeeId === callerEmp!.id || s.reviewerEmployeeId === callerEmp!.employeeCode)
        );
      if (!subordinateIds.has(existing.employeeId) && !isAssignedReviewer) {
        throw new ApiError(403, "You are not authorized to update discussion details for this employee.");
      }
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

    await recordAuditLog({
      req,
      action: logAction,
      module: "Appraisals",
      recordId: id,
      details: `${logAction} for ${existing.employeeName}`,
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

    const existing = await prisma.employeeAppraisalRecord.findUnique({
      where: { id },
      include: { cycle: { select: { status: true, name: true } } },
    });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    if (existing.cycle.status !== "ACTIVE") {
      throw new ApiError(400, `Appraisal cycle "${existing.cycle.name}" is ${existing.cycle.status}. Submissions are only allowed while ACTIVE.`);
    }

    const workflowSteps = asArray<WorkflowStepJson>(existing.workflowSteps);
    const assessments = asArray<AssessmentJson>(existing.assessments);
    const activeStep = workflowSteps.find((s) => s.stepOrder === stepOrder && s.status === "ACTIVE");

    if (!activeStep || activeStep.stageRole !== stageRole) {
      throw new ApiError(409, "This appraisal step is not active or has already been submitted.");
    }

    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);

    if (stageRole === "EMPLOYEE") {
      const isSelf =
        Boolean(callerEmp) &&
        (existing.employeeId === callerEmp!.id || existing.employeeId === callerEmp!.employeeCode);
      if (!isSelf) {
        throw new ApiError(403, "Only the employee can submit their own self-assessment.");
      }
    } else if (stageRole === "MANAGER") {
      if (role !== "MANAGER" && role !== "SUPER_ADMIN") {
        throw new ApiError(403, "Only an assigned Manager or Super Admin can submit manager assessments.");
      }
      const isSelf =
        Boolean(callerEmp) &&
        (existing.employeeId === callerEmp!.id || existing.employeeId === callerEmp!.employeeCode);
      if (isSelf) {
        throw new ApiError(403, "Managers cannot rate their own appraisal.");
      }
      if (role === "MANAGER") {
        const matchesAssigned =
          Boolean(callerEmp) &&
          (activeStep.reviewerEmployeeId === callerEmp!.id ||
            activeStep.reviewerEmployeeId === callerEmp!.employeeCode);
        const subordinateIds = await getSubordinateIdSet(callerEmp?.id);
        if (!matchesAssigned && !subordinateIds.has(existing.employeeId)) {
          throw new ApiError(403, "You are not the assigned reviewer for this appraisal step.");
        }
      }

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
    } else if (stageRole === "HR") {
      if (!isAdminRole(role)) {
        throw new ApiError(403, "Only HR Admin or Super Admin can submit HR evaluations.");
      }
    } else if (stageRole === "MANAGEMENT") {
      if (role !== "SUPER_ADMIN") {
        throw new ApiError(403, "Only Executive Management (Super Admin) can submit final management approvals.");
      }
    }

    const now = new Date().toISOString();
    const newAssessment: AssessmentJson = {
      id: `asmt-${Date.now()}`,
      appraisalRecordId: id,
      stepOrder,
      stageRole,
      levelLabel,
      reviewerEmployeeId: reviewerEmployeeId || callerEmp?.id,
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

    await recordAuditLog({
      req,
      action: `${levelLabel} Submitted`,
      module: "Appraisals",
      recordId: id,
      details: `${newAssessment.reviewerName} submitted ${levelLabel} for ${existing.employeeName}`,
    });

    if (nextActive?.stageRole === "MANAGER" && nextActive.reviewerEmployeeId) {
      await notifyEmployeeIds({
        employeeIds: [nextActive.reviewerEmployeeId],
        title: `Appraisal Review Pending: ${existing.employeeName}`,
        message: `${levelLabel} is complete. Please complete ${nextActive.levelLabel} for ${existing.employeeName}.`,
        sendEmail: true,
      });
    } else if (nextActive?.stageRole === "HR") {
      await notifyAdminRoles({
        roles: ["HR_ADMIN", "SUPER_ADMIN"],
        title: `HR Evaluation Pending: ${existing.employeeName}`,
        message: `Manager reviews are complete for ${existing.employeeName}. HR evaluation is now active.`,
      });
    } else if (nextActive?.stageRole === "MANAGEMENT") {
      await notifyAdminRoles({
        roles: ["SUPER_ADMIN"],
        title: `Management Final Review Pending: ${existing.employeeName}`,
        message: `HR evaluation is complete for ${existing.employeeName}. Final management approval is pending.`,
      });
    }

    res.json({ success: true, data: sanitizeRecordForCaller(updated, role, callerEmp) });
  })
);

appraisalsRouter.post(
  "/records/:id/reopen",
  requirePermission("appraisal:reopen"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { reason, targetStepOrder } = req.body as {
      reason?: string;
      targetStepOrder?: number;
    };

    if (!reason || reason.trim().length < 5) {
      throw new ApiError(400, "An authorized reason (at least 5 characters) is required to reopen an assessment.");
    }

    const existing = await prisma.employeeAppraisalRecord.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Appraisal record not found");
    }

    const stepOrderToReopen = targetStepOrder ?? 1;
    const workflowSteps = asArray<WorkflowStepJson>(existing.workflowSteps);
    const targetStep = workflowSteps.find((s) => s.stepOrder === stepOrderToReopen);
    if (!targetStep) {
      throw new ApiError(400, "Target workflow step not found.");
    }

    const assessments = asArray<AssessmentJson>(existing.assessments);
    const existingSelf = assessments.find((a) => a.stageRole === "EMPLOYEE");

    const updatedSteps = workflowSteps.map((s) => {
      if (s.stepOrder < stepOrderToReopen) return s;
      if (s.stepOrder === stepOrderToReopen) {
        return { ...s, status: "ACTIVE" as const, submittedAt: undefined };
      }
      return { ...s, status: "PENDING" as const, submittedAt: undefined };
    });

    const filteredAssessments = assessments.filter((a) => a.stepOrder < stepOrderToReopen);
    const now = new Date().toISOString();
    const actorName = req.user?.email || "HR Admin";
    const existingLogs = asArray<Record<string, unknown>>(existing.auditLogs);

    const updated = await prisma.employeeAppraisalRecord.update({
      where: { id },
      data: {
        status: getStatusForActiveStep({ ...targetStep, status: "ACTIVE" }),
        workflowSteps: updatedSteps as unknown as Prisma.InputJsonValue,
        assessments: filteredAssessments as unknown as Prisma.InputJsonValue,
        ...(stepOrderToReopen === 1 && existingSelf?.selfAssessmentData
          ? { selfAssessmentDraft: existingSelf.selfAssessmentData as Prisma.InputJsonValue }
          : {}),
        ...(stepOrderToReopen <= workflowSteps.find((s) => s.stageRole === "HR")?.stepOrder!
          ? { hrEvaluation: Prisma.JsonNull }
          : {}),
        finalDecision: Prisma.JsonNull,
        publishedAt: null,
        auditLogs: [
          ...existingLogs,
          {
            id: `aud-${Date.now()}`,
            action: `Reopened (${targetStep.levelLabel})`,
            actorName,
            timestamp: now,
            details: reason.trim(),
          },
        ] as Prisma.InputJsonValue,
      },
    });

    await recordAuditLog({
      req,
      action: "Appraisal Reopened",
      module: "Appraisals",
      recordId: id,
      details: `Reopened step ${stepOrderToReopen} (${targetStep.levelLabel}) for ${existing.employeeName}. Reason: ${reason.trim()}`,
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

    const role = req.user!.role;
    const callerEmp = await resolveCallerEmployee(req.user);
    const isSelf =
      Boolean(callerEmp) &&
      (existing.employeeId === callerEmp!.id || existing.employeeId === callerEmp!.employeeCode);

    const touchesOnlyDraft =
      selfAssessmentDraft !== undefined &&
      status === undefined &&
      workflowSteps === undefined &&
      assessments === undefined &&
      meetingDetails === undefined &&
      hrEvaluation === undefined &&
      finalDecision === undefined &&
      publishedAt === undefined;

    if (touchesOnlyDraft) {
      if (!isSelf) {
        throw new ApiError(403, "Only the employee can save their own self-assessment draft.");
      }
      if (existing.status !== "SELF_ASSESSMENT_PENDING") {
        throw new ApiError(409, "Self-assessment draft can only be saved while pending self-assessment.");
      }
    } else {
      if (!isAdminRole(role)) {
        throw new ApiError(403, "Insufficient permissions to modify appraisal workflow state directly.");
      }
      if (assessments !== undefined && role !== "SUPER_ADMIN") {
        throw new ApiError(403, "HR Admin cannot overwrite submitted employee or manager assessments.");
      }
      if (finalDecision !== undefined && role !== "SUPER_ADMIN") {
        throw new ApiError(403, "Only Executive Management (Super Admin) can submit or modify final management decisions.");
      }
      if (hrEvaluation !== undefined && existing.status !== "HR_REVIEW_PENDING" && role !== "SUPER_ADMIN") {
        throw new ApiError(409, "HR evaluation can only be submitted during HR Review Pending stage.");
      }
      if (status === "PUBLISHED" && existing.status !== "APPROVED" && role !== "SUPER_ADMIN") {
        throw new ApiError(409, "Only approved appraisals can be published.");
      }
    }

    const nextAssessments =
      assessments !== undefined ? asArray<AssessmentJson>(assessments) : asArray<AssessmentJson>(existing.assessments);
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

    if (!touchesOnlyDraft) {
      if (status === "PUBLISHED") {
        await notifyEmployeeIds({
          employeeIds: [existing.employeeId],
          title: "Final Performance Appraisal Published",
          message: "Your final appraisal report has been approved and published. You can now view it in Performance Management.",
          sendEmail: true,
        });
      }

      await recordAuditLog({
        req,
        action:
          status === "PUBLISHED"
            ? "Appraisal Published"
            : finalDecision !== undefined
            ? "Final Management Decision Saved"
            : hrEvaluation !== undefined
            ? "HR Evaluation Saved"
            : "Appraisal Record Updated",
        module: "Appraisals",
        recordId: id,
        details: `Updated appraisal record for ${existing.employeeName} (status: ${updated.status})`,
      });
    }

    res.json({ success: true, data: updated });
  })
);

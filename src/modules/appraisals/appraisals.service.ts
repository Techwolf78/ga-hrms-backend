import { AppraisalWorkflowStatus, Prisma, UserRole } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { deliverEmail } from "../../utils/email";
import { JwtPayload } from "../../utils/jwt";

export interface WorkflowStepJson {
  stepOrder: number;
  stageRole: "EMPLOYEE" | "MANAGER" | "HR" | "MANAGEMENT";
  levelLabel: string;
  reviewerEmployeeId?: string;
  reviewerName: string;
  status: "PENDING" | "ACTIVE" | "SUBMITTED" | "SKIPPED" | "RETURNED";
  submittedAt?: string;
}

export interface AssessmentJson {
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

export interface MeetingReportJson {
  source?: "TEAMS_TRANSCRIPT" | "MANUAL_MEETING_REPORT";
  notesOrTranscript?: string;
  fileName?: string;
  fileDataUrl?: string;
  discussedAt?: string;
  confirmed?: boolean;
  submittedBy?: string;
  submittedAt?: string;
}

export interface MeetingDetailsJson {
  meetingStatus?: "NOT_SCHEDULED" | "SCHEDULED" | "COMPLETED" | "REPORT_SUBMITTED";
  teamsMeetingUrl?: string;
  scheduledAt?: string;
  completedAt?: string;
  report?: MeetingReportJson;
}

export function asArray<T>(val: Prisma.JsonValue | unknown): T[] {
  return Array.isArray(val) ? (val as T[]) : [];
}

export function isLevelOneManagerStep(step: {
  stageRole?: string;
  levelLabel?: string;
  stepOrder?: number;
}): boolean {
  return (
    step.stageRole === "MANAGER" &&
    (step.levelLabel === "Level 1 Manager" || step.stepOrder === 2)
  );
}

export function hasValidMeetingReport(meetingDetails: unknown): boolean {
  if (!meetingDetails || typeof meetingDetails !== "object") return false;
  const md = meetingDetails as MeetingDetailsJson;
  const report = md.report;
  if (!report || report.confirmed !== true) return false;
  if (
    report.source !== "TEAMS_TRANSCRIPT" &&
    report.source !== "MANUAL_MEETING_REPORT"
  ) {
    return false;
  }
  const hasNotes =
    typeof report.notesOrTranscript === "string" &&
    report.notesOrTranscript.trim().length > 0;
  const hasFile =
    typeof report.fileName === "string" && report.fileName.trim().length > 0;
  return hasNotes || hasFile;
}

export function getStatusForActiveStep(
  step?: WorkflowStepJson
): AppraisalWorkflowStatus {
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

export function isAdminRole(role: UserRole): boolean {
  return role === "SUPER_ADMIN" || role === "HR_ADMIN";
}

export async function resolveCallerEmployee(user?: JwtPayload) {
  if (!user) return null;
  if (user.employeeId) {
    const byId = await prisma.employee.findFirst({
      where: {
        OR: [{ id: user.employeeId }, { employeeCode: user.employeeId }],
      },
      select: { id: true, employeeCode: true, firstName: true, lastName: true, departmentId: true, managerId: true },
    });
    if (byId) return byId;
  }
  return prisma.employee.findUnique({
    where: { email: user.email },
    select: { id: true, employeeCode: true, firstName: true, lastName: true, departmentId: true, managerId: true },
  });
}

/**
 * Returns all direct and indirect subordinate Employee IDs (and employeeCodes)
 * under the given manager employee ID, with cycle protection.
 */
export async function getSubordinateIdSet(
  managerEmployeeId: string | null | undefined
): Promise<Set<string>> {
  const result = new Set<string>();
  if (!managerEmployeeId) return result;

  const [all, headedDepts] = await Promise.all([
    prisma.employee.findMany({
      select: { id: true, employeeCode: true, managerId: true, departmentId: true },
    }),
    prisma.department.findMany({
      select: { id: true, headEmployeeId: true },
    }),
  ]);

  const managerIdsToExpand = [managerEmployeeId];
  const managerRecord = all.find(
    (e) => e.id === managerEmployeeId || e.employeeCode === managerEmployeeId
  );
  if (managerRecord) {
    managerIdsToExpand.push(managerRecord.id, managerRecord.employeeCode);
  }

  const visited = new Set<string>(managerIdsToExpand);
  const queue = [...managerIdsToExpand];

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const emp of all) {
      if (emp.managerId === current && !visited.has(emp.id)) {
        visited.add(emp.id);
        result.add(emp.id);
        result.add(emp.employeeCode);
        queue.push(emp.id, emp.employeeCode);
      }
    }
  }

  // If this manager is a Department Head, also include members of their headed department (excluding self)
  const headedDeptIds = new Set(
    headedDepts
      .filter((d) => d.headEmployeeId && managerIdsToExpand.includes(d.headEmployeeId))
      .map((d) => d.id)
  );
  if (headedDeptIds.size > 0) {
    for (const emp of all) {
      if (headedDeptIds.has(emp.departmentId) && !visited.has(emp.id)) {
        result.add(emp.id);
        result.add(emp.employeeCode);
      }
    }
  }

  return result;
}

export async function matchesEmployeeIdentity(
  employeeIdentifier: string,
  callerEmp: { id: string; employeeCode: string } | null
): Promise<boolean> {
  if (!callerEmp) return false;
  return (
    employeeIdentifier === callerEmp.id ||
    employeeIdentifier === callerEmp.employeeCode
  );
}

/**
 * Enforces confidentiality rules on appraisal records:
 * - Employee cannot see intermediate manager/HR/management ratings, HR evaluation,
 *   discussion report notes, or final decisions until status === "PUBLISHED".
 * - Managers reviewing subordinates cannot see HR evaluation or Management final decision
 *   until status === "PUBLISHED".
 */
export function sanitizeRecordForCaller<
  T extends {
    employeeId: string;
    status: AppraisalWorkflowStatus;
    assessments: Prisma.JsonValue;
    meetingDetails: Prisma.JsonValue | null;
    hrEvaluation: Prisma.JsonValue | null;
    finalDecision: Prisma.JsonValue | null;
    auditLogs: Prisma.JsonValue;
  }
>(
  record: T,
  role: UserRole,
  callerEmp: { id: string; employeeCode: string } | null
): T {
  if (role === "SUPER_ADMIN" || role === "HR_ADMIN") {
    return record;
  }

  const isSelf =
    Boolean(callerEmp) &&
    (record.employeeId === callerEmp!.id ||
      record.employeeId === callerEmp!.employeeCode);

  if (isSelf) {
    if (record.status === "PUBLISHED") {
      return record;
    }

    const assessments = asArray<AssessmentJson>(record.assessments).filter(
      (a) => a.stageRole === "EMPLOYEE"
    );
    const md = record.meetingDetails as MeetingDetailsJson | null;
    const sanitizedMeeting = md
      ? {
          meetingStatus: md.meetingStatus,
          teamsMeetingUrl: md.teamsMeetingUrl,
          scheduledAt: md.scheduledAt,
          completedAt: md.completedAt,
        }
      : null;

    return {
      ...record,
      assessments: assessments as unknown as Prisma.JsonValue,
      meetingDetails: sanitizedMeeting as unknown as Prisma.JsonValue | null,
      hrEvaluation: null,
      finalDecision: null,
    };
  }

  // Subordinate record viewed by Manager
  if (record.status === "PUBLISHED") {
    return record;
  }

  const assessments = asArray<AssessmentJson>(record.assessments).filter(
    (a) => a.stageRole === "EMPLOYEE" || a.stageRole === "MANAGER"
  );

  return {
    ...record,
    assessments: assessments as unknown as Prisma.JsonValue,
    hrEvaluation: null,
    finalDecision: null,
  };
}

/**
 * Builds dynamic multi-level reporting workflow steps on the server:
 * Employee -> Level 1..N Manager -> HR Evaluation -> Final Management.
 */
export function buildWorkflowStepsFromMap(
  employee: { id: string; employeeCode: string; firstName: string; lastName: string; managerId: string | null },
  allEmployees: Array<{ id: string; employeeCode: string; firstName: string; lastName: string; managerId: string | null }>,
  activateImmediately: boolean
): WorkflowStepJson[] {
  const steps: WorkflowStepJson[] = [
    {
      stepOrder: 1,
      stageRole: "EMPLOYEE",
      levelLabel: "Self-Assessment",
      reviewerEmployeeId: employee.id,
      reviewerName: `${employee.firstName} ${employee.lastName}`,
      status: activateImmediately ? "ACTIVE" : "PENDING",
    },
  ];

  const visited = new Set<string>([employee.id, employee.employeeCode]);
  let currentManagerId = employee.managerId;
  let level = 1;

  while (currentManagerId && !visited.has(currentManagerId)) {
    const manager = allEmployees.find(
      (e) => e.id === currentManagerId || e.employeeCode === currentManagerId
    );
    if (!manager) break;
    visited.add(manager.id);
    visited.add(manager.employeeCode);

    steps.push({
      stepOrder: steps.length + 1,
      stageRole: "MANAGER",
      levelLabel: `Level ${level} Manager`,
      reviewerEmployeeId: manager.id,
      reviewerName: `${manager.firstName} ${manager.lastName}`,
      status: "PENDING",
    });

    currentManagerId = manager.managerId;
    level += 1;
  }

  steps.push({
    stepOrder: steps.length + 1,
    stageRole: "HR",
    levelLabel: "HR Evaluation",
    reviewerName: "HR People Operations",
    status: "PENDING",
  });

  steps.push({
    stepOrder: steps.length + 1,
    stageRole: "MANAGEMENT",
    levelLabel: "Final Management",
    reviewerName: "Executive Management",
    status: "PENDING",
  });

  return steps;
}

export interface KraItemJson {
  id: string;
  kraTitle: string;
  kpiDescription: string;
  targetMetric: string;
  weightage: number;
  assignedByEmployeeId?: string;
  assignedDate?: string;
}

export function validateKraWeightage(items: KraItemJson[]): number {
  const total = items.reduce((sum, item) => sum + Number(item.weightage || 0), 0);
  return Math.round(total * 100) / 100;
}

export async function notifyEmployeeIds(params: {
  employeeIds: string[];
  title: string;
  message: string;
  type?: string;
  link?: string;
  sendEmail?: boolean;
}): Promise<void> {
  if (params.employeeIds.length === 0) return;
  try {
    const employees = await prisma.employee.findMany({
      where: {
        OR: [
          { id: { in: params.employeeIds } },
          { employeeCode: { in: params.employeeIds } },
        ],
      },
      select: { id: true, email: true, firstName: true },
    });
    const resolvedEmpIds = employees.map((e) => e.id);
    const users = await prisma.user.findMany({
      where: { employeeId: { in: resolvedEmpIds }, isActive: true },
      select: { id: true, email: true },
    });

    if (users.length > 0) {
      await prisma.notificationItem.createMany({
        data: users.map((u) => ({
          userId: u.id,
          title: params.title,
          message: params.message,
          type: params.type || "APPRAISAL",
          link: params.link || "/performance",
        })),
      });
    }

    if (params.sendEmail) {
      for (const emp of employees) {
        if (!emp.email) continue;
        void deliverEmail({
          to: emp.email,
          subject: `[GA-HRMS] ${params.title}`,
          text: `Hi ${emp.firstName},\n\n${params.message}\n\nOpen HRMS Performance Management to review.`,
          html: `<p>Hi ${emp.firstName},</p><p>${params.message}</p><p>Please sign in to <strong>GA-HRMS Performance Management</strong> to review.</p>`,
        }).catch(() => {});
      }
    }
  } catch {
    // Non-blocking notification delivery
  }
}

export async function notifyAdminRoles(params: {
  roles: UserRole[];
  title: string;
  message: string;
  link?: string;
}): Promise<void> {
  try {
    const users = await prisma.user.findMany({
      where: { role: { in: params.roles }, isActive: true },
      select: { id: true },
    });
    if (users.length === 0) return;
    await prisma.notificationItem.createMany({
      data: users.map((u) => ({
        userId: u.id,
        title: params.title,
        message: params.message,
        type: "APPRAISAL",
        link: params.link || "/performance",
      })),
    });
  } catch {
    // Non-blocking
  }
}

export async function activateCycleSnapshot(cycleId: string, actorName: string) {
  const cycle = await prisma.appraisalCycle.findUnique({ where: { id: cycleId } });
  if (!cycle) return { initializedCount: 0, missingKraEmployees: [] as Array<{ id: string; employeeCode: string; name: string; departmentId: string }> };

  const allEmployees = await prisma.employee.findMany({
    select: {
      id: true,
      employeeCode: true,
      firstName: true,
      lastName: true,
      departmentId: true,
      branchId: true,
      managerId: true,
      status: true,
      designation: { select: { title: true } },
    },
  });

  const eligible = allEmployees.filter((e) => {
    if (e.status !== "ACTIVE") return false;
    if (cycle.eligibleDepartmentIds.length > 0 && !cycle.eligibleDepartmentIds.includes(e.departmentId)) {
      return false;
    }
    if (cycle.eligibleBranchIds.length > 0 && !cycle.eligibleBranchIds.includes(e.branchId)) {
      return false;
    }
    return true;
  });

  const assignments = await prisma.employeeKraAssignment.findMany({ where: { cycleId } });
  const existingRecords = await prisma.employeeAppraisalRecord.findMany({ where: { cycleId } });
  const existingEmpIds = new Set(existingRecords.map((r) => r.employeeId));

  const missingKraEmployees: Array<{ id: string; employeeCode: string; name: string; departmentId: string }> = [];
  const initializedEmpIds: string[] = [];
  const now = new Date().toISOString();

  for (const emp of eligible) {
    const assignment = assignments.find(
      (a) => a.employeeId === emp.id || a.employeeId === emp.employeeCode
    );
    const items = assignment ? asArray<KraItemJson>(assignment.items) : [];

    if (items.length === 0) {
      missingKraEmployees.push({
        id: emp.id,
        employeeCode: emp.employeeCode,
        name: `${emp.firstName} ${emp.lastName}`,
        departmentId: emp.departmentId,
      });
      continue;
    }

    if (existingEmpIds.has(emp.id) || existingEmpIds.has(emp.employeeCode)) {
      const existingRec = existingRecords.find(
        (r) => r.employeeId === emp.id || r.employeeId === emp.employeeCode
      );
      if (existingRec && existingRec.status === "NOT_STARTED") {
        const steps = buildWorkflowStepsFromMap(emp, allEmployees, true);
        await prisma.employeeAppraisalRecord.update({
          where: { id: existingRec.id },
          data: {
            status: "SELF_ASSESSMENT_PENDING",
            workflowSteps: steps as unknown as Prisma.InputJsonValue,
            kraSnapshot: {
              version: assignment!.version,
              status: assignment!.status,
              items,
              snapshottedAt: now,
            } as unknown as Prisma.InputJsonValue,
          },
        });
        initializedEmpIds.push(emp.id);
      }
      continue;
    }

    const steps = buildWorkflowStepsFromMap(emp, allEmployees, true);
    await prisma.employeeAppraisalRecord.create({
      data: {
        cycleId,
        employeeId: emp.id,
        employeeName: `${emp.firstName} ${emp.lastName}`,
        departmentId: emp.departmentId,
        designationTitle: emp.designation?.title || "Team Member",
        status: "SELF_ASSESSMENT_PENDING",
        kraSnapshot: {
          version: assignment!.version,
          status: assignment!.status,
          items,
          snapshottedAt: now,
        } as unknown as Prisma.InputJsonValue,
        workflowSteps: steps as unknown as Prisma.InputJsonValue,
        assessments: [] as Prisma.InputJsonValue,
        auditLogs: [
          {
            id: `aud-${Date.now()}-${emp.id}`,
            action: "Appraisal Cycle Activated & KRA Snapshot Locked",
            actorName,
            timestamp: now,
          },
        ] as Prisma.InputJsonValue,
      },
    });
    initializedEmpIds.push(emp.id);
  }

  if (initializedEmpIds.length > 0) {
    await notifyEmployeeIds({
      employeeIds: initializedEmpIds,
      title: `Appraisal Cycle Activated: ${cycle.name}`,
      message: `The ${cycle.name} appraisal cycle is now active. Please submit your self-assessment by ${cycle.selfAssessmentCloseDate}.`,
      sendEmail: true,
    });
  }

  return { initializedCount: initializedEmpIds.length, missingKraEmployees };
}


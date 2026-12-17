import crypto from "node:crypto";
import { Router, Request, Response } from "express";
import { DocumentCategory, EmploymentStatus, Prisma } from "@prisma/client";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { EmailDeliveryResult, sendOnboardingInviteEmail } from "../../utils/email";
import {
  buildInvitePortalUrl,
  createOnboardingInvite,
  DEFAULT_INVITE_TTL_HOURS,
  resolvePortalBaseOrigin,
} from "../../utils/inviteToken";
import {
  buildPublicApiFileUrl,
  saveUploadedOnboardingFile,
} from "../../utils/fileStorage";
import { hashPassword } from "../../utils/password";
import {
  generateNextCandidateCode,
  generateNextOfficialCode,
  isCandidateCode,
} from "./employeeCode";
import {
  createDocumentSchema,
  createEmployeeSchema,
  sendBulkCredentialsSchema,
  updateEmployeeSchema,
  updateEmployeeStatusSchema,
} from "./employees.schema";

export const employeesRouter = Router();
employeesRouter.use(authenticate);

function canViewSensitive(req: Request, targetEmployeeId: string): boolean {
  if (!req.user) return false;
  if (hasPermission(req.user.role, "employees:write")) return true;
  return req.user.employeeId === targetEmployeeId;
}

function sanitizeEmployeeForViewer<T extends Record<string, any>>(emp: T, includeSensitive: boolean): T {
  if (includeSensitive) return emp;
  return {
    ...emp,
    pan: emp.pan ? "••••••" + emp.pan.slice(-4) : null,
    aadhaar: emp.aadhaar ? "•••• •••• " + emp.aadhaar.slice(-4) : null,
    uan: emp.uan ? "••••••••" + emp.uan.slice(-4) : null,
    esicNumber: null,
    bankName: null,
    accountNumber: null,
    ifscCode: null,
    accountHolderName: null,
    monthlyCtc: 0,
    annualCtc: 0,
    performanceBonusAmount: null,
  };
}

function computeSalaryBreakdown(monthlyCtc: number) {
  const basic = Math.round(monthlyCtc * 0.5);
  const hra = Math.round(basic * 0.4);
  const conveyance = Math.min(1600, Math.round(monthlyCtc * 0.05));
  const medicalAllowance = Math.min(1250, Math.round(monthlyCtc * 0.04));
  const specialAllowance = Math.max(0, monthlyCtc - (basic + hra + conveyance + medicalAllowance));
  const pfEmployee = Math.min(1800, Math.round(basic * 0.12));
  const esicEmployee = monthlyCtc <= 21000 ? Math.round(monthlyCtc * 0.0075) : 0;
  const professionalTax = monthlyCtc > 10000 ? 200 : 0;
  const tdsMonthly = monthlyCtc > 75000 ? Math.round((monthlyCtc - 75000) * 0.1) : 0;
  return {
    basic,
    hra,
    specialAllowance,
    conveyance,
    medicalAllowance,
    bonus: 0,
    pfEmployee,
    esicEmployee,
    professionalTax,
    tdsMonthly,
    otherDeductions: 0,
  };
}

async function validateManagerNoCycle(employeeId: string, newManagerId: string): Promise<void> {
  if (employeeId === newManagerId) {
    throw new ApiError(400, "An employee cannot report to themselves.");
  }
  const visited = new Set<string>([employeeId]);
  let cursor: string | null = newManagerId;

  while (cursor) {
    if (visited.has(cursor)) {
      throw new ApiError(400, "Circular reporting hierarchy detected: this manager assignment creates a loop.");
    }
    visited.add(cursor);
    const mgr: { id: string; managerId: string | null } | null = await prisma.employee.findUnique({
      where: { id: cursor },
      select: { id: true, managerId: true },
    });
    if (!mgr) {
      throw new ApiError(400, `Reporting manager "${cursor}" does not exist.`);
    }
    cursor = mgr.managerId;
  }
}

// List employees with filtering, pre-boarding sandbox, and privacy protection
employeesRouter.get(
  "/",
  requirePermission("employees:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const { departmentId, branchId, status, search } = req.query as Record<string, string | undefined>;
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;

    // Pre-boarding candidates who haven't completed onboarding can only read their own record
    let restrictToSelfId: string | undefined;
    if (!isHrOrAdmin && req.user?.employeeId) {
      const self = await prisma.employee.findUnique({
        where: { id: req.user.employeeId },
        select: { onboardingCompleted: true },
      });
      if (self && !self.onboardingCompleted) {
        restrictToSelfId = req.user.employeeId;
      }
    }

    const employees = await prisma.employee.findMany({
      where: {
        ...(restrictToSelfId ? { id: restrictToSelfId } : {}),
        ...(departmentId ? { departmentId } : {}),
        ...(branchId ? { branchId } : {}),
        ...(status ? { status: status as EmploymentStatus } : {}),
        ...(search
          ? {
              OR: [
                { firstName: { contains: search, mode: "insensitive" } },
                { lastName: { contains: search, mode: "insensitive" } },
                { employeeCode: { contains: search, mode: "insensitive" } },
                { email: { contains: search, mode: "insensitive" } },
              ],
            }
          : {}),
      },
      orderBy: { createdAt: "desc" },
    });

    const sanitized = employees.map((emp) =>
      sanitizeEmployeeForViewer(emp, canViewSensitive(req, emp.id))
    );

    res.json({ success: true, data: sanitized });
  })
);

// List employee documents (HR sees all; employees see only their own)
employeesRouter.get(
  "/documents",
  requirePermission("employees:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;
    const docs = await prisma.employeeDocument.findMany({
      where: isHrOrAdmin
        ? undefined
        : { employeeId: req.user?.employeeId || "__none__" },
      orderBy: { uploadDate: "desc" },
    });

    const refreshed = docs.map((d) => {
      if (d.r2Key) {
        const match = /\/api\/onboarding\/files\/([^/?#]+)/.exec(d.r2Key);
        if (match?.[1]) {
          return { ...d, r2Key: buildPublicApiFileUrl(req, match[1]) };
        }
      }
      return d;
    });

    res.json({ success: true, data: refreshed });
  })
);

// Get single employee profile
employeesRouter.get(
  "/:id",
  requirePermission("employees:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const emp = await prisma.employee.findFirst({
      where: { OR: [{ id }, { employeeCode: id }] },
      include: {
        department: true,
        designation: true,
        branch: true,
        shift: true,
        manager: { select: { id: true, employeeCode: true, firstName: true, lastName: true, email: true } },
        subordinates: { select: { id: true, employeeCode: true, firstName: true, lastName: true, designationId: true } },
        documents: { orderBy: { uploadDate: "desc" } },
      },
    });

    if (!emp) {
      throw new ApiError(404, "Employee not found");
    }

    res.json({
      success: true,
      data: sanitizeEmployeeForViewer(emp, canViewSensitive(req, emp.id)),
    });
  })
);

// Get upward & downward reporting hierarchy for an employee
employeesRouter.get(
  "/:id/hierarchy",
  requirePermission("employees:read"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const target = await prisma.employee.findUnique({
      where: { id },
      include: {
        subordinates: {
          select: { id: true, employeeCode: true, firstName: true, lastName: true, designationId: true, status: true },
        },
      },
    });
    if (!target) {
      throw new ApiError(404, "Employee not found");
    }

    const chain: Array<{ id: string; employeeCode: string; firstName: string; lastName: string }> = [];
    const visited = new Set<string>([target.id]);
    let cursor = target.managerId;

    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const mgr = await prisma.employee.findUnique({
        where: { id: cursor },
        select: { id: true, employeeCode: true, firstName: true, lastName: true, managerId: true },
      });
      if (!mgr) break;
      chain.push({ id: mgr.id, employeeCode: mgr.employeeCode, firstName: mgr.firstName, lastName: mgr.lastName });
      cursor = mgr.managerId;
    }

    res.json({
      success: true,
      data: {
        employeeId: target.id,
        reportingChain: chain,
        directReports: target.subordinates,
      },
    });
  })
);

// Create employee + automatically provision linked User login + SalaryStructure
employeesRouter.post(
  "/",
  requirePermission("employees:write"),
  validate({ body: createEmployeeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const payload = req.body;
    const workEmail = payload.email?.trim() ? payload.email.trim().toLowerCase() : null;
    const personalEmail = payload.personalEmail?.trim() ? payload.personalEmail.trim().toLowerCase() : null;

    if (workEmail) {
      const [existingEmp, existingUser] = await Promise.all([
        prisma.employee.findUnique({ where: { email: workEmail } }),
        prisma.user.findUnique({ where: { email: workEmail } }),
      ]);

      if (existingEmp || existingUser) {
        throw new ApiError(409, `An account with work email "${workEmail}" already exists.`);
      }
    }

    if (payload.managerId) {
      const mgr = await prisma.employee.findUnique({ where: { id: payload.managerId } });
      if (!mgr) {
        throw new ApiError(400, `Reporting manager "${payload.managerId}" not found.`);
      }
    }

    let shiftId = payload.shiftId;
    if (!shiftId) {
      const defaultShift = await prisma.shift.findFirst();
      if (!defaultShift) {
        throw new ApiError(400, "No shift configured in database. Create a shift first.");
      }
      shiftId = defaultShift.id;
    }

    const isImmediateVerified =
      payload.onboardingCompleted === true || payload.onboardingStatus === "VERIFIED";
    // Passwordless onboarding: if no explicit password is provided, lock with high-entropy secret until invite acceptance
    const initialSecret = payload.temporaryPassword || crypto.randomBytes(24).toString("base64url");
    const passwordHash = await hashPassword(initialSecret);

    const { emp: created, userId: createdUserId } = await prisma.$transaction(async (tx) => {
      const employeeCode =
        payload.employeeCode?.trim() ||
        (isImmediateVerified
          ? await generateNextOfficialCode(tx)
          : await generateNextCandidateCode(tx));

      const emp = await tx.employee.create({
        data: {
          employeeCode,
          firstName: payload.firstName,
          middleName: payload.middleName ?? null,
          lastName: payload.lastName,
          email: workEmail,
          personalEmail,
          phone: payload.phone,
          alternatePhone: payload.alternatePhone ?? null,
          gender: payload.gender,
          dob: payload.dob,
          avatar: payload.avatar ?? null,
          departmentId: payload.departmentId,
          designationId: payload.designationId,
          branchId: payload.branchId,
          managerId: payload.managerId || null,
          secondaryManagerId: payload.secondaryManagerId || null,
          buddyId: payload.buddyId || null,
          joiningDate: payload.joiningDate,
          employmentType: payload.employmentType,
          status: payload.status,
          workMode: payload.workMode ?? "ON_SITE",
          probationMonths: payload.probationMonths ?? 6,
          noticePeriodDays: payload.noticePeriodDays ?? 60,
          shiftId,
          monthlyCtc: payload.monthlyCtc,
          annualCtc: payload.annualCtc || payload.monthlyCtc * 12,
          performanceBonusAmount: payload.performanceBonusAmount ?? null,
          performanceBonusFrequency: payload.performanceBonusFrequency || null,
          bloodGroup: payload.bloodGroup || null,
          maritalStatus: payload.maritalStatus || null,
          nationality: payload.nationality || null,
          presentAddress: payload.presentAddress || null,
          permanentAddress: payload.permanentAddress || null,
          presentCity: payload.presentCity || null,
          permanentCity: payload.permanentCity || null,
          presentState: payload.presentState || null,
          permanentState: payload.permanentState || null,
          presentPincode: payload.presentPincode || null,
          permanentPincode: payload.permanentPincode || null,
          emergencyContactName: payload.emergencyContactName || null,
          emergencyContactRelation: payload.emergencyContactRelation || null,
          emergencyContactPhone: payload.emergencyContactPhone || null,
          pan: payload.pan || null,
          aadhaar: payload.aadhaar || null,
          uan: payload.uan || null,
          esicNumber: payload.esicNumber || null,
          bankName: payload.bankName || null,
          accountNumber: payload.accountNumber || null,
          ifscCode: payload.ifscCode || null,
          accountHolderName: payload.accountHolderName || null,
          nomineeName: payload.nomineeName || null,
          nomineeRelationship: payload.nomineeRelationship || null,
          onboardingCompleted: Boolean(payload.onboardingCompleted),
          offerStatus: isImmediateVerified ? "ACCEPTED" : "NOT_SENT",
          offerLetterAccepted: isImmediateVerified,
          onboardingStatus:
            payload.onboardingStatus ?? (isImmediateVerified ? "VERIFIED" : "INVITED"),
        },
      });

      let createdUserId: string | null = null;
      if (workEmail) {
        const createdUser = await tx.user.create({
          data: {
            email: workEmail,
            passwordHash,
            name: `${emp.firstName} ${emp.lastName}`.trim(),
            role: payload.userRole ?? "EMPLOYEE",
            avatar: emp.avatar,
            employeeId: emp.id,
          },
          select: { id: true },
        });
        createdUserId = createdUser.id;
      }

      if (emp.monthlyCtc > 0) {
        const breakdown = computeSalaryBreakdown(emp.monthlyCtc);
        await tx.salaryStructure.create({
          data: {
            employeeId: emp.id,
            monthlyCtc: emp.monthlyCtc,
            annualCtc: emp.annualCtc,
            ...breakdown,
          },
        });
      }

      const leaveTypes = await tx.leaveType.findMany();
      if (leaveTypes.length > 0) {
        await tx.leaveBalance.createMany({
          data: leaveTypes.map((lt) => ({
            employeeId: emp.id,
            leaveTypeId: lt.id,
            allocated: lt.annualQuota,
            used: 0,
            pending: 0,
            available: lt.annualQuota,
          })),
        });
      }

      return { emp, userId: createdUserId };
    });

    const shouldSendInviteEmail = Boolean(workEmail && createdUserId && payload.sendInviteEmail === true);

    let inviteUrl: string | undefined;
    let inviteExpiresAt: string | undefined;
    let emailDelivery: EmailDeliveryResult | undefined;

    if (shouldSendInviteEmail && createdUserId && workEmail) {
      const purpose = isImmediateVerified ? "PORTAL_ACTIVATION" : "ONBOARDING_INVITE";
      const invite = await createOnboardingInvite({
        userId: createdUserId,
        employeeId: created.id,
        createdBy: req.user?.email,
        purpose,
      });
      const baseOrigin = resolvePortalBaseOrigin(req);
      inviteUrl = buildInvitePortalUrl(baseOrigin, invite.rawToken);
      inviteExpiresAt = invite.expiresAt.toISOString();

      const recipient = created.personalEmail || workEmail;
      const [dept, desig] = await Promise.all([
        prisma.department.findUnique({ where: { id: created.departmentId }, select: { name: true } }),
        prisma.designation.findUnique({ where: { id: created.designationId }, select: { title: true } }),
      ]);

      emailDelivery = await sendOnboardingInviteEmail({
        to: recipient,
        candidateName: `${created.firstName} ${created.lastName}`.trim(),
        employeeCode: created.employeeCode,
        workEmail,
        portalUrl: inviteUrl,
        designation: desig?.title,
        department: dept?.name,
        joiningDate: created.joiningDate,
        isPreboardingInvite: !isImmediateVerified,
        inviteExpiresHours: DEFAULT_INVITE_TTL_HOURS,
        purpose,
      });
    }

    await recordAuditLog({
      req,
      action: createdUserId ? "Employee Created & Login Provisioned" : "Candidate Created (Pre-Offer)",
      module: "Employees",
      recordId: created.id,
      details: `Created ${created.firstName} ${created.lastName} (${created.employeeCode})${created.email ? ` with linked login ${created.email}` : " without official email (pending offer)"}${emailDelivery?.sent ? ` — activation invite email sent to ${emailDelivery.recipient}` : ""}`,
    });

    res.status(201).json({
      success: true,
      data: {
        employee: created,
        loginProvisioned: Boolean(createdUserId),
        inviteUrl,
        inviteExpiresAt,
        emailDelivery,
      },
    });
  })
);

// Update employee (with reporting hierarchy cycle check & self-service field guard)
employeesRouter.patch(
  "/:id",
  validate({ body: updateEmployeeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;
    const isSelf = req.user?.employeeId === id;

    if (!isHrOrAdmin && !isSelf) {
      throw new ApiError(403, "Insufficient permissions to update this employee.");
    }

    const existing = await prisma.employee.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Employee not found");
    }

    const data: Prisma.EmployeeUpdateInput = isHrOrAdmin
      ? { ...req.body }
      : {
          ...(req.body.salutation !== undefined ? { salutation: req.body.salutation } : {}),
          ...(req.body.gender !== undefined ? { gender: req.body.gender } : {}),
          ...(req.body.phone !== undefined ? { phone: req.body.phone } : {}),
          ...(req.body.alternatePhone !== undefined ? { alternatePhone: req.body.alternatePhone } : {}),
          ...(req.body.personalEmail !== undefined ? { personalEmail: req.body.personalEmail } : {}),
          ...(req.body.dob !== undefined ? { dob: req.body.dob } : {}),
          ...(req.body.bloodGroup !== undefined ? { bloodGroup: req.body.bloodGroup } : {}),
          ...(req.body.maritalStatus !== undefined ? { maritalStatus: req.body.maritalStatus } : {}),
          ...(req.body.presentAddress !== undefined ? { presentAddress: req.body.presentAddress } : {}),
          ...(req.body.permanentAddress !== undefined ? { permanentAddress: req.body.permanentAddress } : {}),
          ...(req.body.emergencyContactName !== undefined ? { emergencyContactName: req.body.emergencyContactName } : {}),
          ...(req.body.emergencyContactPhone !== undefined ? { emergencyContactPhone: req.body.emergencyContactPhone } : {}),
        };

    if (isHrOrAdmin && req.body.managerId !== undefined && req.body.managerId !== null) {
      await validateManagerNoCycle(id, req.body.managerId);
    }

    const shouldPromoteToOfficialCode =
      isHrOrAdmin &&
      isCandidateCode(existing.employeeCode) &&
      (req.body.onboardingStatus === "VERIFIED" || req.body.onboardingCompleted === true);

    const updated = await prisma.$transaction(async (tx) => {
      const promotedCode = shouldPromoteToOfficialCode
        ? await generateNextOfficialCode(tx)
        : undefined;

      return tx.employee.update({
        where: { id },
        data: {
          ...data,
          ...(promotedCode ? { employeeCode: promotedCode } : {}),
        },
      });
    });

    if (isHrOrAdmin && typeof req.body.monthlyCtc === "number" && req.body.monthlyCtc > 0) {
      const breakdown = computeSalaryBreakdown(req.body.monthlyCtc);
      await prisma.salaryStructure.upsert({
        where: { employeeId: id },
        update: {
          monthlyCtc: req.body.monthlyCtc,
          annualCtc: req.body.annualCtc ?? req.body.monthlyCtc * 12,
          ...breakdown,
        },
        create: {
          employeeId: id,
          monthlyCtc: req.body.monthlyCtc,
          annualCtc: req.body.annualCtc ?? req.body.monthlyCtc * 12,
          ...breakdown,
        },
      });
    }

    await recordAuditLog({
      req,
      action: "Employee Profile Updated",
      module: "Employees",
      recordId: id,
      details: `Updated employee profile ${updated.employeeCode}`,
    });

    res.json({ success: true, data: updated });
  })
);

// Confirm employee probation -> Full-Time Active
employeesRouter.post(
  "/:id/probation/confirm",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { confirmedBy } = (req.body || {}) as { confirmedBy?: string };

    const updated = await prisma.employee.update({
      where: { id },
      data: { status: "ACTIVE" },
    });

    await prisma.user.updateMany({
      where: { employeeId: id },
      data: { isActive: true },
    });

    await recordAuditLog({
      req,
      action: "Probation Confirmed (Full-Time)",
      module: "Employees",
      recordId: id,
      details: `${updated.employeeCode} confirmed full-time${confirmedBy ? ` by ${confirmedBy}` : ""}`,
    });

    res.json({ success: true, data: updated });
  })
);

// Extend employee probation period
employeesRouter.post(
  "/:id/probation/extend",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { extraDays = 30, probationEndDate } = (req.body || {}) as {
      extraDays?: number;
      probationEndDate?: string;
    };

    const updated = await prisma.employee.update({
      where: { id },
      data: { status: "PROBATION" },
    });

    await recordAuditLog({
      req,
      action: `Probation Extended (+${extraDays} days)`,
      module: "Employees",
      recordId: id,
      details: `${updated.employeeCode} probation extended by ${extraDays} days${
        probationEndDate ? ` (until ${probationEndDate})` : ""
      }`,
    });

    res.json({ success: true, data: updated });
  })
);

// Lifecycle status transitions (Confirmation, Notice Period, Resigned, Terminated)
employeesRouter.patch(
  "/:id/status",
  requirePermission("employees:write"),
  validate({ body: updateEmployeeStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { status, reason } = req.body as { status: EmploymentStatus; reason?: string };

    const updated = await prisma.employee.update({
      where: { id },
      data: { status },
    });

    if (status === "RESIGNED" || status === "TERMINATED") {
      await prisma.user.updateMany({
        where: { employeeId: id },
        data: { isActive: false, tokenVersion: { increment: 1 } },
      });
    } else if (status === "ACTIVE" || status === "PROBATION") {
      await prisma.user.updateMany({
        where: { employeeId: id },
        data: { isActive: true },
      });
    }

    await recordAuditLog({
      req,
      action: `Lifecycle Status Changed to ${status}`,
      module: "Employees",
      recordId: id,
      details: reason ? `${updated.employeeCode} -> ${status}: ${reason}` : `${updated.employeeCode} -> ${status}`,
    });

    res.json({ success: true, data: updated });
  })
);

// Confirm employee probation -> Full-Time Active
employeesRouter.post(
  "/:id/probation/confirm",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { confirmedBy } = (req.body || {}) as { confirmedBy?: string };

    const updated = await prisma.employee.update({
      where: { id },
      data: { status: "ACTIVE" },
    });

    await prisma.user.updateMany({
      where: { employeeId: id },
      data: { isActive: true },
    });

    await recordAuditLog({
      req,
      action: "Probation Confirmed (Full-Time)",
      module: "Employees",
      recordId: id,
      details: `${updated.employeeCode} confirmed full-time${confirmedBy ? ` by ${confirmedBy}` : ""}`,
    });

    res.json({ success: true, data: updated });
  })
);

// Extend employee probation period
employeesRouter.post(
  "/:id/probation/extend",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { extraDays = 30, probationEndDate } = (req.body || {}) as {
      extraDays?: number;
      probationEndDate?: string;
    };

    const updated = await prisma.employee.update({
      where: { id },
      data: { status: "PROBATION" },
    });

    await recordAuditLog({
      req,
      action: `Probation Extended (+${extraDays} days)`,
      module: "Employees",
      recordId: id,
      details: `${updated.employeeCode} probation extended by ${extraDays} days${
        probationEndDate ? ` (until ${probationEndDate})` : ""
      }`,
    });

    res.json({ success: true, data: updated });
  })
);

// Safe employee delete (blocks if employee manages direct reports)
employeesRouter.delete(
  "/:id",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const reportsCount = await prisma.employee.count({ where: { managerId: id } });
    if (reportsCount > 0) {
      throw new ApiError(
        409,
        `Cannot delete employee while ${reportsCount} direct report(s) still report to them. Reassign their manager first.`
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.user.deleteMany({ where: { employeeId: id } });
      await tx.employee.delete({ where: { id } });
    });

    await recordAuditLog({
      req,
      action: "Employee Deleted",
      module: "Employees",
      recordId: id,
      details: `Deleted employee record ${id}`,
    });

    res.json({ success: true, data: { deleted: true } });
  })
);

// Real file upload for Employee Document Vault (stores in Supabase/R2/DB via fileStorage)
employeesRouter.post(
  "/:id/documents/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;
    if (!isHrOrAdmin && req.user?.employeeId !== id) {
      throw new ApiError(403, "Insufficient permissions");
    }

    const { title, category, fileName, mimeType, dataUrl } = (req.body || {}) as {
      title?: string;
      category?: string;
      fileName?: string;
      mimeType?: string;
      dataUrl?: string;
    };

    if (!title?.trim() || !fileName?.trim() || !dataUrl?.trim()) {
      throw new ApiError(400, "title, fileName, and dataUrl are required");
    }

    const allowedCategories = new Set<DocumentCategory>([
      "IDENTITY",
      "ACADEMIC",
      "EXPERIENCE",
      "PAYROLL",
      "COMPANY_POLICY",
      "OTHER",
    ]);
    const docCategory: DocumentCategory =
      category && allowedCategories.has(category as DocumentCategory)
        ? (category as DocumentCategory)
        : "OTHER";

    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId: id,
      fileName: fileName.trim(),
      mimeType: mimeType || "application/octet-stream",
      dataUrl,
    });

    const formatSize = (bytes: number) => {
      if (bytes < 1024) return `${bytes} B`;
      if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    };

    const doc = await prisma.employeeDocument.create({
      data: {
        employeeId: id,
        title: title.trim(),
        category: docCategory,
        fileSize: formatSize(saved.sizeBytes),
        fileType: mimeType || "application/octet-stream",
        r2Key: saved.url,
      },
    });

    res.status(201).json({ success: true, data: doc });
  })
);

// Employee documents metadata
employeesRouter.post(
  "/:id/documents",
  validate({ body: createDocumentSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;
    if (!isHrOrAdmin && req.user?.employeeId !== id) {
      throw new ApiError(403, "Insufficient permissions");
    }

    const doc = await prisma.employeeDocument.create({
      data: {
        employeeId: id,
        title: req.body.title,
        category: req.body.category as DocumentCategory,
        fileSize: req.body.fileSize,
        fileType: req.body.fileType,
        r2Key: req.body.r2Key ?? null,
      },
    });

    res.status(201).json({ success: true, data: doc });
  })
);

employeesRouter.delete(
  "/:id/documents/:docId",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const docId = String(req.params.docId);
    await prisma.employeeDocument.delete({ where: { id: docId } });
    res.json({ success: true, data: { deleted: true } });
  })
);

async function dispatchEmployeeCredentialsForId(params: {
  employeeId: string;
  baseOrigin: string;
  createdBy?: string;
  emailType?: "work" | "personal" | "both";
  officialEmail?: string;
}): Promise<{
  employeeId: string;
  employeeCode: string;
  officialEmail: string;
  recipient: string;
  sent: boolean;
  mode: string;
  inviteUrl: string;
  reason?: string;
}> {
  const emp = await prisma.employee.findUnique({
    where: { id: params.employeeId },
    include: {
      department: { select: { name: true } },
      designation: { select: { title: true } },
      user: { select: { id: true, email: true, isActive: true, inviteAcceptedAt: true } },
    },
  });

  if (!emp) {
    throw new ApiError(404, "Employee not found");
  }

  if (!emp.onboardingCompleted && emp.offerStatus !== "ACCEPTED") {
    throw new ApiError(
      400,
      "Candidate must accept the offer letter before onboarding credentials can be sent."
    );
  }

  const resolvedOfficialEmail = (params.officialEmail?.trim() || emp.email?.trim() || "").toLowerCase();
  if (!resolvedOfficialEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(resolvedOfficialEmail)) {
    throw new ApiError(400, "A valid Official Work Email is compulsory before sending credentials.");
  }

  const [conflictEmp, conflictUser] = await Promise.all([
    prisma.employee.findFirst({
      where: { email: resolvedOfficialEmail, id: { not: emp.id } },
      select: { id: true },
    }),
    prisma.user.findFirst({
      where: {
        email: resolvedOfficialEmail,
        ...(emp.user ? { id: { not: emp.user.id } } : {}),
      },
      select: { id: true },
    }),
  ]);

  if (conflictEmp || conflictUser) {
    throw new ApiError(409, `Official email "${resolvedOfficialEmail}" is already assigned to another account.`);
  }

  const initialSecret = crypto.randomBytes(24).toString("base64url");
  const fallbackHash = await hashPassword(initialSecret);

  const ensuredUser = await prisma.$transaction(async (tx) => {
    if (emp.email !== resolvedOfficialEmail) {
      await tx.employee.update({
        where: { id: emp.id },
        data: { email: resolvedOfficialEmail },
      });
    }

    if (!emp.user) {
      return tx.user.create({
        data: {
          email: resolvedOfficialEmail,
          passwordHash: fallbackHash,
          name: `${emp.firstName} ${emp.lastName}`.trim(),
          role: "EMPLOYEE",
          avatar: emp.avatar,
          employeeId: emp.id,
          isActive: true,
        },
        select: { id: true, email: true, isActive: true, inviteAcceptedAt: true },
      });
    }

    return tx.user.update({
      where: { id: emp.user.id },
      data: {
        email: resolvedOfficialEmail,
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
      select: { id: true, email: true, isActive: true, inviteAcceptedAt: true },
    });
  });

  const purpose = !emp.onboardingCompleted
    ? "ONBOARDING_INVITE"
    : ensuredUser.inviteAcceptedAt
    ? "PASSWORD_SETUP"
    : "PORTAL_ACTIVATION";

  const invite = await createOnboardingInvite({
    userId: ensuredUser.id,
    employeeId: emp.id,
    createdBy: params.createdBy,
    purpose,
  });

  const inviteUrl = buildInvitePortalUrl(params.baseOrigin, invite.rawToken);
  const recipients: string[] = [];
  if (params.emailType === "both") {
    if (emp.personalEmail?.trim()) recipients.push(emp.personalEmail.trim());
    if (!recipients.includes(resolvedOfficialEmail)) recipients.push(resolvedOfficialEmail);
  } else if (params.emailType === "work") {
    recipients.push(resolvedOfficialEmail);
  } else if (params.emailType === "personal" && emp.personalEmail?.trim()) {
    recipients.push(emp.personalEmail.trim());
  } else {
    recipients.push((emp.personalEmail || resolvedOfficialEmail).trim());
  }

  let primaryDelivery: EmailDeliveryResult = {
    sent: false,
    mode: "skipped",
    recipient: recipients.join(", "),
  };

  for (const target of recipients) {
    const res = await sendOnboardingInviteEmail({
      to: target,
      candidateName: `${emp.firstName} ${emp.lastName}`.trim(),
      employeeCode: emp.employeeCode,
      workEmail: resolvedOfficialEmail,
      joiningDate: emp.joiningDate,
      department: emp.department?.name || emp.departmentId,
      designation: emp.designation?.title || emp.designationId,
      portalUrl: inviteUrl,
      isPreboardingInvite: !emp.onboardingCompleted,
      inviteExpiresHours: DEFAULT_INVITE_TTL_HOURS,
      purpose,
    });
    if (!primaryDelivery.sent) primaryDelivery = res;
  }

  return {
    employeeId: emp.id,
    employeeCode: emp.employeeCode,
    officialEmail: resolvedOfficialEmail,
    recipient: recipients.join(", "),
    sent: primaryDelivery.sent,
    mode: primaryDelivery.mode,
    inviteUrl,
    reason: primaryDelivery.reason,
  };
}

// Bulk dispatch onboarding / portal activation links (defaults to pending / never-logged-in employees)
employeesRouter.post(
  "/send-credentials-bulk",
  requirePermission("employees:write"),
  validate({ body: sendBulkCredentialsSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeIds, mode } = req.body as {
      employeeIds?: string[];
      mode: "pending" | "all";
    };

    const candidates = await prisma.employee.findMany({
      where: {
        status: { in: ["ACTIVE", "PROBATION"] },
        ...(employeeIds && employeeIds.length > 0 ? { id: { in: employeeIds } } : {}),
      },
      include: {
        user: { select: { id: true, lastLoginAt: true, isActive: true } },
      },
      orderBy: { employeeCode: "asc" },
    });

    const eligible = candidates.filter((emp) => {
      if (!emp.user) return false;
      if (employeeIds && employeeIds.length > 0) return true;
      if (mode === "all") return true;
      return emp.onboardingStatus !== "VERIFIED" || emp.user.lastLoginAt === null;
    });

    const baseOrigin = resolvePortalBaseOrigin(req);
    const results: Awaited<ReturnType<typeof dispatchEmployeeCredentialsForId>>[] = [];
    for (const emp of eligible) {
      const r = await dispatchEmployeeCredentialsForId({
        employeeId: emp.id,
        baseOrigin,
        createdBy: req.user?.email,
      });
      results.push(r);
    }

    const sentCount = results.filter((r) => r.sent).length;
    const failedCount = results.length - sentCount;

    await recordAuditLog({
      req,
      action: "Bulk Onboarding Invites Dispatched",
      module: "Employees",
      details: `Dispatched activation invites (${mode}) to ${sentCount}/${results.length} employees (${failedCount} failed).`,
    });

    res.json({
      success: true,
      data: {
        totalEligible: results.length,
        sentCount,
        failedCount,
        results,
      },
    });
  })
);

// Send a test onboarding/credentials email to a developer address
employeesRouter.post(
  "/test-email",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      to?: string;
      fullName?: string;
      employeeCode?: string;
      department?: string;
      designation?: string;
    };

    const to = typeof body.to === "string" ? body.to.trim() : "";
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      throw new ApiError(400, "A valid recipient email address is required");
    }

    const portalOrigin = resolvePortalBaseOrigin(req);
    const delivery = await sendOnboardingInviteEmail({
      to,
      candidateName: body.fullName?.trim() || "Developer Test",
      employeeCode: body.employeeCode?.trim() || "GA-TEST",
      workEmail: to,
      tempPassword: "TestPassword@123",
      portalUrl: `${portalOrigin}/activate?token=test-preview-token`,
      department: body.department?.trim() || "Information Technology",
      designation: body.designation?.trim() || "Software Engineer",
      isPreboardingInvite: true,
      purpose: "PORTAL_ACTIVATION",
    });

    res.json({
      success: delivery.sent,
      data: {
        to,
        ...delivery,
      },
    });
  })
);

// Single employee activation link dispatch
employeesRouter.post(
  "/:id/send-credentials",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const emailType =
      req.body?.emailType === "work" || req.body?.emailType === "personal" || req.body?.emailType === "both"
        ? (req.body.emailType as "work" | "personal" | "both")
        : undefined;
    const officialEmail =
      typeof req.body?.officialEmail === "string" ? req.body.officialEmail.trim() : undefined;
    const result = await dispatchEmployeeCredentialsForId({
      employeeId: id,
      baseOrigin: resolvePortalBaseOrigin(req),
      createdBy: req.user?.email,
      emailType,
      officialEmail,
    });

    await recordAuditLog({
      req,
      action: "Employee Activation Invite Dispatched",
      module: "Employees",
      recordId: id,
      details: `Dispatched single-use portal activation link to ${result.employeeCode} (${result.recipient}) [${result.mode}]`,
    });

    res.json({ success: true, data: result });
  })
);

employeesRouter.post(
  "/:id/avatar/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const isHrOrAdmin = req.user ? hasPermission(req.user.role, "employees:write") : false;
    if (!isHrOrAdmin && req.user?.employeeId !== id) {
      throw new ApiError(403, "Insufficient permissions");
    }

    const { fileName, mimeType, dataUrl } = (req.body || {}) as {
      fileName?: string;
      mimeType?: string;
      dataUrl?: string;
    };

    if (!dataUrl?.trim()) {
      throw new ApiError(400, "dataUrl is required");
    }

    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId: id,
      fileName: fileName?.trim() || `avatar-${Date.now()}.jpg`,
      mimeType: mimeType || "image/jpeg",
      dataUrl,
      folderPrefix: "avatars",
    });

    await prisma.employee.update({
      where: { id },
      data: { avatar: saved.url },
    });

    res.status(201).json({
      success: true,
      data: {
        id: saved.id,
        url: saved.url,
      },
    });
  })
);

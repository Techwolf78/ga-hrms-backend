import { Router, Request, Response } from "express";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { saveUploadedOnboardingFile } from "../../utils/fileStorage";
import { getOrSetCache, invalidateCache } from "../../utils/cache";
import { emitDataChange } from "../../utils/eventBus";
import { syncEmployeeLeaveBalances, validateGryphonLeaveApplication } from "./leaves.rules";
import {
  createHolidaySchema,
  updateHolidaySchema,
  createLeaveRequestSchema,
  reviewLeaveRequestSchema,
  updateLeaveTypeSchema,
} from "./leaves.schema";

export const leavesRouter = Router();
leavesRouter.use(authenticate);

async function canReviewEmployeeLeave(req: Request, targetEmployeeId: string): Promise<boolean> {
  if (!req.user) return false;
  if (hasPermission(req.user.role, "employees:write")) return true;
  if (req.user.role === "MANAGER" && req.user.employeeId) {
    const emp = await prisma.employee.findUnique({
      where: { id: targetEmployeeId },
      select: { managerId: true },
    });
    return emp?.managerId === req.user.employeeId;
  }
  return false;
}

// Bootstrap leave types, balances, requests, and holidays
leavesRouter.get(
  "/bootstrap",
  asyncHandler(async (_req: Request, res: Response) => {
    const [leaveTypes, leaveBalances, leaveRequests, mappedHolidays] = await Promise.all([
      getOrSetCache("leaves:types", 5 * 60 * 1000, () =>
        prisma.leaveType.findMany({ orderBy: { code: "asc" } })
      ),
      prisma.leaveBalance.findMany(),
      prisma.leaveRequest.findMany({ orderBy: { appliedDate: "desc" }, take: 500 }),
      getOrSetCache("leaves:holidays", 5 * 60 * 1000, async () => {
        const holidays = await prisma.holiday.findMany({
          include: { branches: true },
          orderBy: { date: "asc" },
        });
        return holidays.map((h) => ({
          id: h.id,
          name: h.name,
          date: h.date,
          day: h.day,
          isOptional: h.isOptional,
          applicableBranches: h.branches.map((b) => b.id),
        }));
      }),
    ]);

    res.json({
      success: true,
      data: {
        leaveTypes,
        leaveBalances,
        leaveRequests,
        holidays: mappedHolidays,
      },
    });
  })
);

// --- LEAVE TYPES ---
leavesRouter.patch(
  "/types/:id",
  requirePermission("org:write"),
  validate({ body: updateLeaveTypeSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const updated = await prisma.leaveType.update({
      where: { id },
      data: req.body,
    });
    invalidateCache("leaves:types");
    emitDataChange("LEAVES_UPDATED");
    await recordAuditLog({
      req,
      action: "Leave Policy Updated",
      module: "Leaves",
      recordId: id,
      details: `Updated leave policy ${updated.name} (${updated.code})`,
    });
    res.json({ success: true, data: updated });
  })
);

leavesRouter.post(
  "/attachments/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, fileName, mimeType, dataUrl } = (req.body || {}) as {
      employeeId?: string;
      fileName?: string;
      mimeType?: string;
      dataUrl?: string;
    };

    if (!dataUrl?.trim()) {
      throw new ApiError(400, "dataUrl is required");
    }

    const resolvedEmpId = employeeId || req.user?.employeeId || req.user?.userId || "unknown";
    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId: resolvedEmpId,
      fileName: fileName?.trim() || `leave-attachment-${Date.now()}.pdf`,
      mimeType: mimeType || "application/octet-stream",
      dataUrl,
      folderPrefix: "leave-attachments",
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

// --- HOLIDAYS ---
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

function getWeekdayFromDate(dateStr: string): string {
  const parts = dateStr.split("-").map(Number);
  if (parts.length !== 3 || parts.some(isNaN)) return "";
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return isNaN(date.getTime()) ? "" : WEEKDAYS[date.getDay()];
}

leavesRouter.post(
  "/holidays",
  requirePermission("org:write"),
  validate({ body: createHolidaySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const {
      name,
      date,
      day,
      year,
      isOptional,
      status = "PUBLISHED",
      branchIds,
      applicableBranchIds,
    } = req.body as {
      name: string;
      date: string;
      day?: string;
      year?: number;
      isOptional: boolean;
      status?: "DRAFT" | "PUBLISHED";
      branchIds?: string[];
      applicableBranchIds?: string[];
    };

    const resolvedBranchIds = applicableBranchIds ?? branchIds ?? [];
    if (resolvedBranchIds.length === 0) {
      res.status(400).json({
        success: false,
        message: "At least one applicable location is required.",
      });
      return;
    }

    const existingOnDate = await prisma.holiday.findMany({
      where: { date },
      include: { branches: true },
    });
    const overlapping = existingOnDate.find((h) =>
      h.branches.some((b) => resolvedBranchIds.includes(b.id))
    );
    if (overlapping) {
      res.status(409).json({
        success: false,
        message: `Holiday "${overlapping.name}" already exists on ${date} for one or more selected locations.`,
      });
      return;
    }

    const actor = req.user?.email || req.user?.userId || "System";
    const derivedDay = day || getWeekdayFromDate(date);
    const derivedYear = year ?? (Number(date.slice(0, 4)) || new Date().getFullYear());

    const holiday = await prisma.holiday.create({
      data: {
        name: name.trim(),
        date,
        day: derivedDay,
        year: derivedYear,
        isOptional,
        status,
        createdBy: actor,
        updatedBy: actor,
        branches: { connect: resolvedBranchIds.map((id) => ({ id })) },
      },
      include: { branches: true },

    });
    invalidateCache("leaves:holidays");
    emitDataChange("LEAVES_UPDATED");
    await recordAuditLog({
      req,
      action: "Holiday Added",
      module: "Leaves",
      recordId: holiday.id,
      details: `Added holiday ${holiday.name} (${holiday.date}, ${holiday.status})`,
    });
    res.status(201).json({
      success: true,
      data: {
        id: holiday.id,
        name: holiday.name,
        date: holiday.date,
        day: holiday.day,
        year: holiday.year,
        isOptional: holiday.isOptional,
        status: holiday.status,
        applicableBranchIds: holiday.branches.map((b) => b.id),
        createdBy: holiday.createdBy,
        updatedBy: holiday.updatedBy,
        createdAt: holiday.createdAt,
        updatedAt: holiday.updatedAt,
      },
    });
  })
);

leavesRouter.put(
  "/holidays/:id",
  requirePermission("org:write"),
  validate({ body: updateHolidaySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = await prisma.holiday.findUnique({
      where: { id },
      include: { branches: true },
    });
    if (!existing) {
      res.status(404).json({ success: false, message: "Holiday not found." });
      return;
    }

    const body = req.body as {
      name?: string;
      date?: string;
      year?: number;
      isOptional?: boolean;
      status?: "DRAFT" | "PUBLISHED";
      branchIds?: string[];
      applicableBranchIds?: string[];
    };

    const nextDate = body.date ?? existing.date;
    const nextBranchIds =
      body.applicableBranchIds ?? body.branchIds ?? existing.branches.map((b) => b.id);

    if (nextBranchIds.length === 0) {
      res.status(400).json({
        success: false,
        message: "At least one applicable location is required.",
      });
      return;
    }

    const existingOnDate = await prisma.holiday.findMany({
      where: { date: nextDate, id: { not: id } },
      include: { branches: true },
    });
    const overlapping = existingOnDate.find((h) =>
      h.branches.some((b) => nextBranchIds.includes(b.id))
    );
    if (overlapping) {
      res.status(409).json({
        success: false,
        message: `Holiday "${overlapping.name}" already exists on ${nextDate} for one or more selected locations.`,
      });
      return;
    }

    const actor = req.user?.email || req.user?.userId || "System";
    const holiday = await prisma.holiday.update({
      where: { id },
      data: {
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        date: nextDate,
        day: getWeekdayFromDate(nextDate),
        year: body.year ?? (Number(nextDate.slice(0, 4)) || existing.year),
        ...(body.isOptional !== undefined ? { isOptional: body.isOptional } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        updatedBy: actor,
        branches: { set: nextBranchIds.map((bId) => ({ id: bId })) },
      },
      include: { branches: true },
    });

    invalidateCache("leaves:holidays");
    emitDataChange("LEAVES_UPDATED");
    await recordAuditLog({
      req,
      action: "Holiday Updated",
      module: "Leaves",
      recordId: holiday.id,
      details: `Updated holiday ${holiday.name} (${holiday.date}, ${holiday.status})`,
    });

    res.json({
      success: true,
      data: {
        id: holiday.id,
        name: holiday.name,
        date: holiday.date,
        day: holiday.day,
        year: holiday.year,
        isOptional: holiday.isOptional,
        status: holiday.status,
        applicableBranchIds: holiday.branches.map((b) => b.id),
        createdBy: holiday.createdBy,
        updatedBy: holiday.updatedBy,
        createdAt: holiday.createdAt,
        updatedAt: holiday.updatedAt,
      },
    });
  })
);

leavesRouter.delete(
  "/holidays/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = await prisma.holiday.findUnique({ where: { id } });
    await prisma.holiday.delete({ where: { id } });
    invalidateCache("leaves:holidays");
    emitDataChange("LEAVES_UPDATED");
    await recordAuditLog({
      req,
      action: "Holiday Deleted",
      module: "Leaves",
      recordId: id,
      details: `Deleted holiday ${existing?.name || id} (${existing?.date || ""})`,
    });
    res.json({ success: true, data: { deleted: true } });
  })
);

// --- YEAR-END EL CARRY FORWARD (2027 POLICY) ---
leavesRouter.post(
  "/carry-forward",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const elType = await prisma.leaveType.findFirst({ where: { code: "EL" } });
    if (!elType) {
      throw new ApiError(404, "Earned Leave (EL) type not found.");
    }

    const balances = await prisma.leaveBalance.findMany({
      where: { leaveTypeId: elType.id },
      include: { employee: true },
    });

    const targetYear = new Date().getFullYear();
    let updatedCount = 0;

    for (const bal of balances) {
      const joinDate = new Date(bal.employee.joiningDate);
      const joinedAfterJune =
        !Number.isNaN(joinDate.getTime()) &&
        joinDate.getFullYear() === targetYear &&
        joinDate.getMonth() >= 6; // July (6) or later

      const carried = Math.min(bal.available, 9);

      await prisma.leaveBalance.update({
        where: { id: bal.id },
        data: {
          accumulated: carried,
          allocated: 0,
          used: 0,
          pending: 0,
          available: carried,
        },
      });
      updatedCount++;
    }

    await recordAuditLog({
      req,
      action: "EL Year-End Carry Forward",
      module: "Leaves",
      recordId: elType.id,
      details: `Processed EL carry-forward for ${updatedCount} employee(s) under 2027 policy.`,
    });

    res.json({ success: true, data: { processed: updatedCount } });
  })
);

// --- LEAVE REQUESTS ---
leavesRouter.post(
  "/requests",
  validate({ body: createLeaveRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body;
    const employeeId = body.employeeId || req.user?.employeeId;
    if (!employeeId) {
      throw new ApiError(400, "employeeId is required");
    }

    const leaveType = await prisma.leaveType.findUnique({ where: { id: body.leaveTypeId } });
    if (!leaveType) {
      throw new ApiError(404, "Leave type not found");
    }

    // Prevent duplicate/overlapping leave applications (allow opposite half-day session; allow re-apply if rejected)
    const overlappingLeaves = await prisma.leaveRequest.findMany({
      where: {
        employeeId,
        status: { in: ["PENDING", "APPROVED"] },
        fromDate: { lte: body.toDate },
        toDate: { gte: body.fromDate },
      },
      select: {
        id: true,
        isHalfDay: true,
        halfDaySession: true,
        status: true,
      },
    });

    for (const existing of overlappingLeaves) {
      if (!existing.isHalfDay || !body.isHalfDay) {
        throw new ApiError(409, "You already have a pending or approved leave for this date");
      }
      if (!existing.halfDaySession || !body.halfDaySession || existing.halfDaySession === body.halfDaySession) {
        throw new ApiError(409, "You already have a pending or approved half-day leave for this session");
      }
    }

    const validation = await validateGryphonLeaveApplication({
      employeeId,
      leaveTypeId: body.leaveTypeId,
      fromDate: body.fromDate,
      toDate: body.toDate,
      daysCount: body.days,
      reason: body.reason,
      attachmentUrl: body.attachmentUrl,
    });
    if (!validation.valid) {
      throw new ApiError(400, validation.error || "Leave application violates company policy");
    }

    const created = await prisma.$transaction(async (tx) => {
      const [balance] = await tx.$queryRaw<
        Array<{ id: string; available: number; pending: number; used: number; accumulated: number | null }>
      >`
        SELECT id, available, pending, used, accumulated
        FROM "LeaveBalance"
        WHERE "employeeId" = ${employeeId} AND "leaveTypeId" = ${body.leaveTypeId}
        FOR UPDATE
      `;

      if (leaveType.isPaid) {
        if (!balance || balance.available < body.days) {
          throw new ApiError(
            400,
            `Insufficient ${leaveType.name} balance. Available: ${balance?.available ?? 0} day(s), Requested: ${body.days}.`
          );
        }
        await tx.leaveBalance.update({
          where: { id: balance.id },
          data: {
            pending: balance.pending + body.days,
            available: balance.available - body.days,
          },
        });
      }

      return tx.leaveRequest.create({
        data: {
          employeeId,
          leaveTypeId: body.leaveTypeId,
          fromDate: body.fromDate,
          toDate: body.toDate,
          days: body.days,
          isHalfDay: body.isHalfDay,
          halfDaySession: body.halfDaySession ?? null,
          reason: body.reason,
          status: "PENDING",
          appliedDate: new Date().toISOString().split("T")[0],
        },
      });
    });

    emitDataChange("LEAVES_UPDATED", { employeeId });
    await recordAuditLog({
      req,
      action: "Leave Applied",
      module: "Leaves",
      recordId: created.id,
      details: `${employeeId} applied for ${body.days} day(s) of ${leaveType.code}`,
    });

    res.status(201).json({ success: true, data: created });
  })
);

leavesRouter.post(
  "/requests/:id/review",
  validate({ body: reviewLeaveRequestSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { decision, rejectionReason } = req.body as {
      decision: "APPROVED" | "REJECTED";
      rejectionReason?: string;
    };

    const leaveReq = await prisma.leaveRequest.findUnique({
      where: { id },
      include: { leaveType: true },
    });
    if (!leaveReq) {
      throw new ApiError(404, "Leave request not found");
    }
    if (leaveReq.status !== "PENDING") {
      throw new ApiError(409, "Leave request has already been reviewed");
    }

    const allowed = await canReviewEmployeeLeave(req, leaveReq.employeeId);
    if (!allowed) {
      throw new ApiError(403, "Only the reporting manager or HR Admin can review this leave request");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextReq = await tx.leaveRequest.update({
        where: { id },
        data: {
          status: decision,
          reviewedBy: req.user?.email || "Reviewer",
          reviewedAt: new Date().toISOString(),
          rejectionReason: decision === "REJECTED" ? (rejectionReason ?? "Declined") : null,
        },
      });

      if (leaveReq.leaveType.isPaid) {
        const [balance] = await tx.$queryRaw<
          Array<{ id: string; available: number; pending: number; used: number; accumulated: number | null }>
        >`
          SELECT id, available, pending, used, accumulated
          FROM "LeaveBalance"
          WHERE "employeeId" = ${leaveReq.employeeId} AND "leaveTypeId" = ${leaveReq.leaveTypeId}
          FOR UPDATE
        `;
        if (balance) {
          if (decision === "APPROVED") {
            const fromAcc = Math.min(balance.accumulated ?? 0, leaveReq.days);
            const fromCurrent = leaveReq.days - fromAcc;
            await tx.leaveBalance.update({
              where: { id: balance.id },
              data: {
                pending: Math.max(0, balance.pending - leaveReq.days),
                accumulated: Math.max(0, (balance.accumulated ?? 0) - fromAcc),
                used: balance.used + fromCurrent,
              },
            });
          } else {
            await tx.leaveBalance.update({
              where: { id: balance.id },
              data: {
                pending: Math.max(0, balance.pending - leaveReq.days),
                available: balance.available + leaveReq.days,
              },
            });
          }
        }
      }

      if (decision === "APPROVED") {
        const [emp, lt, fallbackShift] = await Promise.all([
          tx.employee.findUnique({ where: { id: leaveReq.employeeId }, select: { shiftId: true } }),
          tx.leaveType.findUnique({ where: { id: leaveReq.leaveTypeId }, select: { code: true, name: true } }),
          tx.shift.findFirst({ select: { id: true } }),
        ]);
        const shiftId = emp?.shiftId ?? fallbackShift?.id;
        if (shiftId) {
          const codeStr = String(lt?.code || lt?.name || "").toUpperCase();
          const attStatus =
            codeStr.includes("LWP") || codeStr.includes("LOP") || codeStr.includes("LOSS OF PAY")
              ? "ABSENT"
              : "LEAVE";
          const start = new Date(`${String(leaveReq.fromDate).slice(0, 10)}T00:00:00Z`);
          const end = new Date(`${String(leaveReq.toDate).slice(0, 10)}T00:00:00Z`);
          for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
            const ds = d.toISOString().slice(0, 10);
            await tx.attendanceRecord.upsert({
              where: { employeeId_date: { employeeId: leaveReq.employeeId, date: ds } },
              update: { status: attStatus as any },
              create: { employeeId: leaveReq.employeeId, date: ds, shiftId, status: attStatus as any },
            });
          }
        }
      }

      return nextReq;
    });

    emitDataChange("LEAVES_UPDATED", { employeeId: leaveReq.employeeId });
    await recordAuditLog({
      req,
      action: `Leave ${decision}`,
      module: "Leaves",
      recordId: id,
      details: `Leave request ${id} for ${leaveReq.employeeId}: ${decision}`,
    });

    res.json({ success: true, data: updated });
  })
);

leavesRouter.post(
  "/attachments/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, fileName, mimeType, dataUrl } = (req.body || {}) as {
      employeeId?: string;
      fileName?: string;
      mimeType?: string;
      dataUrl?: string;
    };

    if (!dataUrl?.trim()) {
      throw new ApiError(400, "dataUrl is required");
    }

    const resolvedEmpId = employeeId || req.user?.employeeId || req.user?.userId || "unknown";
    const saved = await saveUploadedOnboardingFile({
      req,
      employeeId: resolvedEmpId,
      fileName: fileName?.trim() || `leave-attachment-${Date.now()}.pdf`,
      mimeType: mimeType || "application/octet-stream",
      dataUrl,
      folderPrefix: "leave-attachments",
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


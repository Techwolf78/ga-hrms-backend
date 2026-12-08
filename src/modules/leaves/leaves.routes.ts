import { Router, Request, Response } from "express";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
import { validateGryphonLeaveApplication } from "./leaves.rules";
import {
  createHolidaySchema,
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
    const [leaveTypes, leaveBalances, leaveRequests, holidays] = await Promise.all([
      prisma.leaveType.findMany({ orderBy: { code: "asc" } }),
      prisma.leaveBalance.findMany(),
      prisma.leaveRequest.findMany({ orderBy: { appliedDate: "desc" } }),
      prisma.holiday.findMany({ include: { branches: true }, orderBy: { date: "asc" } }),
    ]);

    const mappedHolidays = holidays.map((h) => ({
      id: h.id,
      name: h.name,
      date: h.date,
      day: h.day,
      isOptional: h.isOptional,
      applicableBranches: h.branches.map((b) => b.id),
    }));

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

// --- HOLIDAYS ---
leavesRouter.post(
  "/holidays",
  requirePermission("org:write"),
  validate({ body: createHolidaySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { name, date, day, isOptional, branchIds } = req.body as {
      name: string;
      date: string;
      day: string;
      isOptional: boolean;
      branchIds?: string[];
    };
    const holiday = await prisma.holiday.create({
      data: {
        name,
        date,
        day,
        isOptional,
        ...(branchIds && branchIds.length > 0
          ? { branches: { connect: branchIds.map((id) => ({ id })) } }
          : {}),
      },
      include: { branches: true },
    });
    await recordAuditLog({
      req,
      action: "Holiday Added",
      module: "Leaves",
      recordId: holiday.id,
      details: `Added holiday ${holiday.name} (${holiday.date})`,
    });
    res.status(201).json({
      success: true,
      data: {
        id: holiday.id,
        name: holiday.name,
        date: holiday.date,
        day: holiday.day,
        isOptional: holiday.isOptional,
        applicableBranches: holiday.branches.map((b) => b.id),
      },
    });
  })
);

leavesRouter.delete(
  "/holidays/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await prisma.holiday.delete({ where: { id } });
    res.json({ success: true, data: { deleted: true } });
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
      const balance = await tx.leaveBalance.findUnique({
        where: { employeeId_leaveTypeId: { employeeId, leaveTypeId: body.leaveTypeId } },
      });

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
        const balance = await tx.leaveBalance.findUnique({
          where: {
            employeeId_leaveTypeId: {
              employeeId: leaveReq.employeeId,
              leaveTypeId: leaveReq.leaveTypeId,
            },
          },
        });
        if (balance) {
          if (decision === "APPROVED") {
            await tx.leaveBalance.update({
              where: { id: balance.id },
              data: {
                pending: Math.max(0, balance.pending - leaveReq.days),
                used: balance.used + leaveReq.days,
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

      return nextReq;
    });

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


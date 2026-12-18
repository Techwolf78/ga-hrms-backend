import { Router, Request, Response } from "express";
import { AttendanceStatus, PunchSource, PunchType } from "@prisma/client";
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
import { evaluateGryphonAttendance } from "./attendance.rules";
import {
  biometricSyncSchema,
  createRegularizationSchema,
  createShiftSchema,
  punchSchema,
  reviewRegularizationSchema,
  updateShiftSchema,
} from "./attendance.schema";

export const attendanceRouter = Router();
attendanceRouter.use(authenticate);

function parseTimeToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (Number.isFinite(h) ? h : 9) * 60 + (Number.isFinite(m) ? m : 0);
}

function computeWorkingHours(firstIn?: string | null, lastOut?: string | null): number {
  if (!firstIn || !lastOut) return 0;
  const diff = Math.max(0, parseTimeToMinutes(lastOut) - parseTimeToMinutes(firstIn));
  return Number((diff / 60).toFixed(2));
}

async function canReviewEmployeeRequest(req: Request, targetEmployeeId: string): Promise<boolean> {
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

// Bootstrap shifts, attendance records (last 30 days), and regularizations
attendanceRouter.get(
  "/bootstrap",
  asyncHandler(async (req: Request, res: Response) => {
    const monthParam =
      typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month)
        ? req.query.month
        : null;

    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const authUser = (req as Request & { user?: { role?: string; employeeId?: string } }).user;
    const isEmployeeOnly = authUser?.role === "EMPLOYEE" && Boolean(authUser.employeeId);

    const [shifts, attendanceRecords, regularizations] = await Promise.all([
      getOrSetCache("shifts:all", 5 * 60 * 1000, () =>
        prisma.shift.findMany({ orderBy: { name: "asc" } })
      ),
      prisma.attendanceRecord.findMany({
        where: {
          ...(monthParam ? { date: { startsWith: monthParam } } : { date: { gte: thirtyDaysAgo } }),
          ...(isEmployeeOnly ? { employeeId: authUser!.employeeId } : {}),
        },
        include: { punches: true },
        orderBy: { date: "desc" },
        take: isEmployeeOnly ? 100 : monthParam ? 2000 : 1000,
      }),
      prisma.attendanceRegularization.findMany({
        where: isEmployeeOnly ? { employeeId: authUser!.employeeId } : undefined,
        orderBy: { appliedDate: "desc" },
        take: 500,
      }),
    ]);

    res.json({
      success: true,
      data: {
        shifts,
        attendanceRecords,
        regularizations,
      },
    });
  })
);

// --- SHIFTS ---
attendanceRouter.post(
  "/shifts",
  requirePermission("org:write"),
  validate({ body: createShiftSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const shift = await prisma.shift.create({ data: req.body });
    invalidateCache("shifts:");
    emitDataChange("ATTENDANCE_UPDATED");
    await recordAuditLog({
      req,
      action: "Shift Created",
      module: "Attendance",
      recordId: shift.id,
      details: `Created shift ${shift.name} (${shift.startTime} - ${shift.endTime})`,
    });
    res.status(201).json({ success: true, data: shift });
  })
);

attendanceRouter.patch(
  "/shifts/:id",
  requirePermission("org:write"),
  validate({ body: updateShiftSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const shift = await prisma.shift.update({ where: { id }, data: req.body });
    invalidateCache("shifts:");
    emitDataChange("ATTENDANCE_UPDATED");
    await recordAuditLog({
      req,
      action: "Shift Updated",
      module: "Attendance",
      recordId: shift.id,
      details: `Updated shift ${shift.name}`,
    });
    res.json({ success: true, data: shift });
  })
);

attendanceRouter.delete(
  "/shifts/:id",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = await prisma.shift.findUnique({ where: { id } });
    if (!existing) {
      throw new ApiError(404, "Shift not found");
    }

    const assignedCount = await prisma.employee.count({ where: { shiftId: id } });
    if (assignedCount > 0) {
      throw new ApiError(
        409,
        `Cannot delete "${existing.name}" while ${assignedCount} employee(s) are assigned to it. Reassign them first.`
      );
    }

    const fallbackShift = await prisma.shift.findFirst({ where: { id: { not: id } } });
    if (fallbackShift) {
      await prisma.attendanceRecord.updateMany({
        where: { shiftId: id },
        data: { shiftId: fallbackShift.id },
      });
    }

    await prisma.shift.delete({ where: { id } });

    await recordAuditLog({
      req,
      action: "Shift Deleted",
      module: "Attendance",
      recordId: id,
      details: `Deleted shift ${existing.name} (${existing.code})`,
    });

    res.json({ success: true, data: { deleted: true } });
  })
);

// --- WEB / MOBILE PUNCH ---
attendanceRouter.post(
  "/punch",
  validate({ body: punchSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body as {
      employeeId?: string;
      type: PunchType;
      source: PunchSource;
      location?: string;
      date?: string;
      time?: string;
    };

    const targetEmployeeId = body.employeeId || req.user?.employeeId;
    if (!targetEmployeeId) {
      throw new ApiError(400, "employeeId is required");
    }

    const isHr = req.user ? hasPermission(req.user.role, "employees:write") : false;
    if (!isHr && req.user?.employeeId !== targetEmployeeId) {
      throw new ApiError(403, "Cannot record punch for another employee");
    }

    const emp = await prisma.employee.findUnique({
      where: { id: targetEmployeeId },
      include: { shift: true },
    });
    if (!emp) {
      throw new ApiError(404, "Employee not found");
    }

    const now = new Date();
    const dateStr = body.date || now.toISOString().split("T")[0];
    const timeStr = body.time || now.toTimeString().slice(0, 5);

    const record = await prisma.$transaction(async (tx) => {
      const existing = await tx.attendanceRecord.findUnique({
        where: { employeeId_date: { employeeId: emp.id, date: dateStr } },
        include: { punches: true },
      });

      if (!existing) {
        const companySettings = await prisma.companySettings.findFirst();
        const policy = ((companySettings as any)?.attendancePolicy as {
          lateMarkAllowedTill?: string;
          daySchedules?: Record<string, { enabled?: boolean; startTime?: string; endTime?: string }>;
        } | null) ?? null;
        const dayKeys = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
        const dayKey = dayKeys[new Date(`${dateStr}T00:00:00Z`).getUTCDay()] || "MON";
        const dayCfg = policy?.daySchedules?.[dayKey];
        const shiftStartStr = dayCfg?.startTime || emp.shift.startTime || "";
        const graceMins = companySettings?.gracePeriodMinutes ?? 0;
        const punchMins = parseTimeToMinutes(timeStr);
        const lateMinutes =
          body.type === "IN" && shiftStartStr && punchMins > parseTimeToMinutes(shiftStartStr) + graceMins
            ? punchMins - parseTimeToMinutes(shiftStartStr)
            : 0;

        let status: AttendanceStatus = "PRESENT";
        if (lateMinutes > 0) {
          const cutoffStr = policy?.lateMarkAllowedTill?.trim();
          const cutoffMins = cutoffStr ? parseTimeToMinutes(cutoffStr) : null;
          status = cutoffMins !== null && punchMins > cutoffMins ? "HALF_DAY" : "LATE";
        }

        return tx.attendanceRecord.create({
          data: {
            employeeId: emp.id,
            date: dateStr,
            shiftId: emp.shiftId,
            firstIn: body.type === "IN" ? timeStr : null,
            lastOut: body.type === "OUT" ? timeStr : null,
            workingHours: 0,
            lateMinutes,
            status,
            punches: {
              create: {
                date: dateStr,
                time: timeStr,
                type: body.type,
                source: body.source,
                location: body.location ?? "Web Portal",
              },
            },
          },
          include: { punches: true },
        });
      }

      const nextFirstIn = existing.firstIn || (body.type === "IN" ? timeStr : null);
      const nextLastOut = body.type === "OUT" ? timeStr : existing.lastOut;
      const workingHours = computeWorkingHours(nextFirstIn, nextLastOut);
      let nextStatus: AttendanceStatus = existing.status;
      if (body.type === "OUT" && workingHours > 0 && workingHours < emp.shift.halfDayThresholdHours) {
        nextStatus = "HALF_DAY";
      }

      return tx.attendanceRecord.update({
        where: { id: existing.id },
        data: {
          firstIn: nextFirstIn,
          lastOut: nextLastOut,
          workingHours,
          status: nextStatus,
          punches: {
            create: {
              date: dateStr,
              time: timeStr,
              type: body.type,
              source: body.source,
              location: body.location ?? "Web Portal",
            },
          },
        },
        include: { punches: true },
      });
    });

    emitDataChange("ATTENDANCE_UPDATED", { employeeId: emp.id, date: dateStr });
    res.json({ success: true, data: record });
  })
);

// --- BIOMETRIC BATCH SYNC (ESSL) ---
attendanceRouter.post(
  "/biometric-sync",
  requirePermission("employees:write"),
  validate({ body: biometricSyncSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { punches } = req.body as {
      punches: Array<{ employeeCode: string; date: string; time: string; type: PunchType; location?: string }>;
    };

    let synced = 0;
    for (const p of punches) {
      const emp = await prisma.employee.findUnique({
        where: { employeeCode: p.employeeCode },
        include: { shift: true },
      });
      if (!emp) continue;

      const existing = await prisma.attendanceRecord.findUnique({
        where: { employeeId_date: { employeeId: emp.id, date: p.date } },
      });

      if (!existing) {
        await prisma.attendanceRecord.create({
          data: {
            employeeId: emp.id,
            date: p.date,
            shiftId: emp.shiftId,
            firstIn: p.type === "IN" ? p.time : null,
            lastOut: p.type === "OUT" ? p.time : null,
            workingHours: 0,
            lateMinutes: 0,
            status: "PRESENT",
            punches: {
              create: {
                date: p.date,
                time: p.time,
                type: p.type,
                source: "BIOMETRIC_DEVICE",
                location: p.location ?? "ESSL Biometric Terminal",
              },
            },
          },
        });
      } else {
        const nextFirstIn = existing.firstIn || (p.type === "IN" ? p.time : null);
        const nextLastOut = p.type === "OUT" ? p.time : existing.lastOut;
        await prisma.attendanceRecord.update({
          where: { id: existing.id },
          data: {
            firstIn: nextFirstIn,
            lastOut: nextLastOut,
            workingHours: computeWorkingHours(nextFirstIn, nextLastOut),
            punches: {
              create: {
                date: p.date,
                time: p.time,
                type: p.type,
                source: "BIOMETRIC_DEVICE",
                location: p.location ?? "ESSL Biometric Terminal",
              },
            },
          },
        });
      }
      synced += 1;
    }

    if (synced > 0) {
      emitDataChange("ATTENDANCE_UPDATED");
    }
    await recordAuditLog({
      req,
      action: "Biometric Attendance Synced",
      module: "Attendance",
      details: `Synced ${synced} ESSL biometric punch records`,
    });

    res.json({ success: true, data: { synced } });
  })
);

// --- REGULARIZATIONS ---
attendanceRouter.post(
  "/regularizations",
  validate({ body: createRegularizationSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const body = req.body;
    const employeeId = body.employeeId || req.user?.employeeId;
    if (!employeeId) {
      throw new ApiError(400, "employeeId is required");
    }

    const existingAtt = await prisma.attendanceRecord.findUnique({
      where: { employeeId_date: { employeeId, date: body.date } },
      select: { firstIn: true, lastOut: true, status: true },
    });

    const reg = await prisma.attendanceRegularization.create({
      data: {
        employeeId,
        date: body.date,
        missingPunchType: body.missingPunchType,
        requestedTime: body.requestedTime,
        reason: body.reason,
        status: "PENDING",
        appliedDate: new Date().toISOString().split("T")[0],
        originalFirstIn: existingAtt?.firstIn ?? null,
        originalLastOut: existingAtt?.lastOut ?? null,
        originalStatus: existingAtt?.status ?? null,
      },
    });

    emitDataChange("ATTENDANCE_UPDATED", { employeeId, date: body.date });
    res.status(201).json({ success: true, data: reg });
  })
);

attendanceRouter.post(
  "/regularizations/:id/review",
  validate({ body: reviewRegularizationSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const { decision, comments } = req.body as { decision: "APPROVED" | "REJECTED"; comments?: string };

    const reg = await prisma.attendanceRegularization.findUnique({ where: { id } });
    if (!reg) {
      throw new ApiError(404, "Regularization request not found");
    }
    if (reg.status !== "PENDING") {
      throw new ApiError(409, "Regularization request has already been reviewed");
    }

    const allowed = await canReviewEmployeeRequest(req, reg.employeeId);
    if (!allowed) {
      throw new ApiError(403, "Only the reporting manager or HR Admin can review this request");
    }

    const updated = await prisma.$transaction(async (tx) => {
      const nextReg = await tx.attendanceRegularization.update({
        where: { id },
        data: {
          status: decision,
          approvedBy: req.user?.email || "Reviewer",
          comments: comments ?? null,
        },
      });

      if (decision === "APPROVED") {
        const emp = await tx.employee.findUnique({ where: { id: reg.employeeId } });
        if (emp) {
          const existingAtt = await tx.attendanceRecord.findUnique({
            where: { employeeId_date: { employeeId: emp.id, date: reg.date } },
          });

          if (reg.originalStatus === null && existingAtt) {
            await tx.attendanceRegularization.update({
              where: { id },
              data: {
                originalFirstIn: existingAtt.firstIn,
                originalLastOut: existingAtt.lastOut,
                originalStatus: existingAtt.status,
              },
            });
          }

          if (existingAtt) {
            const firstIn = reg.missingPunchType === "IN" ? reg.requestedTime : existingAtt.firstIn || "09:30";
            const lastOut = reg.missingPunchType === "OUT" ? reg.requestedTime : existingAtt.lastOut || "18:30";
            await tx.attendanceRecord.update({
              where: { id: existingAtt.id },
              data: {
                firstIn,
                lastOut,
                workingHours: computeWorkingHours(firstIn, lastOut),
                status: "PRESENT",
                regularizationId: reg.id,
              },
            });
          } else {
            await tx.attendanceRecord.create({
              data: {
                employeeId: emp.id,
                date: reg.date,
                shiftId: emp.shiftId,
                firstIn: reg.missingPunchType === "OUT" ? "09:30" : reg.requestedTime,
                lastOut: reg.missingPunchType === "IN" ? "18:30" : reg.requestedTime,
                workingHours: 8,
                lateMinutes: 0,
                status: "PRESENT",
                regularizationId: reg.id,
              },
            });
          }
        }
      }

      return nextReg;
    });

    emitDataChange("ATTENDANCE_UPDATED", { employeeId: reg.employeeId, date: reg.date });
    await recordAuditLog({
      req,
      action: `Regularization ${decision}`,
      module: "Attendance",
      recordId: id,
      details: `Regularization for ${reg.employeeId} on ${reg.date}: ${decision}`,
    });

    res.json({ success: true, data: updated });
  })
);

// Bulk import raw device logs (e.g. TSV/XLS export from biometric device)
attendanceRouter.post(
  "/import-logs",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const logs = Array.isArray(req.body?.logs) ? req.body.logs : [];
    if (logs.length === 0) {
      res.status(400).json({ success: false, message: "No logs provided" });
      return;
    }

    const employees = await prisma.employee.findMany({
      include: { shift: true },
    });
    const empByCode = new Map(
      employees.map((e) => [e.employeeCode.trim().toUpperCase(), e])
    );

    const defaultShift = await prisma.shift.findFirst();

    // Group logs by (employeeId, date)
    const grouped = new Map<
      string,
      {
        employee: (typeof employees)[number];
        date: string;
        punches: { time: string; attState?: string; deviceName?: string }[];
      }
    >();
    const unmatchedCodes = new Set<string>();

    for (const row of logs) {
      const code = String(row.employeeCode || "").trim().toUpperCase();
      const date = String(row.date || "").trim();
      const time = String(row.time || "").trim();
      if (!code || !date || !time) continue;

      const emp = empByCode.get(code);
      if (!emp) {
        unmatchedCodes.add(code);
        continue;
      }

      const key = `${emp.id}__${date}`;
      if (!grouped.has(key)) {
        grouped.set(key, { employee: emp, date, punches: [] });
      }
      grouped.get(key)!.punches.push({
        time,
        attState: row.attState,
        deviceName: row.deviceName,
      });
    }

    let importedRecords = 0;
    let totalPunches = 0;

    // Sort chronologically by date so monthly late counters evaluate in order
    const sortedGroups = Array.from(grouped.values()).sort((a, b) =>
      a.date.localeCompare(b.date)
    );

    for (const { employee, date, punches } of sortedGroups) {
      const sorted = [...punches].sort((a, b) => a.time.localeCompare(b.time));
      const firstIn = sorted[0].time;
      const lastOut = sorted.length > 1 ? sorted[sorted.length - 1].time : null;
      const workingHours = lastOut ? computeWorkingHours(firstIn, lastOut) : 0;

      const shift = employee.shift || defaultShift;
      const shiftId = shift?.id || employee.shiftId;

      const evaluated = await evaluateGryphonAttendance({
        employeeId: employee.id,
        date,
        firstIn,
      });

      const record = await prisma.attendanceRecord.upsert({
        where: { employeeId_date: { employeeId: employee.id, date } },
        create: {
          employeeId: employee.id,
          date,
          shiftId,
          firstIn,
          lastOut,
          workingHours,
          lateMinutes: evaluated.lateMinutes,
          status: evaluated.status,
        },
        update: {
          firstIn,
          lastOut,
          workingHours,
          lateMinutes: evaluated.lateMinutes,
          status: evaluated.status,
        },
      });

      // Replace punches for this record with imported punches
      await prisma.punchLog.deleteMany({
        where: { attendanceRecordId: record.id },
      });

      await prisma.punchLog.createMany({
        data: sorted.map((p, idx) => ({
          attendanceRecordId: record.id,
          date,
          time: p.time,
          type:
            p.attState?.toLowerCase().includes("out") || (sorted.length > 1 && idx === sorted.length - 1)
              ? "OUT"
              : "IN",
          source: "BIOMETRIC_DEVICE",
          location: p.deviceName || "Biometric Device",
        })),
      });

      importedRecords++;
      totalPunches += sorted.length;
    }

    await recordAuditLog({
      req,
      action: "Import Attendance Logs",
      module: "Attendance",
      recordId: "BULK_IMPORT",
      details: `Imported ${importedRecords} attendance records (${totalPunches} punches). Unmatched codes: ${unmatchedCodes.size}`,
    });

    res.json({
      success: true,
      data: {
        importedRecords,
        totalPunches,
        unmatchedCodes: Array.from(unmatchedCodes),
      },
    });
  })
);

// --- ATTENDANCE LOGS (Admin & Super Admin only) ---
attendanceRouter.get(
  "/logs",
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.user || !["SUPER_ADMIN", "HR_ADMIN"].includes(req.user.role)) {
      throw new ApiError(403, "Only Admin or Super Admin can view attendance logs");
    }

    const month = typeof req.query.month === "string" ? req.query.month.trim() : undefined;
    const date = typeof req.query.date === "string" ? req.query.date.trim() : undefined;
    const employeeId = typeof req.query.employeeId === "string" ? req.query.employeeId.trim() : undefined;
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

    const recordWhere: {
      employeeId?: string;
      date?: string | { startsWith: string };
    } = {};

    if (employeeId) recordWhere.employeeId = employeeId;
    if (date) {
      recordWhere.date = date;
    } else if (month) {
      recordWhere.date = { startsWith: month };
    }

    const [logs, total] = await Promise.all([
      prisma.punchLog.findMany({
        where: { attendanceRecord: recordWhere },
        include: {
          attendanceRecord: {
            select: {
              id: true,
              date: true,
              employeeId: true,
              firstIn: true,
              lastOut: true,
              status: true,
              employee: {
                select: {
                  id: true,
                  employeeCode: true,
                  firstName: true,
                  lastName: true,
                  departmentId: true,
                },
              },
            },
          },
        },
        orderBy: [{ attendanceRecord: { date: "desc" } }, { time: "desc" }],
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.punchLog.count({
        where: { attendanceRecord: recordWhere },
      }),
    ]);

    res.json({
      success: true,
      data: logs,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  })
);

// --- ATTENDANCE LOG SUMMARY (Users see full logs for current month; firstIn/lastOut only for other months) ---
attendanceRouter.get(
  "/summary",
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      throw new ApiError(401, "Authentication required");
    }

    const isAdmin = ["SUPER_ADMIN", "HR_ADMIN"].includes(req.user.role);
    const currentMonth = new Date().toISOString().slice(0, 7);
    const requestedMonth =
      typeof req.query.month === "string" && /^\d{4}-\d{2}$/.test(req.query.month.trim())
        ? req.query.month.trim()
        : currentMonth;

    const isCurrentMonth = requestedMonth === currentMonth;
    const includeFullLogs = isAdmin || isCurrentMonth;

    let targetEmployeeId: string | undefined =
      typeof req.query.employeeId === "string" ? req.query.employeeId.trim() : undefined;

    if (!isAdmin) {
      if (targetEmployeeId && targetEmployeeId !== req.user.employeeId) {
        if (req.user.role === "MANAGER" && req.user.employeeId) {
          const directReport = await prisma.employee.findFirst({
            where: { id: targetEmployeeId, managerId: req.user.employeeId },
            select: { id: true },
          });
          if (!directReport) {
            throw new ApiError(403, "You can only view attendance summary for yourself or your direct reports");
          }
        } else {
          throw new ApiError(403, "You can only view your own attendance summary");
        }
      } else {
        targetEmployeeId = req.user.employeeId ?? undefined;
      }

      if (!targetEmployeeId) {
        throw new ApiError(400, "Employee profile not linked to user");
      }
    }

    const records = await prisma.attendanceRecord.findMany({
      where: {
        ...(targetEmployeeId ? { employeeId: targetEmployeeId } : {}),
        date: { startsWith: requestedMonth },
      },
      include: {
        punches: includeFullLogs ? { orderBy: { time: "asc" } } : false,
        employee: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
          },
        },
      },
      orderBy: { date: "desc" },
    });

    const summary = records.reduce(
      (acc, rec) => {
        acc.totalDays += 1;
        acc.totalWorkingHours = Number((acc.totalWorkingHours + rec.workingHours).toFixed(2));
        if (rec.status === "PRESENT") acc.presentDays += 1;
        else if (rec.status === "ABSENT") acc.absentDays += 1;
        else if (rec.status === "HALF_DAY") acc.halfDays += 1;
        else if (rec.status === "LATE") acc.lateDays += 1;
        else if (rec.status === "LEAVE") acc.leaveDays += 1;
        return acc;
      },
      {
        month: requestedMonth,
        isCurrentMonth,
        includeFullLogs,
        totalDays: 0,
        presentDays: 0,
        absentDays: 0,
        halfDays: 0,
        lateDays: 0,
        leaveDays: 0,
        totalWorkingHours: 0,
      }
    );

    const formattedRecords = records.map((rec) => ({
      id: rec.id,
      employeeId: rec.employeeId,
      employee: rec.employee,
      date: rec.date,
      shiftId: rec.shiftId,
      firstIn: rec.firstIn,
      lastOut: rec.lastOut,
      workingHours: rec.workingHours,
      lateMinutes: rec.lateMinutes,
      status: rec.status,
      regularizationId: rec.regularizationId,
      punches: includeFullLogs ? rec.punches : [],
    }));

    res.json({
      success: true,
      data: {
        summary,
        records: formattedRecords,
      },
    });
  })
);

// --- LIST REGULARIZATIONS (Pending until reporting manager / HR Admin approves) ---
attendanceRouter.get(
  "/regularizations",
  asyncHandler(async (req: Request, res: Response) => {
    if (!req.user) {
      throw new ApiError(401, "Authentication required");
    }

    const isAdmin = ["SUPER_ADMIN", "HR_ADMIN"].includes(req.user.role);
    const status = typeof req.query.status === "string" ? req.query.status.trim() : undefined;
    const month = typeof req.query.month === "string" ? req.query.month.trim() : undefined;
    const employeeId = typeof req.query.employeeId === "string" ? req.query.employeeId.trim() : undefined;

    const where: Record<string, unknown> = {};
    if (status) where.status = status;
    if (month) where.date = { startsWith: month };

    if (isAdmin) {
      if (employeeId) where.employeeId = employeeId;
    } else if (req.user.role === "MANAGER" && req.user.employeeId) {
      const team = await prisma.employee.findMany({
        where: { managerId: req.user.employeeId },
        select: { id: true },
      });
      const allowedIds = [req.user.employeeId, ...team.map((e) => e.id)];
      if (employeeId) {
        if (!allowedIds.includes(employeeId)) {
          throw new ApiError(403, "You can only view regularizations for yourself or your direct reports");
        }
        where.employeeId = employeeId;
      } else {
        where.employeeId = { in: allowedIds };
      }
    } else {
      if (!req.user.employeeId) {
        throw new ApiError(400, "Employee profile not linked to user");
      }
      where.employeeId = req.user.employeeId;
    }

    const regularizations = await prisma.attendanceRegularization.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
            managerId: true,
          },
        },
      },
      orderBy: { appliedDate: "desc" },
    });

    res.json({
      success: true,
      data: regularizations,
    });
  })
);

// Recalculate status & lateMinutes for all existing attendance records using Gryphon Academy rules
attendanceRouter.post(
  "/recalculate",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const records = await prisma.attendanceRecord.findMany({
      where: {
        firstIn: { not: null },
        status: { not: "LEAVE" },
      },
      orderBy: { date: "asc" },
    });

    const isStream = req.query.stream === "true";
    if (isStream) {
      res.setHeader("Content-Type", "application/x-ndjson");
      res.setHeader("Cache-Control", "no-cache");
      res.flushHeaders?.();
      res.write(`${JSON.stringify({ processed: 0, total: records.length, updated: 0 })}\n`);
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    let updatedCount = 0;
    let processedCount = 0;
    for (const rec of records) {
      processedCount++;
      if (!rec.firstIn) continue;
      const evaluated = await evaluateGryphonAttendance({
        employeeId: rec.employeeId,
        date: rec.date,
        firstIn: rec.firstIn,
      });

      // Flag past dates that have a Punch IN but no Punch OUT as HALF_DAY instead of PRESENT with 0 hrs
      const finalStatus =
        rec.date < todayStr && !rec.lastOut && evaluated.status === "PRESENT"
          ? "HALF_DAY"
          : evaluated.status;

      if (rec.status !== finalStatus || rec.lateMinutes !== evaluated.lateMinutes) {
        await prisma.attendanceRecord.update({
          where: { id: rec.id },
          data: {
            status: finalStatus,
            lateMinutes: evaluated.lateMinutes,
          },
        });
        updatedCount++;
      }

      if (isStream && (processedCount % 20 === 0 || processedCount === records.length)) {
        res.write(
          `${JSON.stringify({ processed: processedCount, total: records.length, updated: updatedCount })}\n`
        );
      }
    }

    if (updatedCount > 0) {
      emitDataChange("ATTENDANCE_UPDATED");
    }
    await recordAuditLog({
      req,
      action: "Recalculate Attendance Status",
      module: "Attendance",
      recordId: "BULK_RECALCULATE",
      details: `Recalculated ${records.length} records; updated ${updatedCount} records.`,
    });

    if (isStream) {
      res.write(
        `${JSON.stringify({ done: true, processed: records.length, total: records.length, updated: updatedCount })}\n`
      );
      res.end();
      return;
    }

    res.json({
      success: true,
      data: { totalChecked: records.length, updatedCount },
    });
  })
);

const selfRecalcCooldown = new Map<string, number>();

// Employee self-service: recalculate only their own attendance for a given month
attendanceRouter.post(
  "/recalculate-self",
  asyncHandler(async (req: Request, res: Response) => {
    const authUser = (req as Request & { user?: { employeeId?: string } }).user;
    const employeeId = authUser?.employeeId;
    if (!employeeId) {
      throw new ApiError(403, "Employee profile not linked to this account.");
    }

    const now = Date.now();
    const lastRun = selfRecalcCooldown.get(employeeId) ?? 0;
    if (now - lastRun < 30_000) {
      const waitSec = Math.ceil((30_000 - (now - lastRun)) / 1000);
      throw new ApiError(429, `Please wait ${waitSec}s before syncing again.`);
    }
    selfRecalcCooldown.set(employeeId, now);

    const month =
      typeof req.body?.month === "string" && /^\d{4}-\d{2}$/.test(req.body.month)
        ? req.body.month
        : new Date().toISOString().slice(0, 7);

    const lockedPayroll = await prisma.payrollRecord.findUnique({
      where: { employeeId_month: { employeeId, month } },
      select: { status: true },
    });
    if (lockedPayroll?.status === "LOCKED") {
      throw new ApiError(409, `Payroll for ${month} is already finalized.`);
    }

    const records = await prisma.attendanceRecord.findMany({
      where: {
        employeeId,
        date: { startsWith: month },
        firstIn: { not: null },
        status: { notIn: ["LEAVE", "HOLIDAY", "WEEK_OFF"] },
      },
      orderBy: { date: "asc" },
    });

    const todayStr = new Date().toISOString().slice(0, 10);
    let updatedCount = 0;
    for (const rec of records) {
      if (!rec.firstIn) continue;
      const evaluated = await evaluateGryphonAttendance({
        employeeId,
        date: rec.date,
        firstIn: rec.firstIn,
      });

      const finalStatus =
        rec.date < todayStr && !rec.lastOut && evaluated.status === "PRESENT"
          ? "HALF_DAY"
          : evaluated.status;

      if (rec.status !== finalStatus || rec.lateMinutes !== evaluated.lateMinutes) {
        await prisma.attendanceRecord.update({
          where: { id: rec.id },
          data: { status: finalStatus, lateMinutes: evaluated.lateMinutes },
        });
        updatedCount++;
      }
    }

    if (updatedCount > 0) {
      emitDataChange("ATTENDANCE_UPDATED");
    }

    res.json({
      success: true,
      data: { month, totalChecked: records.length, updatedCount },
    });
  })
);

attendanceRouter.post(
  "/selfie-upload",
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
      fileName: fileName?.trim() || `selfie-${Date.now()}.jpg`,
      mimeType: mimeType || "image/jpeg",
      dataUrl,
      folderPrefix: "attendance-selfies",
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

attendanceRouter.post(
  "/admin-override",
  requirePermission("org:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const { employeeId, date, status } = req.body as {
      employeeId?: string;
      date?: string;
      status?: string;
    };
    const allowedStatuses = ["PRESENT", "LATE", "HALF_DAY", "ABSENT", "LEAVE", "HOLIDAY", "WEEK_OFF"];
    if (!employeeId || !date || !status || !allowedStatuses.includes(status)) {
      throw new ApiError(400, "Valid employeeId, date (YYYY-MM-DD), and status are required");
    }
    const emp = await prisma.employee.findUnique({ where: { id: employeeId }, select: { shiftId: true } });
    const fallbackShift = emp?.shiftId ? null : await prisma.shift.findFirst({ select: { id: true } });
    const shiftId = emp?.shiftId ?? fallbackShift?.id;
    if (!shiftId) throw new ApiError(400, "No shift configured for employee");

    const record = await prisma.attendanceRecord.upsert({
      where: { employeeId_date: { employeeId, date } },
      update: { status: status as any },
      create: { employeeId, date, shiftId, status: status as any },
    });
    emitDataChange("ATTENDANCE_UPDATED");
    await recordAuditLog({ req, action: "Attendance Corrected", module: "Attendance", recordId: record.id, details: `Updated attendance for ${employeeId} on ${date} to ${status}` });
    res.json({ success: true, data: record });
  })
);


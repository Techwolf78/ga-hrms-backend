import { Router, Request, Response } from "express";
import { AttendanceStatus, PunchSource, PunchType } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { hasPermission } from "../../config/permissions";
import { authenticate, requirePermission } from "../../middleware/auth";
import { validate } from "../../middleware/validate";
import { ApiError } from "../../utils/apiError";
import { asyncHandler } from "../../utils/asyncHandler";
import { recordAuditLog } from "../../utils/audit";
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

// Bootstrap shifts, attendance records, and regularizations
attendanceRouter.get(
  "/bootstrap",
  asyncHandler(async (_req: Request, res: Response) => {
    const [shifts, attendanceRecords, regularizations] = await Promise.all([
      prisma.shift.findMany({ orderBy: { name: "asc" } }),
      prisma.attendanceRecord.findMany({
        include: { punches: true },
        orderBy: { date: "desc" },
        take: 1000,
      }),
      prisma.attendanceRegularization.findMany({
        orderBy: { appliedDate: "desc" },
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
        const shiftStart = parseTimeToMinutes(emp.shift.startTime);
        const punchMins = parseTimeToMinutes(timeStr);
        const lateMinutes = body.type === "IN" ? Math.max(0, punchMins - (shiftStart + emp.shift.graceMinutes)) : 0;
        const status: AttendanceStatus = lateMinutes > 0 ? "LATE" : "PRESENT";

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

    const reg = await prisma.attendanceRegularization.create({
      data: {
        employeeId,
        date: body.date,
        missingPunchType: body.missingPunchType,
        requestedTime: body.requestedTime,
        reason: body.reason,
        status: "PENDING",
        appliedDate: new Date().toISOString().split("T")[0],
      },
    });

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

// Recalculate status & lateMinutes for all existing attendance records using Gryphon Academy rules
attendanceRouter.post(
  "/recalculate",
  requirePermission("employees:write"),
  asyncHandler(async (req: Request, res: Response) => {
    const records = await prisma.attendanceRecord.findMany({
      where: { firstIn: { not: null } },
      orderBy: { date: "asc" },
    });

    let updatedCount = 0;
    for (const rec of records) {
      if (!rec.firstIn) continue;
      const evaluated = await evaluateGryphonAttendance({
        employeeId: rec.employeeId,
        date: rec.date,
        firstIn: rec.firstIn,
      });

      if (rec.status !== evaluated.status || rec.lateMinutes !== evaluated.lateMinutes) {
        await prisma.attendanceRecord.update({
          where: { id: rec.id },
          data: {
            status: evaluated.status,
            lateMinutes: evaluated.lateMinutes,
          },
        });
        updatedCount++;
      }
    }

    await recordAuditLog({
      req,
      action: "Recalculate Attendance Status",
      module: "Attendance",
      recordId: "BULK_RECALCULATE",
      details: `Recalculated ${records.length} records; updated ${updatedCount} records.`,
    });

    res.json({
      success: true,
      data: { totalChecked: records.length, updatedCount },
    });
  })
);


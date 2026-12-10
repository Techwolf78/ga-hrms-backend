import { Router, Request, Response } from "express";
import { AttendanceStatus, PunchSource, PunchType } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { asyncHandler } from "../../utils/asyncHandler";

export const biometricRouter = Router();

interface PhpPunchItem {
  emp?: string;
  time?: string;
  status?: string;
  serial?: number | string;
}

const IST_DATE_FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const IST_TIME_FMT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function parseIstDateTime(rawTime: string): { date: string; time: string } | null {
  const dt = new Date(rawTime);
  if (Number.isNaN(dt.getTime())) return null;
  const date = IST_DATE_FMT.format(dt);
  const time = IST_TIME_FMT.format(dt).replace(/^24:/, "00:");
  return { date, time };
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

biometricRouter.post(
  "/attendancePhp",
  asyncHandler(async (req: Request, res: Response) => {
    const items: PhpPunchItem[] = Array.isArray(req.body?.data) ? req.body.data : [];

    if (items.length === 0) {
      res.status(200).json({
        success: true,
        processed: 0,
        skippedDuplicates: 0,
        unmatchedEmployees: [],
      });
      return;
    }

    const employees = await prisma.employee.findMany({
      include: { shift: true },
    });

    const empByCode = new Map<string, (typeof employees)[number]>();
    for (const emp of employees) {
      empByCode.set(emp.employeeCode.trim().toUpperCase(), emp);
    }

    let processed = 0;
    let skippedDuplicates = 0;
    const unmatchedEmployees = new Set<string>();
    const touchedAttendanceKeys = new Set<string>();

    for (const item of items) {
      const rawEmp = String(item.emp ?? "").trim();
      const rawStatus = String(item.status ?? "").trim().toUpperCase();
      const rawTime = String(item.time ?? "").trim();
      const serial = item.serial !== undefined && item.serial !== null ? Number(item.serial) : null;

      if (!rawEmp || (rawStatus !== "IN" && rawStatus !== "OUT") || !rawTime) {
        continue;
      }

      const parsedDt = parseIstDateTime(rawTime);
      if (!parsedDt) continue;

      const normalizedCode = rawEmp.toUpperCase();
      const emp =
        empByCode.get(normalizedCode) ??
        (/^\d+$/.test(normalizedCode) ? empByCode.get(`GA${normalizedCode}`) : undefined);

      if (!emp) {
        unmatchedEmployees.add(rawEmp);
        continue;
      }


      let record;
      try {
        record = await prisma.attendanceRecord.upsert({
          where: {
            employeeId_date: {
              employeeId: emp.id,
              date: parsedDt.date,
            },
          },
          update: {},
          create: {
            employeeId: emp.id,
            date: parsedDt.date,
            shiftId: emp.shiftId,
            status: AttendanceStatus.PRESENT,
          },
        });
      } catch (err: any) {
        if (err?.code === "P2002") {
          record = await prisma.attendanceRecord.findUniqueOrThrow({
            where: {
              employeeId_date: {
                employeeId: emp.id,
                date: parsedDt.date,
              },
            },
          });
        } else {
          throw err;
        }
      }

      await prisma.punchLog.create({
        data: {
          attendanceRecordId: record.id,
          date: parsedDt.date,
          time: parsedDt.time,
          type: rawStatus as PunchType,
          source: PunchSource.BIOMETRIC_DEVICE,
          location: "Biometric Device",
        },
      });

      touchedAttendanceKeys.add(`${emp.id}::${parsedDt.date}`);
      processed++;
    }

    // Recompute firstIn, lastOut, workingHours, lateMinutes, status for affected employee-days
    for (const key of touchedAttendanceKeys) {
      const [employeeId, date] = key.split("::");
      const emp = employees.find((e) => e.id === employeeId);
      if (!emp) continue;

      const record = await prisma.attendanceRecord.findUnique({
        where: { employeeId_date: { employeeId, date } },
        include: { punches: { orderBy: { time: "asc" } } },
      });
      if (!record || record.punches.length === 0) continue;

      const inPunches = record.punches.filter((p) => p.type === PunchType.IN);
      const outPunches = record.punches.filter((p) => p.type === PunchType.OUT);

      const firstIn = inPunches[0]?.time ?? record.punches[0]?.time ?? null;
      const lastOut = outPunches.length > 0 ? outPunches[outPunches.length - 1].time : null;

      let workingHours = 0;
      if (firstIn && lastOut) {
        const diffMins = Math.max(0, toMinutes(lastOut) - toMinutes(firstIn));
        workingHours = Number((diffMins / 60).toFixed(2));
      }

      // Leave Policy 2027: 10:00 AM shift start + 5 min grace (late after 10:05 AM)
      const shiftStartMins = toMinutes("10:00");
      const graceEndMins = shiftStartMins + 5;
      const inMins = firstIn ? toMinutes(firstIn) : shiftStartMins;
      const lateMinutes = inMins > graceEndMins ? inMins - shiftStartMins : 0;
      const status = lateMinutes > 0 ? AttendanceStatus.LATE : AttendanceStatus.PRESENT;

      await prisma.attendanceRecord.update({
        where: { id: record.id },
        data: {
          firstIn,
          lastOut,
          workingHours,
          lateMinutes,
          status,
        },
      });
    }

    // PHP SyncService explicitly requires HTTP 200 to mark batch as delivered
    res.status(200).json({
      success: true,
      processed,
      skippedDuplicates,
      unmatchedEmployees: Array.from(unmatchedEmployees),
    });
  })
);
